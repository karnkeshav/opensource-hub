// Side panels and bars: toolbox, tool options, layers, history, colour, document tabs, status line.
import { S, swapColors, hexRgb, rgbHex } from './state.js';
import { h } from './util.js';
import { mk } from '../model.js';
import { TOOLS, TOOL_LIST, OPTS } from '../tools.js';
import { setZoom, fitDoc } from './view.js';
import { askText } from './dialogs.js';

const el = {};
const svg = (inner) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const ic = (inner) => h('span', { class: 'svg', innerHTML: svg(inner) });
const SWATCHES = ['#000000', '#404040', '#808080', '#bfbfbf', '#ffffff', '#c1272d', '#ed1c24', '#f7931e', '#fcee21', '#8cc63f', '#009245', '#006837', '#22b5b0', '#29abe2', '#0071bc', '#2e3192', '#662d91', '#93278f', '#d4145a', '#c69c6d', '#8b5e3c', '#603813', '#f9c9a8', '#ffe4c4'];

export function initPanels(refs) {
  Object.assign(el, refs);
  buildToolbox();
  S.setTool = setTool;
  S.panels = (kind) => {
    if (kind === 'color') return color();
    if (kind === 'thumbs') return layers();
    tabs(); layers(); history(); color(); options(); status();
  };
  S.status = status;
  S.options = options;
}

// ---------- toolbox ----------
function buildToolbox() {
  el.tools.replaceChildren(
    ...TOOL_LIST.map(([id, name, key, path]) => h('button', { class: 'tb', type: 'button', 'data-tool': id, title: key ? `${name} (${key})` : name, 'aria-label': name, onclick: () => setTool(id) }, ic(path))),
    h('div', { class: 'sw' },
      h('button', { id: 'sw-bg', class: 'swbg', type: 'button', title: 'Background colour (click to change)', 'aria-label': 'Background colour', onclick: () => pick('bg') }),
      h('button', { id: 'sw-fg', class: 'swfg', type: 'button', title: 'Foreground colour (click to change)', 'aria-label': 'Foreground colour', onclick: () => pick('fg') }),
      h('button', { class: 'swap', type: 'button', title: 'Swap colours (X)', 'aria-label': 'Swap colours', onclick: swapColors }, 'â‡„'),
      h('button', { class: 'swdef', type: 'button', title: 'Default colours (D)', 'aria-label': 'Default colours', onclick: () => { S.fg = '#000000'; S.bg = '#ffffff'; color(); } }, 'â– ')));
}
export function setTool(id) {
  if (!TOOLS[id]) return;
  const old = TOOLS[S.tool];
  if (old && old.cancel) old.cancel();
  const d = S.doc;
  if (d && d.float && !d.float.free) d.commitFloat('Move');
  if (S.tool !== id) S.prevTool = S.tool;
  S.tool = id;
  for (const b of el.tools.querySelectorAll('.tb')) b.classList.toggle('on', b.dataset.tool === id);
  options();
  S.cursor(typeof TOOLS[id].cursor === 'string' ? TOOLS[id].cursor : 'default');
  S.render();
}
function pick(which) {
  const i = h('input', { type: 'color', value: S[which], style: { position: 'fixed', left: '-100px' }, oninput: () => { S[which] = i.value; color(); }, onchange: () => i.remove() });
  document.body.append(i); i.click();
}

// ---------- options bar ----------
export function options() {
  const bar = el.opts, t = S.tool, o = S.opt[t], d = S.doc;
  const kids = [h('b', { class: 'tn' }, (TOOL_LIST.find((x) => x[0] === t) || [0, t])[1])];
  const live = d && d.float && d.float.free;
  if (live) kids.push(h('span', { class: 'muted' }, 'Free transform: drag handles to scale, outside to rotate, Shift keeps proportions.'), h('button', { class: 'btn sm primary', type: 'button', onclick: () => { d.commitFloat('Free transform'); S.render(); S.panels(); } }, 'Apply (Enter)'), h('button', { class: 'btn sm', type: 'button', onclick: () => { d.cancelFloat(); S.render(); S.panels(); } }, 'Cancel (Esc)'));
  for (const spec of OPTS[t] || []) {
    const [k, label, type, a, b] = spec;
    if (k === 'note') { kids.push(h('span', { class: 'muted note' }, label)); continue; }
    if (type === 'select') {
      const opts = a;
      const s = h('select', { 'aria-label': label, onchange: () => { o[k] = isNaN(+s.value) ? s.value : +s.value; if (t === 'shape') options(); } }, opts.map((v) => h('option', { value: v[0], selected: String(v[0]) === String(o[k]) }, v[1])));
      kids.push(h('label', { class: 'of' }, label, s));
    } else if (type === 'mode') {
      kids.push(h('span', { class: 'seg', role: 'group', 'aria-label': 'Selection mode' }, [['replace', 'New', 'New selection'], ['add', '+', 'Add to selection (Shift)'], ['sub', 'âˆ’', 'Subtract (Alt)'], ['inter', 'âˆ©', 'Intersect (Shift+Alt)']].map(([m, txt, tip]) => h('button', { type: 'button', class: o.mode === m ? 'on' : '', title: tip, 'aria-label': tip, onclick: () => { o.mode = m; options(); } }, txt))));
    } else if (type === 'check') {
      kids.push(h('label', { class: 'of chk' }, h('input', { type: 'checkbox', checked: !!o[k], onchange: (e) => { o[k] = e.target.checked; } }), label));
    } else if (type === 'color') {
      kids.push(h('input', { type: 'color', class: 'oc', value: o[k], 'aria-label': k, oninput: (e) => { o[k] = e.target.value; } }));
    } else if (type === 'range') {
      if (t === 'shape' && ((k === 'radius' && o.kind !== 'rounded') || (k === 'sides' && o.kind !== 'polygon' && o.kind !== 'star'))) continue;
      const r = h('input', { type: 'range', min: a, max: b, value: o[k], 'aria-label': label }), n = h('input', { type: 'number', class: 'on', min: a, max: b, value: o[k], 'aria-label': label + ' value' });
      r.oninput = () => { o[k] = +r.value; n.value = r.value; S.overlay(); };
      n.oninput = () => { const v = Math.max(a, Math.min(b, +n.value || a)); o[k] = v; r.value = v; S.overlay(); };
      kids.push(h('label', { class: 'of' }, label, r, n));
    }
  }
  if (t === 'crop') kids.push(h('button', { class: 'btn sm primary', type: 'button', onclick: () => TOOLS.crop.commit() }, 'Apply'));
  if (t === 'zoom') kids.push(h('button', { class: 'btn sm', type: 'button', onclick: () => { fitDoc(); S.render(); S.status(); } }, 'Fit'), h('button', { class: 'btn sm', type: 'button', onclick: () => setZoom(1) }, '100%'));
  bar.replaceChildren(...kids);
}

// ---------- colour panel ----------
function color() {
  const fg = document.getElementById('sw-fg'), bg = document.getElementById('sw-bg');
  if (fg) fg.style.background = S.fg;
  if (bg) bg.style.background = S.bg;
  const box = el.color;
  if (!box.firstChild) {
    box.replaceChildren(
      h('div', { class: 'cp' }, ...['r', 'g', 'b'].map((c, i) => h('label', { class: 'cs' }, c.toUpperCase(), h('input', { type: 'range', min: 0, max: 255, 'data-c': i, 'aria-label': c.toUpperCase(), oninput: (e) => { const v = hexRgb(S.fg); v[i] = +e.target.value; S.fg = rgbHex(...v); color(); } }))),
        h('label', { class: 'cs' }, '#', h('input', { type: 'text', id: 'cp-hex', maxlength: 7, 'aria-label': 'Hex colour', onchange: (e) => { const v = e.target.value.trim(); if (/^#?[0-9a-f]{6}$/i.test(v)) { S.fg = (v[0] === '#' ? v : '#' + v).toLowerCase(); color(); } else e.target.value = S.fg; } }))),
      h('div', { class: 'swatches' }, SWATCHES.map((c) => h('button', { type: 'button', class: 'swc', style: { background: c }, title: c + ' (Alt+click sets background)', 'aria-label': 'Swatch ' + c, onclick: (e) => { if (e.altKey) S.bg = c; else S.fg = c; color(); } }))));
  }
  const v = hexRgb(S.fg);
  box.querySelectorAll('input[data-c]').forEach((i) => { i.value = v[+i.dataset.c]; });
  const hx = box.querySelector('#cp-hex'); if (hx && document.activeElement !== hx) hx.value = S.fg;
}

// ---------- layers ----------
const thumb = (canvas, w, hh) => {
  const c = mk(40, 40), k = c.getContext('2d'), s = Math.min(40 / w, 40 / hh), tw = w * s, th = hh * s;
  k.fillStyle = '#ccc'; k.fillRect(0, 0, 40, 40); k.fillStyle = '#fff'; for (let y = 0; y < 40; y += 8) for (let x = ((y / 8) & 1) * 8; x < 40; x += 16) k.fillRect(x, y, 8, 8);
  k.imageSmoothingQuality = 'medium'; k.drawImage(canvas, (40 - tw) / 2, (40 - th) / 2, tw, th);
  c.className = 'th';
  return c;
};
function layers() {
  const box = el.layers, d = S.doc;
  if (!d) { box.replaceChildren(); return; }
  const l = d.layer;
  if (l) { el.blend.value = l.blend; el.opacity.value = Math.round(l.opacity * 100); el.opNum.value = Math.round(l.opacity * 100); el.lockA.classList.toggle('on', l.lockAlpha); el.lockAll.classList.toggle('on', l.lockAll); }
  el.blend.disabled = el.opacity.disabled = !l;
  const rows = [...d.layers].reverse().map((ly) => {
    const row = h('div', { class: 'ly' + (ly.id === d.activeId ? ' on' : ''), draggable: 'true', 'data-id': ly.id, role: 'option', 'aria-selected': ly.id === d.activeId ? 'true' : 'false', tabindex: -1 },
      h('button', { class: 'eye' + (ly.visible ? ' on' : ''), type: 'button', title: ly.visible ? 'Hide layer' : 'Show layer', 'aria-label': (ly.visible ? 'Hide ' : 'Show ') + ly.name, onclick: (e) => { e.stopPropagation(); d.set(ly, { visible: !ly.visible }, ly.visible ? 'Hide layer' : 'Show layer'); } }, ly.visible ? 'â—‰' : 'â—‹'),
      (() => { const t = thumb(ly.canvas, d.w, d.h); if (ly.text) t.title = 'Text layer'; t.onclick = () => { d.activeId = ly.id; d.target = 'layer'; d.touch('struct'); }; if (d.target === 'layer' || ly.id !== d.activeId) t.classList.add('sel'); return t; })(),
      ly.mask ? (() => { const t = thumb(ly.mask.canvas, d.w, d.h); t.classList.add('mk'); if (!ly.maskOn) t.classList.add('off'); if (ly.id === d.activeId && d.target === 'mask') t.classList.add('sel'); t.title = 'Layer mask (click to edit; Shift+click to disable)'; t.onclick = (e) => { e.stopPropagation(); d.activeId = ly.id; if (e.shiftKey) d.set(ly, { maskOn: !ly.maskOn }, 'Toggle mask'); else { d.target = 'mask'; d.touch('struct'); } }; return t; })() : null,
      h('span', { class: 'nm', title: 'Double-click to rename' }, ly.name, ly.fx ? h('i', { class: 'fx' }, ' fx') : null),
      ly.lockAll || ly.lockAlpha ? h('span', { class: 'lk', title: 'Locked' }, 'ðŸ”’') : null);
    row.onclick = () => { if (d.activeId !== ly.id) { d.activeId = ly.id; if (!ly.mask) d.target = 'layer'; d.touch('struct'); } };
    row.ondblclick = async () => { if (ly.text) { d.activeId = ly.id; S.editText(ly); return; } const n = await askText('Rename layer', 'Name', ly.name); if (n !== null && n.trim() && n !== ly.name) d.set(ly, { name: n.trim() }, 'Rename layer'); };
    row.ondragstart = (e) => { e.dataTransfer.setData('text/plain', String(ly.id)); e.dataTransfer.effectAllowed = 'move'; };
    row.ondragover = (e) => { e.preventDefault(); const r = row.getBoundingClientRect(); row.classList.toggle('dt', e.clientY < r.top + r.height / 2); row.classList.toggle('db', e.clientY >= r.top + r.height / 2); };
    row.ondragleave = () => row.classList.remove('dt', 'db');
    row.ondrop = (e) => {
      e.preventDefault(); row.classList.remove('dt', 'db');
      const id = +e.dataTransfer.getData('text/plain'), from = d.layers.findIndex((x) => x.id === id), tIdx = d.layers.indexOf(ly), above = e.clientY < row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2;
      if (from < 0 || id === ly.id) return;
      const t2 = tIdx - (from < tIdx ? 1 : 0);
      d.moveLayer(id, above ? t2 + 1 : t2);
    };
    return row;
  });
  box.replaceChildren(...rows);
}

// ---------- history ----------
function history() {
  const box = el.history, d = S.doc;
  if (!d) { box.replaceChildren(); return; }
  box.replaceChildren(...d.hist.map((e, i) => h('button', { type: 'button', class: 'hs' + (i === d.pos ? ' on' : '') + (i > d.pos ? ' fut' : ''), onclick: () => { d.goto(i); S.render(); S.panels(); } }, e.label)));
  const on = box.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' });
}

// ---------- document tabs ----------
function tabs() {
  el.tabs.replaceChildren(...S.docs.map((d) => h('div', { class: 'tab' + (d === S.doc ? ' on' : ''), role: 'tab', 'aria-selected': d === S.doc ? 'true' : 'false' },
    h('button', { type: 'button', class: 'tl', onclick: () => S.openDoc(d, true), title: d.name }, (d.dirty ? 'â— ' : '') + d.name),
    h('button', { type: 'button', class: 'tx', title: 'Close', 'aria-label': 'Close ' + d.name, onclick: () => S.closeDoc(d) }, 'Ã—'))));
  el.start.hidden = !!S.doc;
  document.title = (S.doc ? S.doc.name + ' - ' : '') + 'PixelStudio Photoshop Pro';
}

// ---------- status ----------
function status() {
  const d = S.doc;
  const pct = d ? String(Math.round(d.view.z * 100)) : '100';
  if (![...el.zoom.options].some((o) => o.value === pct)) { const tmp = el.zoom.querySelector('[data-tmp]'); if (tmp) tmp.remove(); el.zoom.append(h('option', { value: pct, 'data-tmp': '1' }, pct + '%')); }
  el.zoom.value = pct;
  el.dims.textContent = d ? `${d.w} x ${d.h} px` : '';
  const b = d && d.sel && d.selBounds();
  el.selinfo.textContent = b ? `Selection ${b.w} x ${b.h}` : '';
  for (const id of ['b-undo', 'b-redo']) { const x = document.getElementById(id); if (x) x.disabled = !d || (id === 'b-undo' ? d.pos <= 0 : d.pos >= d.hist.length - 1); }
}


