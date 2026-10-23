// Dialogs: new document, adjustments and filters (with live preview), sizes, export, layer style, text, help.
import { S } from './state.js';
import { h, form, modal, toast } from './util.js';
import { cx, mk, defaultFx, clone, drawText, Layer, MAX_SIDE, MAX_PIXELS } from '../model.js';
import * as P from '../core/pixels.js';
import { mixMasked } from '../core/pixels.js';
import { refreshMask } from '../model.js';
import { exportBlob, download } from '../io.js';

export async function askNumber(title, label, value, min, max, step = 1) {
  const f = form([{ name: 'v', label, type: 'number', value, min, max, step }]);
  const ok = await modal({ title, body: f.el, width: 320 });
  return ok ? Math.max(min, Math.min(max, f.vals.v)) : null;
}
export async function askText(title, label, value) {
  const f = form([{ name: 'v', label, type: 'text', value }]);
  const ok = await modal({ title, body: f.el, width: 340 });
  return ok ? f.vals.v : null;
}

// ---------- new document ----------
export function newDocDialog() {
  const presets = [['1920x1080', 'Full HD 1920 x 1080'], ['1080x1080', 'Square 1080 x 1080'], ['1080x1920', 'Story 1080 x 1920'], ['2480x3508', 'A4 at 300 dpi'], ['1280x720', 'HD 1280 x 720'], ['800x600', '800 x 600'], ['custom', 'Custom']];
  const f = form([
    { name: 'name', label: 'Name', type: 'text', value: 'Untitled' },
    { name: 'preset', label: 'Preset', type: 'select', value: '1920x1080', options: presets },
    { name: 'w', label: 'Width (px)', type: 'number', value: 1920, min: 1, max: MAX_SIDE },
    { name: 'h', label: 'Height (px)', type: 'number', value: 1080, min: 1, max: MAX_SIDE },
    { name: 'bg', label: 'Background', type: 'select', value: 'white', options: [['white', 'White'], ['transparent', 'Transparent'], ['bg', 'Background colour'], ['black', 'Black']] },
  ], (v, n) => { if (n === 'preset' && v.preset !== 'custom') { const [w, hh] = v.preset.split('x').map(Number); f.set('w', w); f.set('h', hh); } else if (n === 'w' || n === 'h') f.set('preset', 'custom'); });
  return modal({ title: 'New document', body: f.el, ok: 'Create', onOk: () => { const v = f.vals; if (!(v.w >= 1 && v.h >= 1) || v.w > MAX_SIDE || v.h > MAX_SIDE || v.w * v.h > MAX_PIXELS) { toast(`Use sizes up to ${MAX_SIDE} px and ${MAX_PIXELS / 1e6} megapixels.`); return false; } } }).then((ok) => (ok ? { ...f.vals, w: Math.round(f.vals.w), h: Math.round(f.vals.h) } : null));
}

// ---------- adjustments / filters with live preview ----------
// spec: { title, fields, run(img, vals) } or { title, make(base, update) -> { el, run(img) } }
export async function adjust(spec) {
  const doc = S.doc;
  if (!doc) return;
  doc.endLive();
  const l = doc.layer;
  if (!l) return toast('There is no layer to adjust.');
  const target = doc.target === 'mask' && l.mask ? 'mask' : 'layer';
  if (l.lockAll && target === 'layer') return toast('This layer is locked.');
  const b = doc.sel ? doc.selBounds() : { x: 0, y: 0, w: doc.w, h: doc.h };
  if (!b) return toast('The selection is empty.');
  const tc = target === 'mask' ? l.mask.canvas : l.canvas, k = cx(tc), base = k.getImageData(b.x, b.y, b.w, b.h);
  const textBefore = target === 'layer' ? clone(l.text) : null;
  let api, body;
  const apply = () => {
    pending = 0; stale = false;
    const out = new ImageData(new Uint8ClampedArray(base.data), b.w, b.h);
    spec.make ? api.run(out) : spec.run(out, api.vals, { w: b.w, h: b.h });
    if (target === 'layer' && l.lockAlpha) for (let i = 3; i < out.data.length; i += 4) out.data[i] = base.data[i];
    mixMasked(base, out, doc.sel, doc.w, b.x, b.y);
    k.putImageData(out, b.x, b.y);
    if (target === 'mask') refreshMask(l.mask, b);
    applied = true; S.render();
  };
  const restore = () => { if (!applied) return; k.putImageData(base, b.x, b.y); if (target === 'mask') refreshMask(l.mask, b); applied = false; S.render(); };
  let applied = false, pending = 0, preview = true, stale = false;
  const update = () => { stale = true; if (!preview) return; if (!pending) pending = requestAnimationFrame(apply); };
  if (spec.make) { api = spec.make(base, update); body = api.el; } else { api = form(spec.fields, update); body = api.el; }
  const chk = h('input', { type: 'checkbox', checked: true, onchange: () => { preview = chk.checked; if (preview) update(); else { cancelAnimationFrame(pending); pending = 0; restore(); } } });
  const ok = await modal({
    title: spec.title, body, width: spec.width || 380, extra: h('label', { class: 'fld chk' }, chk, 'Preview'),
    onCancel: () => { cancelAnimationFrame(pending); restore(); },
    onOk: () => { cancelAnimationFrame(pending); if (!applied || stale) apply(); },
  });
  if (!ok) { cancelAnimationFrame(pending); restore(); return; }
  commitAdjust(spec.title, l, target, b, base, textBefore);
}
function commitAdjust(title, l, target, b, base, textBefore) {
  const doc = S.doc, extra = {};
  if (textBefore) { l.text = null; extra.text = [textBefore, null]; }
  doc.pushPix(title, l.id, target, b, base, extra);
  doc.touch('struct'); S.render();
}
// One-click version (no dialog).
export function quickAdjust(title, run) {
  const doc = S.doc;
  if (!doc) return;
  doc.endLive();
  const l = doc.layer;
  if (!l) return;
  const target = doc.target === 'mask' && l.mask ? 'mask' : 'layer';
  if (l.lockAll && target === 'layer') return toast('This layer is locked.');
  const b = doc.sel ? doc.selBounds() : { x: 0, y: 0, w: doc.w, h: doc.h };
  if (!b) return toast('The selection is empty.');
  const k = cx(target === 'mask' ? l.mask.canvas : l.canvas), base = k.getImageData(b.x, b.y, b.w, b.h), out = new ImageData(new Uint8ClampedArray(base.data), b.w, b.h);
  run(out);
  if (target === 'layer' && l.lockAlpha) for (let i = 3; i < out.data.length; i += 4) out.data[i] = base.data[i];
  mixMasked(base, out, doc.sel, doc.w, b.x, b.y);
  k.putImageData(out, b.x, b.y);
  if (target === 'mask') refreshMask(l.mask, b);
  commitAdjust(title, l, target, b, base, target === 'layer' ? clone(l.text) : null);
}

const R = (name, label, min, max, value, step = 1) => ({ name, label, type: 'range', min, max, value, step });
export const ADJUST = {
  brightness: { title: 'Brightness / Contrast', fields: [R('b', 'Brightness', -100, 100, 0), R('c', 'Contrast', -100, 100, 0)], run: (i, v) => P.brightnessContrast(i, v.b, v.c) },
  hue: { title: 'Hue / Saturation', fields: [R('hue', 'Hue', -180, 180, 0), R('sat', 'Saturation', -100, 100, 0), R('light', 'Lightness', -100, 100, 0)], run: (i, v) => P.hueSat(i, v.hue, v.sat, v.light) },
  temp: { title: 'Temperature / Tint', fields: [R('t', 'Temperature (cool to warm)', -100, 100, 0), R('n', 'Tint (green to magenta)', -100, 100, 0)], run: (i, v) => P.colorTemp(i, v.t, v.n) },
  threshold: { title: 'Threshold', fields: [R('t', 'Level', 1, 255, 128)], run: (i, v) => P.threshold(i, v.t) },
  posterize: { title: 'Posterize', fields: [R('n', 'Levels', 2, 32, 4)], run: (i, v) => P.posterize(i, v.n) },
  levels: { title: 'Levels', make: levelsUI, width: 400 },
  curves: { title: 'Curves', make: curvesUI, width: 340 },
};
export const FILTERS = {
  gaussian: { title: 'Gaussian Blur', fields: [R('r', 'Radius (px)', 0.1, 100, 4, 0.1)], run: (i, v) => P.gaussianBlur(i, v.r) },
  motion: { title: 'Motion Blur', fields: [R('a', 'Angle', 0, 180, 0), R('d', 'Distance (px)', 1, 100, 20)], run: (i, v) => P.motionBlur(i, v.a, v.d) },
  unsharp: { title: 'Unsharp Mask', fields: [R('a', 'Amount %', 1, 500, 100), R('r', 'Radius (px)', 0.1, 50, 1.5, 0.1), R('t', 'Threshold', 0, 255, 0)], run: (i, v) => P.unsharp(i, v.a, v.r, v.t) },
  noise: { title: 'Add Noise', fields: [R('a', 'Amount %', 1, 100, 20), { name: 'mono', label: 'Monochromatic', type: 'check', value: false }], run: (i, v) => P.addNoise(i, v.a, v.mono, 1234) },
  median: { title: 'Reduce Noise (Median)', fields: [R('r', 'Radius (px)', 1, 3, 1)], run: (i, v) => P.median(i, v.r) },
  pixelate: { title: 'Pixelate', fields: [R('s', 'Cell size (px)', 2, 100, 8)], run: (i, v) => P.pixelate(i, v.s) },
  vignette: { title: 'Vignette', fields: [R('a', 'Amount', 0, 100, 60), R('m', 'Midpoint', 0, 100, 40)], run: (i, v) => P.vignette(i, v.a, v.m) },
};

function levelsUI(base, update) {
  const hist = P.histogram(base), cv = h('canvas', { width: 256, height: 70, class: 'hist' });
  const g = cv.getContext('2d'), max = Math.max(1, ...hist.l.slice(1, 255));
  g.fillStyle = '#222'; g.fillRect(0, 0, 256, 70); g.fillStyle = '#aaa';
  for (let i = 0; i < 256; i++) g.fillRect(i, 70 - (Math.min(1, hist.l[i] / max) * 68), 1, 68);
  const f = form([R('inB', 'Input black', 0, 253, 0), R('gamma', 'Midtones (gamma)', 0.1, 4, 1, 0.01), R('inW', 'Input white', 2, 255, 255), R('outB', 'Output black', 0, 255, 0), R('outW', 'Output white', 0, 255, 255)], update);
  const auto = h('button', { class: 'btn sm', type: 'button', onclick: () => {
    const total = hist.l.reduce((a, b) => a + b, 0), cut = total * 0.005; let a = 0, lo = 0, hi = 255;
    for (let i = 0; i < 256; i++) { a += hist.l[i]; if (a > cut) { lo = i; break; } }
    a = 0; for (let i = 255; i >= 0; i--) { a += hist.l[i]; if (a > cut) { hi = i; break; } }
    f.set('inB', Math.min(lo, 253)); f.set('inW', Math.max(hi, lo + 2)); update();
  } }, 'Auto');
  return { el: h('div', null, cv, f.el, auto), run: (img) => { const v = f.vals; P.applyLut(img, P.levelsLut(v.inB, v.gamma, v.inW, v.outB, v.outW)); } };
}

function curvesUI(base, update) {
  const hist = P.histogram(base), pts = { rgb: [[0, 0], [255, 255]], r: [[0, 0], [255, 255]], g: [[0, 0], [255, 255]], b: [[0, 0], [255, 255]] };
  let ch = 'rgb', dragI = -1;
  const cv = h('canvas', { width: 256, height: 256, class: 'curve' }), g = cv.getContext('2d'), hmax = Math.max(1, ...hist.l.slice(1, 255));
  const colors = { rgb: '#fff', r: '#ff6060', g: '#60ff60', b: '#6aa0ff' };
  const draw = () => {
    g.fillStyle = '#1d1d1d'; g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#444'; for (let i = 0; i < 256; i++) g.fillRect(i, 256 - (hist[ch === 'rgb' ? 'l' : ch][i] / hmax) * 250, 1, 250);
    g.strokeStyle = '#333'; g.beginPath(); for (let i = 1; i < 4; i++) { g.moveTo(i * 64 + 0.5, 0); g.lineTo(i * 64 + 0.5, 256); g.moveTo(0, i * 64 + 0.5); g.lineTo(256, i * 64 + 0.5); } g.stroke();
    const lut = P.curveLut(pts[ch]);
    g.strokeStyle = colors[ch]; g.lineWidth = 1.5; g.beginPath(); for (let x = 0; x < 256; x++) g[x ? 'lineTo' : 'moveTo'](x, 255 - lut[x]); g.stroke();
    g.fillStyle = colors[ch]; for (const p of pts[ch]) { g.beginPath(); g.arc(p[0], 255 - p[1], 4, 0, 7); g.fill(); }
  };
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [Math.round(((e.clientX - r.left) / r.width) * 255), Math.round(255 - ((e.clientY - r.top) / r.height) * 255)]; };
  cv.addEventListener('pointerdown', (e) => {
    const [x, y] = pos(e), p = pts[ch];
    dragI = p.findIndex((q) => Math.hypot(q[0] - x, q[1] - y) < 9);
    if (dragI < 0) { p.push([x, Math.max(0, Math.min(255, y))]); p.sort((a, b) => a[0] - b[0]); dragI = p.findIndex((q) => q[0] === x); }
    cv.setPointerCapture(e.pointerId); draw(); update();
  });
  cv.addEventListener('pointermove', (e) => {
    if (dragI < 0) return;
    const p = pts[ch], [x, y] = pos(e), q = p[dragI], lo = dragI > 0 ? p[dragI - 1][0] + 1 : 0, hi = dragI < p.length - 1 ? p[dragI + 1][0] - 1 : 255;
    if (dragI > 0 && dragI < p.length - 1) q[0] = Math.max(lo, Math.min(hi, x));
    q[1] = Math.max(0, Math.min(255, y)); draw(); update();
  });
  cv.addEventListener('pointerup', () => { dragI = -1; });
  cv.addEventListener('dblclick', (e) => { const [x, y] = pos(e), p = pts[ch], i = p.findIndex((q) => Math.hypot(q[0] - x, q[1] - y) < 9); if (i > 0 && i < p.length - 1) { p.splice(i, 1); draw(); update(); } });
  const sel = h('select', { 'aria-label': 'Channel', onchange: () => { ch = sel.value; draw(); } }, [['rgb', 'RGB'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue']].map((o) => h('option', { value: o[0] }, o[1])));
  const reset = h('button', { class: 'btn sm', type: 'button', onclick: () => { pts[ch] = [[0, 0], [255, 255]]; draw(); update(); } }, 'Reset channel');
  draw();
  return { el: h('div', null, h('div', { class: 'row' }, h('label', { class: 'fld' }, h('span', null, 'Channel'), sel), reset), cv, h('p', { class: 'muted sm' }, 'Click to add a point, drag to move, double-click a point to remove it.')),
    run: (img) => { const m = P.curveLut(pts.rgb), r = P.curveLut(pts.r), gg = P.curveLut(pts.g), b = P.curveLut(pts.b); P.applyLut(img, P.makeLut((v) => m[r[v]]), P.makeLut((v) => m[gg[v]]), P.makeLut((v) => m[b[v]])); } };
}

// ---------- sizes ----------
export async function imageSizeDialog() {
  const d = S.doc, ratio = d.w / d.h;
  const f = form([
    { name: 'w', label: 'Width (px)', type: 'number', value: d.w, min: 1, max: MAX_SIDE },
    { name: 'h', label: 'Height (px)', type: 'number', value: d.h, min: 1, max: MAX_SIDE },
    { name: 'lock', label: 'Keep proportions', type: 'check', value: true },
  ], (v, n) => { if (!v.lock) return; if (n === 'w') f.set('h', Math.max(1, Math.round(v.w / ratio))); if (n === 'h') f.set('w', Math.max(1, Math.round(v.h * ratio))); });
  const ok = await modal({ title: 'Image size', body: f.el, ok: 'Resize', width: 340, onOk: () => { const { w, h: hh } = f.vals; if (!(w >= 1 && hh >= 1) || w > MAX_SIDE || hh > MAX_SIDE || w * hh > MAX_PIXELS) { toast(`Use sizes up to ${MAX_SIDE} px and ${MAX_PIXELS / 1e6} megapixels.`); return false; } } });
  if (ok) { d.endLive(); d.resizeImage(Math.round(f.vals.w), Math.round(f.vals.h)); d.view.fit = true; }
}
export async function canvasSizeDialog() {
  const d = S.doc, anchors = ['Top left', 'Top', 'Top right', 'Left', 'Centre', 'Right', 'Bottom left', 'Bottom', 'Bottom right'].map((t, i) => [i, t]);
  const f = form([
    { name: 'w', label: 'Width (px)', type: 'number', value: d.w, min: 1, max: MAX_SIDE }, { name: 'h', label: 'Height (px)', type: 'number', value: d.h, min: 1, max: MAX_SIDE },
    { name: 'a', label: 'Anchor', type: 'select', value: 4, options: anchors },
  ]);
  const ok = await modal({ title: 'Canvas size', body: h('div', null, f.el, h('p', { class: 'muted sm' }, 'Making the canvas smaller crops the image; making it larger adds transparent space.')), ok: 'Apply', width: 340, onOk: () => { const { w, h: hh } = f.vals; if (!(w >= 1 && hh >= 1) || w > MAX_SIDE || hh > MAX_SIDE || w * hh > MAX_PIXELS) { toast(`Use sizes up to ${MAX_SIDE} px and ${MAX_PIXELS / 1e6} megapixels.`); return false; } } });
  if (!ok) return;
  const w = Math.round(f.vals.w), hh = Math.round(f.vals.h), a = f.vals.a, col = a % 3, row = Math.floor(a / 3);
  d.endLive();
  d.resizeCanvas(w, hh, Math.round(((w - d.w) * col) / 2), Math.round(((hh - d.h) * row) / 2));
  d.view.fit = true;
}

// ---------- export ----------
export async function exportDialog() {
  const doc = S.doc;
  if (!doc) return;
  doc.endLive();
  let blob = null, timer = 0, token = 0;
  const info = h('p', { class: 'muted' }, 'Preparing...'), prev = h('img', { class: 'xprev', alt: 'Preview' });
  const f = form([
    { name: 'name', label: 'File name', type: 'text', value: doc.name },
    { name: 'type', label: 'Format', type: 'select', value: 'image/png', options: [['image/png', 'PNG (lossless, keeps transparency)'], ['image/jpeg', 'JPEG (smaller photos)'], ['image/webp', 'WebP (small, keeps transparency)']] },
    R('q', 'Quality', 1, 100, 90),
  ], (v, n) => { if (n !== 'name') { clearTimeout(timer); timer = setTimeout(gen, 250); } qrow.style.display = v.type === 'image/png' ? 'none' : ''; });
  const qrow = f.el.children[2];
  async function gen() {
    const my = ++token;
    try {
      const b = await exportBlob(doc, f.vals.type, f.vals.q / 100);
      if (my !== token) return;
      blob = b; info.textContent = `${doc.w} x ${doc.h} px, about ${b.size > 1e6 ? (b.size / 1e6).toFixed(2) + ' MB' : Math.round(b.size / 1024) + ' KB'}`;
      URL.revokeObjectURL(prev.src); prev.src = URL.createObjectURL(b);
    } catch (e) { if (my === token) { blob = null; info.textContent = e.message; } }
  }
  qrow.style.display = 'none';
  gen();
  const ok = await modal({ title: 'Export image', body: h('div', null, f.el, prev, info), ok: 'Save', width: 400, onOk: () => { if (!blob) { toast(info.textContent); return false; } } });
  token++; clearTimeout(timer);
  if (ok && blob) { const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[f.vals.type]; download(blob, `${(f.vals.name || 'image').replace(/[\\/:*?"<>|]/g, '_')}.${ext}`); toast('Exported ' + ext.toUpperCase()); }
  URL.revokeObjectURL(prev.src);
}

// ---------- layer style ----------
export async function layerStyleDialog() {
  const doc = S.doc, l = doc && doc.layer;
  if (!l) return;
  doc.endLive();
  const before = doc.snap(), old = clone(l.fx), fx = clone(l.fx) || defaultFx();
  l.fx = fx;
  const sec = (key, title, fields) => { const f = form(fields.map((x) => ({ ...x, value: fx[key][x.name] })), (v) => { Object.assign(fx[key], v); S.render(); }); return h('fieldset', null, h('legend', null, h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: fx[key].on, onchange: (e) => { fx[key].on = e.target.checked; S.render(); } }), title)), f.el); };
  const body = h('div', null,
    sec('shadow', 'Drop shadow', [{ name: 'color', label: 'Colour', type: 'color' }, R('opacity', 'Opacity', 0, 1, 0, 0.05), R('dx', 'Offset X', -100, 100, 0), R('dy', 'Offset Y', -100, 100, 0), R('blur', 'Blur', 0, 100, 0)]),
    sec('stroke', 'Outside stroke', [{ name: 'color', label: 'Colour', type: 'color' }, R('size', 'Size', 1, 60, 0), R('opacity', 'Opacity', 0, 1, 0, 0.05)]),
    sec('overlay', 'Colour overlay', [{ name: 'color', label: 'Colour', type: 'color' }, R('opacity', 'Opacity', 0, 1, 0, 0.05)]));
  S.render();
  const ok = await modal({ title: 'Layer style: ' + l.name, body, width: 400, onCancel: () => { l.fx = old; S.render(); } });
  if (!ok) { l.fx = old; S.render(); return; }
  if (!fx.shadow.on && !fx.stroke.on && !fx.overlay.on) l.fx = null;
  doc.push({ type: 'struct', label: 'Layer style', before, after: doc.snap(), cost: 2000 });
  doc.touch('struct'); S.render();
}

// ---------- text ----------
const FONTS = [['Arial, Helvetica, sans-serif', 'Arial'], ['"Segoe UI", system-ui, sans-serif', 'Segoe UI'], ['Verdana, Geneva, sans-serif', 'Verdana'], ['"Trebuchet MS", sans-serif', 'Trebuchet MS'], ['Georgia, serif', 'Georgia'], ['"Times New Roman", Times, serif', 'Times New Roman'], ['"Courier New", monospace', 'Courier New'], ['Impact, sans-serif', 'Impact'], ['"Comic Sans MS", cursive', 'Comic Sans MS']];
S.editText = async (layer, at) => {
  const doc = S.doc;
  if (!doc) return;
  doc.endLive();
  const o = S.opt.text, t0 = layer ? clone(layer.text) : { str: '', x: at.x, y: at.y, color: S.fg, ...o };
  const f = form([
    { name: 'str', label: 'Text', type: 'textarea', value: t0.str, rows: 4 },
    { name: 'family', label: 'Font', type: 'select', value: t0.family, options: FONTS },
    { name: 'size', label: 'Size (px)', type: 'number', value: t0.size, min: 4, max: 2000 },
    { name: 'color', label: 'Colour', type: 'color', value: t0.color },
    { name: 'bold', label: 'Bold', type: 'check', value: t0.bold }, { name: 'italic', label: 'Italic', type: 'check', value: t0.italic },
    { name: 'align', label: 'Align', type: 'select', value: t0.align, options: [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] },
    R('lh', 'Line height', 0.8, 3, t0.lh, 0.05), R('spacing', 'Letter spacing (px)', -10, 50, t0.spacing || 0, 0.5),
  ], () => preview());
  let pv, savedCanvas, savedText;
  const cur = () => ({ ...t0, ...f.vals, size: Math.max(4, f.vals.size || 4) });
  const preview = () => {
    const t = cur(), c = mk(doc.w, doc.h);
    if (String(t.str).trim()) drawText(cx(c), t);
    if (layer) layer.canvas = c; else pv.canvas = c;
    S.render();
  };
  if (layer) { savedCanvas = layer.canvas; savedText = layer.text; } else { pv = new Layer(doc.w, doc.h, 'Text'); doc.layers.splice(doc.layers.indexOf(doc.layer) + 1, 0, pv); }
  const undoPreview = () => { if (layer) { layer.canvas = savedCanvas; layer.text = savedText; } else doc.layers.splice(doc.layers.indexOf(pv), 1); S.render(); };
  preview();
  const ok = await modal({ title: layer ? 'Edit text' : 'Add text', body: f.el, width: 400, noEnter: false, onCancel: undoPreview });
  if (!ok) { undoPreview(); return; }
  const t = cur();
  undoPreview();
  if (!String(t.str).trim()) { if (layer) toast('Text cannot be empty. Delete the layer instead.'); return; }
  Object.assign(S.opt.text, { family: t.family, size: t.size, bold: t.bold, italic: t.italic, align: t.align, lh: t.lh, spacing: t.spacing });
  if (layer) doc.setText(layer, t);
  else { const nl = doc.addLayer('Text', null, 'Add text'); doc.setText(nl, t); }
  S.render();
};

// ---------- help ----------
export function shortcutsDialog() {
  const rows = [
    ['Tools', 'V Move Â· M Marquee Â· L Lasso Â· W Magic wand Â· C Crop Â· I Eyedropper Â· B Brush Â· N Pencil Â· E Eraser Â· S Clone stamp Â· R Blur (Shift+R cycles blur/sharpen/smudge) Â· O Dodge (Shift+O toggles burn) Â· G Paint bucket (Shift+G toggles gradient) Â· T Text Â· U Shape Â· H Hand Â· Z Zoom'],
    ['Colours', 'X swap Â· D default (black/white) Â· Alt+Backspace fill foreground Â· Ctrl+Backspace fill background'],
    ['Brush', '[ and ] change size Â· Shift+click draws a straight line Â· Alt+click sets the clone source'],
    ['Selection', 'Ctrl+A all Â· Ctrl+D deselect Â· Ctrl+Shift+I invert Â· Shift/Alt while selecting adds/subtracts'],
    ['View', 'Space+drag pans Â· Alt+wheel or Ctrl+wheel zooms Â· Ctrl+0 fit Â· Ctrl+1 100% Â· Ctrl+plus/minus zoom'],
    ['Edit', 'Ctrl+Z undo Â· Ctrl+Shift+Z or Ctrl+Y redo Â· Ctrl+T free transform Â· Ctrl+J layer via copy Â· Delete clears selection'],
    ['Layers', 'Ctrl+Shift+N new Â· Ctrl+E merge down Â· Ctrl+Shift+E merge visible Â· Ctrl+[ ] reorder'],
  ];
  return modal({ title: 'Keyboard shortcuts', body: h('div', { class: 'sc' }, rows.map(([a, b]) => h('p', null, h('b', null, a + ': '), b))), cancel: null, ok: 'Close', width: 560 });
}
export function aboutDialog() {
  return modal({ title: 'PixelStudio Photoshop Pro', cancel: null, ok: 'Close', width: 460, body: h('div', { class: 'sc' },
    h('p', null, 'A layered image editor in one small HTML file. Everything runs in your browser; no image is uploaded anywhere.'),
    h('p', null, 'It is not Adobe Photoshop. It covers everyday editing: layers, masks, selections, brushes, retouching, adjustments, filters, text and export. See the README for what it does not do (CMYK, RAW, 16-bit editing, smart objects, adjustment layers, plug-ins).'),
    h('p', { class: 'muted' }, 'MIT licensed. Projects keep everything in .pxs; PSD export keeps layers, names, opacity, blend modes and visibility but not masks (they are baked in), layer styles or live text.')) });
}

