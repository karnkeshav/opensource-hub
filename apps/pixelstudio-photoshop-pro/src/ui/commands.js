// Menus, keyboard shortcuts, edit/clipboard commands, document management and start-up.
import { S, swapColors, gray, hexRgb } from './state.js';
import { h, $, toast, modal, form } from './util.js';
import { BLENDS, newDoc, Layer, mk, cx, flatten, refreshMask, clone } from '../model.js';
import * as PX from '../core/pixels.js';
const alphaBounds = PX.alphaBounds;
import * as SEL from '../core/select.js';
import { TOOLS, transform } from '../tools.js';
import { initView, setSpace, fitDoc, setZoom, visibleCenter, viewSize } from './view.js';
import { initPanels, setTool } from './panels.js';
import * as D from './dialogs.js';
import { openFile, projectBytes, psdBytes, download, pickFiles, IMAGE_ACCEPT, imageCanvas } from '../io.js';

// ---------- documents ----------
function addDoc(doc) {
  S.docs.push(doc);
  doc.on((kind) => { if (doc !== S.doc) return; S.render(); if (kind !== 'pix') S.panels(); else S.status(); });
  activate(doc);
}
function activate(doc) {
  if (S.doc && S.doc !== doc) { const t = TOOLS[S.tool]; if (t && t.cancel) t.cancel(); S.doc.endLive(); }
  S.doc = doc;
  if (doc.view.fit) fitDoc(doc);
  S.panels(); S.render();
}
S.openDoc = (doc, existing) => (existing ? activate(doc) : addDoc(doc));
S.closeDoc = async (doc) => {
  if (doc.dirty && !(await modal({ title: 'Close "' + doc.name + '"?', body: h('p', null, 'This document has changes that are not saved. Closing it will discard them. (Use File > Save project to keep layers.)'), ok: 'Close without saving', width: 400 }))) return;
  const i = S.docs.indexOf(doc);
  S.docs.splice(i, 1);
  if (S.doc === doc) { S.doc = null; if (S.docs.length) activate(S.docs[Math.min(i, S.docs.length - 1)]); else { S.panels(); S.render(); } }
  else S.panels();
};
async function newDoc_() {
  const v = await D.newDocDialog();
  if (!v) return;
  addDoc(newDoc(v.name || 'Untitled', v.w, v.h, v.bg === 'white' ? '#ffffff' : v.bg === 'black' ? '#000000' : v.bg === 'bg' ? S.bg : null));
}
async function openFiles(files) {
  for (const f of files) {
    try {
      const { doc, note } = await openFile(f);
      addDoc(doc);
      if (note) toast(note, 6000);
    } catch (e) { toast(`${f.name}: ${e.message}`, 6000); }
  }
}
async function open_() { const f = await pickFiles(IMAGE_ACCEPT, true); if (f.length) openFiles(f); }
async function place() {
  if (!S.doc) return open_();
  const [f] = await pickFiles('image/*');
  if (!f) return;
  try { insertCanvas(await imageCanvas(f), f.name.replace(/\.[^.]+$/, ''), true); } catch (e) { toast(e.message, 5000); }
}
async function saveProject() {
  const d = S.doc;
  try { download(await projectBytes(d), `${d.name}.pxs`, 'application/octet-stream'); d.savedPos = d.pos; S.panels(); toast('Project saved as ' + d.name + '.pxs (layers, masks and styles are kept).'); } catch (e) { toast(e.message, 5000); }
}
function savePsd() {
  const d = S.doc;
  try { download(psdBytes(d), `${d.name}.psd`, 'image/vnd.adobe.photoshop'); toast('Saved PSD. Masks are baked in; layer styles and live text are not included.', 6000); } catch (e) { toast(e.message, 5000); }
}

// ---------- pixels: fill, clear, copy, paste ----------
function targetInfo() {
  const doc = S.doc, l = doc && doc.layer;
  if (!l) { toast('There is no layer selected.'); return null; }
  const target = doc.target === 'mask' && l.mask ? 'mask' : 'layer';
  if (l.lockAll && target === 'layer') { toast('This layer is locked.'); return null; }
  return { doc, l, target, canvas: target === 'mask' ? l.mask.canvas : l.canvas };
}
// hex = fill colour, or null to erase.
function fill(hex, label) {
  const t = targetInfo();
  if (!t) return;
  const { doc, l, target } = t;
  doc.endLive();
  const b = doc.sel ? doc.selBounds() : { x: 0, y: 0, w: doc.w, h: doc.h };
  if (!b) return toast('The selection is empty.');
  const k = cx(t.canvas), old = k.getImageData(b.x, b.y, b.w, b.h), id = new ImageData(new Uint8ClampedArray(old.data), b.w, b.h), d = id.data;
  const rgb = hex ? hexRgb(target === 'mask' ? gray(hex) : hex) : [0, 0, 0];
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
    const m = (doc.sel ? doc.sel[(b.y + y) * doc.w + b.x + x] : 255) / 255, p = (y * b.w + x) * 4;
    if (!m) continue;
    if (!hex) { d[p + 3] = d[p + 3] * (1 - m); continue; }
    const pa = d[p + 3] / 255, ra = target === 'layer' && l.lockAlpha ? pa : m + pa * (1 - m);
    if (!ra) continue;
    const wNew = target === 'layer' && l.lockAlpha ? m : m / ra, wOld = 1 - wNew;
    d[p] = rgb[0] * wNew + d[p] * wOld; d[p + 1] = rgb[1] * wNew + d[p + 1] * wOld; d[p + 2] = rgb[2] * wNew + d[p + 2] * wOld; d[p + 3] = ra * 255;
  }
  k.putImageData(id, b.x, b.y);
  if (target === 'mask') refreshMask(l.mask, b);
  const extra = {};
  if (target === 'layer' && l.text) { extra.text = [clone(l.text), null]; l.text = null; }
  doc.pushPix(label, l.id, target, b, old, extra);
  doc.touch('struct');
}
function copySel(cut) {
  const doc = S.doc, l = doc && doc.layer;
  if (!l) return;
  if (doc.target === 'mask') return toast('Select the layer thumbnail to copy pixels.');
  const full = cx(l.canvas).getImageData(0, 0, doc.w, doc.h), b = doc.sel ? doc.selBounds() : alphaBounds(full);
  if (!b) return toast(doc.sel ? 'The selection is empty.' : 'This layer has no pixels to copy.');
  const c = mk(b.w, b.h), id = cx(l.canvas).getImageData(b.x, b.y, b.w, b.h);
  if (doc.sel) for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) { const m = doc.sel[(b.y + y) * doc.w + b.x + x]; if (m !== 255) id.data[(y * b.w + x) * 4 + 3] = (id.data[(y * b.w + x) * 4 + 3] * m) / 255; }
  cx(c).putImageData(id, 0, 0);
  S.clip = { canvas: c, x: b.x, y: b.y, docId: doc.id };
  try { c.toBlob((blob) => { if (blob && navigator.clipboard && window.ClipboardItem) navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {}); }, 'image/png'); } catch { /* clipboard is optional */ }
  if (cut) fill(null, 'Cut'); else toast('Copied');
  return S.clip;
}
function insertCanvas(c, name, fitToDoc, at) {
  let doc = S.doc;
  if (!doc) { addDoc(newDoc(name || 'Pasted', c.width, c.height, null)); doc = S.doc; cx(doc.layers[0].canvas).drawImage(c, 0, 0); doc.touch('struct'); return; }
  doc.endLive();
  let w = c.width, hh = c.height;
  if (fitToDoc && (w > doc.w || hh > doc.h)) { const s = Math.min(doc.w / w, doc.h / hh); w = Math.max(1, Math.round(w * s)); hh = Math.max(1, Math.round(hh * s)); }
  const ctr = visibleCenter(doc), x = at ? at.x : Math.round(ctr.x - w / 2), y = at ? at.y : Math.round(ctr.y - hh / 2), layer = mk(doc.w, doc.h), k = cx(layer);
  k.imageSmoothingQuality = 'high'; k.drawImage(c, x, y, w, hh);
  doc.addLayer(name || 'Layer', layer, name ? 'Place ' + name : 'Paste');
  setTool('move');
}
async function paste(ext) {
  const doc = S.doc;
  let c = null;
  if (ext) {
    try { c = await imageCanvas(ext); } catch { c = null; }
  } else if (navigator.clipboard && navigator.clipboard.read) {
    try { for (const it of await navigator.clipboard.read()) { const ty = it.types.find((x) => x.startsWith('image/')); if (ty) { c = await imageCanvas(await it.getType(ty)); break; } } } catch { /* permission denied: fall back to the internal clipboard */ }
  }
  const cl = S.clip;
  if (c && cl && c.width === cl.canvas.width && c.height === cl.canvas.height) c = null; // same pixels as our own copy: use it with its position
  if (c) return insertCanvas(c, 'Pasted', true);
  if (cl) return insertCanvas(cl.canvas, 'Pasted', false, doc && cl.docId === doc.id ? { x: cl.x, y: cl.y } : null);
  toast('Nothing to paste. Copy something first, or paste an image from another app.');
}
function layerViaCopy(cut) {
  const doc = S.doc;
  if (!doc || !doc.layer) return;
  if (!doc.sel) return doc.duplicateLayer();
  const saved = S.clip, c = copySel(false);
  if (!c) return;
  const layer = mk(doc.w, doc.h);
  cx(layer).drawImage(c.canvas, c.x, c.y);
  if (cut) fill(null, 'Cut');
  doc.addLayer(doc.layer.name + (cut ? ' cut' : ' copy'), layer, cut ? 'Layer via cut' : 'Layer via copy');
  S.clip = saved;
}

// ---------- selection ----------
const selOnly = () => { if (!S.doc || !S.doc.sel) { toast('Make a selection first.'); return false; } return true; };
async function colorRange() {
  const doc = S.doc;
  const f = form([{ name: 'c', label: 'Colour', type: 'color', value: S.fg }, { name: 'fz', label: 'Fuzziness', type: 'range', min: 1, max: 200, value: 40 }, { name: 'all', label: 'Sample all layers', type: 'check', value: true }]);
  if (!(await modal({ title: 'Select colour range', body: f.el, ok: 'Select', width: 340 }))) return;
  const src = f.vals.all ? flatten(doc) : doc.layer.canvas, [r, g, b] = hexRgb(f.vals.c);
  const m = SEL.colorRange(cx(src).getImageData(0, 0, doc.w, doc.h), r, g, b, f.vals.fz);
  doc.setSel(SEL.maskBounds(m, doc.w, doc.h) ? m : null, 'Color range');
  if (!doc.sel) toast('No pixels matched that colour.');
}
function layerPixels() {
  const doc = S.doc, l = doc && doc.layer;
  if (!l) return;
  const d = cx(l.canvas).getImageData(0, 0, doc.w, doc.h).data, m = new Uint8Array(doc.w * doc.h);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3];
  doc.setSel(SEL.maskBounds(m, doc.w, doc.h) ? m : null, 'Select layer pixels');
}
async function featherSel() { if (!selOnly()) return; const v = await D.askNumber('Feather selection', 'Radius (px)', 8, 0.5, 250, 0.5); if (v !== null) S.doc.setSel(SEL.featherMask(S.doc.sel, S.doc.w, S.doc.h, v / 2), 'Feather'); }
async function growSel(grow) { if (!selOnly()) return; const v = await D.askNumber(grow ? 'Grow selection' : 'Shrink selection', 'By (px)', 4, 1, 200); if (v === null) return; const d = S.doc; const m = (grow ? SEL.growMask : SEL.shrinkMask)(d.sel, d.w, d.h, Math.round(v)); d.setSel(SEL.maskBounds(m, d.w, d.h) ? m : null, grow ? 'Grow' : 'Shrink'); }
function cropToSel() {
  const d = S.doc;
  if (!selOnly()) return;
  const b = d.selBounds();
  if (!b) return;
  d.endLive(); d.resizeCanvas(b.w, b.h, -b.x, -b.y, 'Crop to selection'); d.view.fit = true; fitDoc(d); S.render();
}
function trim() {
  const d = S.doc, b = alphaBounds(cx(flatten(d)).getImageData(0, 0, d.w, d.h));
  if (!b) return toast('The image is fully transparent.');
  if (b.w === d.w && b.h === d.h) return toast('There is nothing to trim.');
  d.endLive(); d.resizeCanvas(b.w, b.h, -b.x, -b.y, 'Trim'); d.view.fit = true; fitDoc(d); S.render();
}
function transformStart() {
  const d = S.doc;
  if (!d || d.float) return;
  if (!d.liftFloat()) return toast(d.target === 'mask' ? 'Select the layer thumbnail to transform pixels.' : 'There is nothing to transform on this layer.');
  d.float.free = true; S.options(); S.render();
}
function viaLayer(fn) { const d = S.doc; if (d) { d.endLive(); fn(d); } }
function zoomBy(f) { const v = viewSize(); S.zoomAt(v.w / 2, v.h / 2, f); }

// ---------- menus ----------
const adj = (spec) => () => D.adjust(spec);
const MENUS = [
  ['File', [
    { l: 'New...', k: 'Ctrl+N', f: newDoc_, nd: 1 }, { l: 'Open...', k: 'Ctrl+O', f: open_, nd: 1 }, { l: 'Place image...', f: place }, '-',
    { l: 'Save project (.pxs)', k: 'Ctrl+S', f: saveProject }, { l: 'Export image (PNG, JPEG, WebP)...', k: 'Ctrl+Alt+Shift+S', f: () => D.exportDialog() }, { l: 'Save as PSD...', f: savePsd }, '-',
    { l: 'Duplicate document', f: () => { const d = S.doc, n = newDoc(d.name + ' copy', d.w, d.h, null); cx(n.layers[0].canvas).drawImage(flatten(d), 0, 0); addDoc(n); } }, { l: 'Close', k: 'Ctrl+W', f: () => S.closeDoc(S.doc) },
  ]],
  ['Edit', [
    { l: 'Undo', k: 'Ctrl+Z', f: () => S.doc.undo() }, { l: 'Redo', k: 'Ctrl+Shift+Z', f: () => S.doc.redo() }, '-',
    { l: 'Cut', k: 'Ctrl+X', f: () => copySel(true) }, { l: 'Copy', k: 'Ctrl+C', f: () => copySel(false) }, { l: 'Paste', k: 'Ctrl+V', f: () => paste(), nd: 1 }, '-',
    { l: 'Clear', k: 'Delete', f: () => fill(null, 'Clear') }, { l: 'Fill with foreground', k: 'Alt+Backspace', f: () => fill(S.fg, 'Fill foreground') }, { l: 'Fill with background', k: 'Ctrl+Backspace', f: () => fill(S.bg, 'Fill background') }, '-',
    { l: 'Free transform', k: 'Ctrl+T', f: transformStart },
  ]],
  ['Image', [
    { l: 'Image size...', k: 'Ctrl+Alt+I', f: D.imageSizeDialog }, { l: 'Canvas size...', k: 'Ctrl+Alt+C', f: D.canvasSizeDialog }, '-',
    { l: 'Rotate 90Â° clockwise', f: () => viaLayer((d) => { d.rotate(1); fitDoc(d); }) }, { l: 'Rotate 90Â° counter-clockwise', f: () => viaLayer((d) => { d.rotate(-1); fitDoc(d); }) }, { l: 'Rotate 180Â°', f: () => viaLayer((d) => d.rotate(2)) },
    { l: 'Flip canvas horizontal', f: () => viaLayer((d) => d.flip(true)) }, { l: 'Flip canvas vertical', f: () => viaLayer((d) => d.flip(false)) }, '-',
    { l: 'Crop to selection', f: cropToSel }, { l: 'Trim transparent edges', f: trim },
  ]],
  ['Layer', [
    { l: 'New layer', k: 'Ctrl+Shift+N', f: () => viaLayer((d) => d.addLayer('Layer ' + (d.layers.length + 1))) }, { l: 'Layer via copy', k: 'Ctrl+J', f: () => layerViaCopy(false) }, { l: 'Layer via cut', k: 'Ctrl+Shift+J', f: () => layerViaCopy(true) }, { l: 'Delete layer', f: () => viaLayer((d) => d.deleteLayer()) }, '-',
    { l: 'Add mask: reveal all', f: () => viaLayer((d) => d.addMask('show')) }, { l: 'Add mask: hide all', f: () => viaLayer((d) => d.addMask('hide')) }, { l: 'Add mask from selection', f: () => viaLayer((d) => (d.sel ? d.addMask('sel') : toast('Make a selection first.'))) },
    { l: 'Apply mask', f: () => viaLayer((d) => (d.layer && d.layer.mask ? d.removeMask(true) : toast('This layer has no mask.'))) }, { l: 'Delete mask', f: () => viaLayer((d) => (d.layer && d.layer.mask ? d.removeMask(false) : toast('This layer has no mask.'))) }, '-',
    { l: 'Layer style...', f: D.layerStyleDialog }, { l: 'Edit text...', f: () => { const l = S.doc.layer; if (l && l.text) S.editText(l); else toast('The active layer is not a text layer.'); } },
    { l: 'Rasterize text', f: () => viaLayer((d) => (d.layer && d.layer.text ? d.change('Rasterize text', () => { d.layer.text = null; }) : toast('The active layer is not a text layer.'))) }, '-',
    { l: 'Merge down', k: 'Ctrl+E', f: () => viaLayer((d) => d.mergeDown() || toast('There is no layer below to merge into.')) }, { l: 'Merge visible', k: 'Ctrl+Shift+E', f: () => viaLayer((d) => d.mergeVisible(false) || toast('Fewer than two visible layers.')) }, { l: 'Flatten image', f: () => viaLayer((d) => d.mergeVisible(true) || toast('There are no visible layers.')) }, '-',
    { l: 'Bring forward', k: 'Ctrl+]', f: () => viaLayer((d) => d.moveLayer(d.activeId, d.layers.indexOf(d.layer) + 1)) }, { l: 'Send backward', k: 'Ctrl+[', f: () => viaLayer((d) => d.moveLayer(d.activeId, d.layers.indexOf(d.layer) - 1)) },
    { l: 'Bring to front', k: 'Ctrl+Shift+]', f: () => viaLayer((d) => d.moveLayer(d.activeId, d.layers.length - 1)) }, { l: 'Send to back', k: 'Ctrl+Shift+[', f: () => viaLayer((d) => d.moveLayer(d.activeId, 0)) },
    { l: 'Hide other layers', f: () => viaLayer((d) => d.change('Hide other layers', () => { for (const l of d.layers) l.visible = l.id === d.activeId; })) },
  ]],
  ['Select', [
    { l: 'All', k: 'Ctrl+A', f: () => S.doc.setSel(SEL.fullMask(S.doc.w, S.doc.h), 'Select all') }, { l: 'Deselect', k: 'Ctrl+D', f: () => S.doc.setSel(null, 'Deselect') },
    { l: 'Reselect', k: 'Ctrl+Shift+D', f: () => (S.doc.lastSel ? S.doc.setSel(S.doc.lastSel, 'Reselect') : toast('There is no previous selection.')) }, { l: 'Inverse', k: 'Ctrl+Shift+I', f: () => (selOnly() ? S.doc.setSel(SEL.invertMask(S.doc.sel), 'Invert selection') : 0) }, '-',
    { l: 'Colour range...', f: colorRange }, { l: 'Layer pixels', f: layerPixels }, '-',
    { l: 'Feather...', k: 'Shift+F6', f: featherSel }, { l: 'Grow...', f: () => growSel(true) }, { l: 'Shrink...', f: () => growSel(false) },
  ]],
  ['Adjust', [
    { l: 'Brightness / Contrast...', f: adj(D.ADJUST.brightness) }, { l: 'Levels...', k: 'Ctrl+L', f: adj(D.ADJUST.levels) }, { l: 'Curves...', k: 'Ctrl+M', f: adj(D.ADJUST.curves) }, { l: 'Hue / Saturation...', k: 'Ctrl+U', f: adj(D.ADJUST.hue) }, { l: 'Temperature / Tint...', f: adj(D.ADJUST.temp) }, '-',
    { l: 'Invert', k: 'Ctrl+I', f: () => D.quickAdjust('Invert', PX.invert) }, { l: 'Desaturate', k: 'Ctrl+Shift+U', f: () => D.quickAdjust('Desaturate', PX.grayscale) }, { l: 'Sepia tone', f: () => D.quickAdjust('Sepia', PX.sepia) },
    { l: 'Threshold...', f: adj(D.ADJUST.threshold) }, { l: 'Posterize...', f: adj(D.ADJUST.posterize) },
  ]],
  ['Filter', [
    { l: 'Gaussian blur...', f: adj(D.FILTERS.gaussian) }, { l: 'Motion blur...', f: adj(D.FILTERS.motion) }, '-',
    { l: 'Unsharp mask...', f: adj(D.FILTERS.unsharp) }, { l: 'Sharpen', f: () => D.quickAdjust('Sharpen', PX.sharpen) }, '-',
    { l: 'Add noise...', f: adj(D.FILTERS.noise) }, { l: 'Reduce noise (median)...', f: adj(D.FILTERS.median) }, '-',
    { l: 'Pixelate...', f: adj(D.FILTERS.pixelate) }, { l: 'Emboss', f: () => D.quickAdjust('Emboss', PX.emboss) }, { l: 'Find edges', f: () => D.quickAdjust('Find edges', PX.findEdges) }, { l: 'Vignette...', f: adj(D.FILTERS.vignette) },
  ]],
  ['View', [
    { l: 'Zoom in', k: 'Ctrl+Plus', f: () => zoomBy(1.25) }, { l: 'Zoom out', k: 'Ctrl+Minus', f: () => zoomBy(0.8) }, { l: 'Fit on screen', k: 'Ctrl+0', f: () => { fitDoc(); S.render(); S.status(); } }, { l: 'Actual pixels (100%)', k: 'Ctrl+1', f: () => setZoom(1) },
  ]],
  ['Help', [
    { l: 'Keyboard shortcuts', f: D.shortcutsDialog, nd: 1 }, { l: 'About PixelStudio', f: D.aboutDialog, nd: 1 },
  ]],
];

const keyName = (e) => {
  const c = e.code || '';
  if (c.startsWith('Key')) return c.slice(3).toLowerCase();
  if (c.startsWith('Digit')) return c.slice(5);
  if (c === 'BracketLeft') return '['; if (c === 'BracketRight') return ']';
  if (c === 'Equal' || c === 'NumpadAdd') return 'plus'; if (c === 'Minus' || c === 'NumpadSubtract') return 'minus';
  return e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
};
const combo = (e) => [e.ctrlKey || e.metaKey ? 'ctrl' : '', e.shiftKey ? 'shift' : '', e.altKey ? 'alt' : '', keyName(e)].filter(Boolean).join('+');
const MODS = ['ctrl', 'shift', 'alt'];
const normKey = (k) => { const p = k.toLowerCase().split('+'); return [...MODS.filter((m) => p.includes(m)), p.filter((x) => !MODS.includes(x)).join('+')].join('+'); };
const shortcuts = new Map();
for (const [, items] of MENUS) for (const it of items) if (it !== '-' && it.k) shortcuts.set(normKey(it.k), it);

let openMenu = null;
function closeMenu() { if (openMenu) { openMenu.btn.classList.remove('on'); openMenu.pop.remove(); openMenu = null; } }
function showMenu(btn, items) {
  closeMenu();
  const r = btn.getBoundingClientRect();
  const pop = h('div', { class: 'menu', role: 'menu', style: { left: r.left + 'px', top: r.bottom + 'px' } }, items.map((it) => {
    if (it === '-') return h('hr');
    const off = !it.nd && !S.doc;
    return h('button', { type: 'button', role: 'menuitem', disabled: off, onclick: () => { closeMenu(); run(it); } }, h('span', null, it.l), it.k ? h('kbd', null, it.k.replace('Plus', '+').replace('Minus', '-')) : null);
  }));
  document.body.append(pop);
  btn.classList.add('on');
  openMenu = { btn, pop };
  const first = pop.querySelector('button:not(:disabled)'); if (first) first.focus();
}
function run(it) {
  try { const r = it.f(); if (r && r.catch) r.catch((e) => toast(e.message || String(e), 5000)); } catch (e) { toast(e.message || String(e), 5000); console.error(e); }
}
function buildMenubar(bar) {
  bar.replaceChildren(...MENUS.map(([name, items]) => {
    const b = h('button', { type: 'button', class: 'mb', 'aria-haspopup': 'true', onclick: (e) => { e.stopPropagation(); if (openMenu && openMenu.btn === b) closeMenu(); else showMenu(b, items); }, onmouseenter: () => { if (openMenu && openMenu.btn !== b) showMenu(b, items); } }, name);
    return b;
  }));
}

// ---------- keyboard ----------
const TOOL_KEYS = { v: 'move', m: 'marquee', l: 'lasso', w: 'wand', c: 'crop', i: 'eyedropper', b: 'brush', n: 'pencil', e: 'eraser', s: 'clone', r: 'blur', o: 'dodge', g: 'bucket', t: 'text', u: 'shape', h: 'hand', z: 'zoom' };
const CYCLE = { blur: ['blur', 'sharpen', 'smudge'], dodge: ['dodge', 'burn'], bucket: ['bucket', 'gradient'] };
function onKey(e) {
  if (document.querySelector('.back')) return;
  const t = e.target, typing = t && (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
  if (e.key === 'Escape' && openMenu) { closeMenu(); return; }
  if (typing) return;
  if (e.code === 'Space' && !e.repeat && S.doc) { setSpace(true); e.preventDefault(); return; }
  const c = combo(e), doc = S.doc;
  if (doc) {
    const hd = doc.float && doc.float.free ? transform : TOOLS[S.tool];
    if (hd && hd.key && hd.key(e)) { e.preventDefault(); return; }
  }
  const it = shortcuts.get(c) || (c === 'ctrl+y' ? shortcuts.get('ctrl+shift+z') : null);
  if (it) { if (!it.nd && !doc) return; e.preventDefault(); run(it); return; }
  if (e.key === 'Backspace' && doc && !e.shiftKey && !(e.altKey || e.ctrlKey)) { e.preventDefault(); fill(null, 'Clear'); return; }
  if (!doc) return;
  if (e.ctrlKey || e.metaKey) return;
  const k = keyName(e);
  if (k === 'x' && !e.altKey) { swapColors(); e.preventDefault(); return; }
  if (k === 'd' && !e.altKey) { S.fg = '#000000'; S.bg = '#ffffff'; S.panels('color'); return; }
  if (k === '[' || k === ']') {
    const o = S.opt[S.tool];
    if (o && o.size) { o.size = Math.max(1, Math.round(o.size * (k === ']' ? 1.15 : 1 / 1.15) + (k === ']' ? 1 : -1))); S.options(); S.overlay(); e.preventDefault(); }
    return;
  }
  if (TOOL_KEYS[k] && !e.altKey) {
    const cyc = CYCLE[TOOL_KEYS[k]];
    if (cyc && e.shiftKey) setTool(cyc[(cyc.indexOf(S.tool) + 1) % cyc.length]);
    else setTool(TOOL_KEYS[k]);
    e.preventDefault();
  }
}

// ---------- start screen sample ----------
function sampleDoc() {
  const d = newDoc('Sample', 1200, 800, null), k = cx(d.layers[0].canvas);
  const sky = k.createLinearGradient(0, 0, 0, 800); sky.addColorStop(0, '#1b2a5a'); sky.addColorStop(0.55, '#e8743b'); sky.addColorStop(1, '#ffd89b');
  k.fillStyle = sky; k.fillRect(0, 0, 1200, 800);
  k.fillStyle = '#fff3c4'; k.beginPath(); k.arc(840, 380, 120, 0, 7); k.fill();
  k.fillStyle = '#2b2d42'; k.beginPath(); k.moveTo(0, 800); k.lineTo(0, 560); k.lineTo(220, 420); k.lineTo(420, 590); k.lineTo(640, 400); k.lineTo(900, 620); k.lineTo(1200, 470); k.lineTo(1200, 800); k.fill();
  d.layers[0].name = 'Background';
  const l2 = new Layer(1200, 800, 'Sun glow'), g = cx(l2.canvas).createRadialGradient(840, 380, 20, 840, 380, 380);
  g.addColorStop(0, 'rgba(255,230,150,.9)'); g.addColorStop(1, 'rgba(255,200,100,0)'); cx(l2.canvas).fillStyle = g; cx(l2.canvas).fillRect(0, 0, 1200, 800); l2.blend = 'screen'; l2.opacity = 0.8;
  d.layers.push(l2); d.activeId = l2.id;
  return d;
}

// ---------- boot ----------
export function boot() {
  const refs = { tools: $('#tools'), opts: $('#opts'), tabs: $('#tabs'), start: $('#start'), color: $('#color'), layers: $('#layers'), history: $('#history'), blend: $('#blend'), opacity: $('#opacity'), opNum: $('#opnum'), lockA: $('#lock-a'), lockAll: $('#lock-all'), zoom: $('#zoom'), dims: $('#st-dims'), selinfo: $('#st-sel') };
  initView($('#stage'));
  initPanels(refs);
  buildMenubar($('#menubar'));
  for (const id of ['b-undo', 'b-redo']) $('#' + id).onclick = () => { if (S.doc) (id === 'b-undo' ? S.doc.undo() : S.doc.redo()); };
  $('#b-export').onclick = () => S.doc && D.exportDialog();
  $('#sc-new').onclick = newDoc_; $('#sc-open').onclick = open_; $('#sc-sample').onclick = () => addDoc(sampleDoc());
  // layer panel controls
  const cur = () => (S.doc ? S.doc.layer : null);
  refs.blend.replaceChildren(...BLENDS.map(([n, v]) => h('option', { value: v }, n)));
  refs.blend.onchange = () => { const l = cur(); if (l) S.doc.set(l, { blend: refs.blend.value }, 'Blend mode'); };
  let opStart = null;
  const setOp = (v, commit) => {
    const l = cur(), d = S.doc;
    if (!l) return;
    if (!opStart) opStart = d.snap();
    l.opacity = Math.max(0, Math.min(1, v / 100)); refs.opNum.value = Math.round(v); refs.opacity.value = Math.round(v); S.render();
    if (commit) { d.push({ type: 'struct', label: 'Layer opacity', before: opStart, after: d.snap(), cost: 2000 }); opStart = null; d.touch('struct'); }
  };
  refs.opacity.oninput = () => setOp(+refs.opacity.value, false); refs.opacity.onchange = () => setOp(+refs.opacity.value, true);
  refs.opNum.onchange = () => setOp(Math.max(0, Math.min(100, +refs.opNum.value || 0)), true);
  refs.lockA.onclick = () => { const l = cur(); if (l) S.doc.set(l, { lockAlpha: !l.lockAlpha }, 'Lock transparency'); };
  refs.lockAll.onclick = () => { const l = cur(); if (l) S.doc.set(l, { lockAll: !l.lockAll }, 'Lock layer'); };
  $('#lb-new').onclick = () => viaLayer((d) => d.addLayer('Layer ' + (d.layers.length + 1)));
  $('#lb-dup').onclick = () => viaLayer((d) => d.duplicateLayer());
  $('#lb-mask').onclick = () => viaLayer((d) => { const l = d.layer; if (l && l.mask) d.removeMask(false); else d.addMask(d.sel ? 'sel' : 'show'); });
  $('#lb-fx').onclick = () => D.layerStyleDialog();
  $('#lb-del').onclick = () => viaLayer((d) => d.deleteLayer());
  // zoom box
  refs.zoom.onchange = () => { if (!S.doc) return; if (refs.zoom.value === 'fit') { fitDoc(); S.render(); S.status(); } else setZoom(+refs.zoom.value / 100); };
  // global events
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', (e) => { if (e.code === 'Space') setSpace(false); });
  document.addEventListener('click', (e) => { if (openMenu && !e.target.closest('.menu') && !e.target.closest('.mb')) closeMenu(); });
  window.addEventListener('blur', () => { setSpace(false); closeMenu(); });
  document.addEventListener('paste', (e) => {
    if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
    const f = [...(e.clipboardData ? e.clipboardData.items : [])].find((i) => i.type.startsWith('image/'));
    e.preventDefault();
    paste(f ? f.getAsFile() : undefined);
  });
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('drop', (e) => { e.preventDefault(); const f = [...e.dataTransfer.files]; if (f.length) openFiles(f); });
  window.addEventListener('beforeunload', (e) => { if (S.docs.some((d) => d.dirty)) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('error', (e) => toast('Something went wrong: ' + (e.message || 'unknown error'), 6000));
  window.addEventListener('unhandledrejection', (e) => toast('Something went wrong: ' + ((e.reason && e.reason.message) || e.reason), 6000));
  setTool('brush');
  S.panels();
}

