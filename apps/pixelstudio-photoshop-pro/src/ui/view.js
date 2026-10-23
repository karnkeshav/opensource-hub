// The canvas view: pan/zoom, drawing the composite, the overlay (selection ants, tool previews) and pointer routing.
import { S } from './state.js';
import { renderDoc, mk, cx } from '../model.js';
import { TOOLS, transform } from '../tools.js';
import { edgeSegments } from '../core/select.js';

let wrap, cv, ov, ctx, octx, stage, dpr = 1, W = 0, H = 0, space = false, drag = null, raf = 0, oraf = 0, phase = 0, checker = null;
let segCache = { sel: null, segs: [] };

export function initView(host) {
  wrap = host;
  cv = document.createElement('canvas'); ov = document.createElement('canvas'); stage = document.createElement('canvas');
  cv.className = 'cv'; ov.className = 'cv ov'; ov.tabIndex = 0; ov.setAttribute('aria-label', 'Canvas');
  wrap.append(cv, ov);
  ctx = cv.getContext('2d'); octx = ov.getContext('2d');
  new ResizeObserver(resize).observe(wrap);
  ov.addEventListener('pointerdown', down); ov.addEventListener('pointermove', move); ov.addEventListener('pointerup', up); ov.addEventListener('pointercancel', up);
  ov.addEventListener('pointerleave', () => { if (S.ptr) { S.ptr.in = false; S.overlay(); } });
  ov.addEventListener('wheel', wheel, { passive: false });
  ov.addEventListener('contextmenu', (e) => e.preventDefault());
  S.render = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawMain(); drawOverlay(); }); };
  S.overlay = () => { if (!oraf) oraf = requestAnimationFrame(() => { oraf = 0; drawOverlay(); }); };
  S.cursor = (c) => { ov.style.cursor = c; };
  S.zoomAt = zoomAt;
  setInterval(() => { if (S.doc && (S.doc.sel || S.doc.float) && !document.hidden) { phase = (phase + 1) % 16; S.overlay(); } }, 140);
  resize();
}
export const setSpace = (v) => { space = v; if (ov) ov.style.cursor = v ? 'grab' : ''; };
export const viewSize = () => ({ w: W, h: H });

function resize() {
  dpr = window.devicePixelRatio || 1;
  W = wrap.clientWidth; H = wrap.clientHeight;
  for (const c of [cv, ov, stage]) { c.width = Math.max(1, Math.round(W * dpr)); c.height = Math.max(1, Math.round(H * dpr)); }
  cv.style.width = ov.style.width = W + 'px'; cv.style.height = ov.style.height = H + 'px';
  for (const d of S.docs) if (d.view.fit) fitDoc(d);
  S.render();
}

export function fitDoc(doc = S.doc, max = 8) {
  if (!doc || !W) return;
  const z = Math.min((W - 48) / doc.w, (H - 48) / doc.h, max);
  const v = doc.view;
  v.z = Math.max(0.01, z); v.x = (W - doc.w * v.z) / 2; v.y = (H - doc.h * v.z) / 2; v.fit = true;
}
export function setZoom(z, doc = S.doc) {
  if (!doc) return;
  const v = doc.view, cxp = W / 2, cyp = H / 2, k = Math.max(0.02, Math.min(64, z)) / v.z;
  v.x = cxp - (cxp - v.x) * k; v.y = cyp - (cyp - v.y) * k; v.z *= k; v.fit = false;
  S.render(); S.status();
}
function zoomAt(sx, sy, f) {
  const doc = S.doc;
  if (!doc) return;
  const v = doc.view, nz = Math.max(0.02, Math.min(64, v.z * f)), k = nz / v.z;
  v.x = sx - (sx - v.x) * k; v.y = sy - (sy - v.y) * k; v.z = nz; v.fit = false;
  S.render(); S.status();
}
export function centerOn(doc, x, y) { const v = doc.view; v.x = W / 2 - x * v.z; v.y = H / 2 - y * v.z; v.fit = false; }
export function visibleCenter(doc) { const v = doc.view; return { x: Math.max(0, Math.min(doc.w, (W / 2 - v.x) / v.z)), y: Math.max(0, Math.min(doc.h, (H / 2 - v.y) / v.z)) }; }

function getChecker() {
  if (checker) return checker;
  const c = mk(16, 16), k = c.getContext('2d');
  k.fillStyle = '#ffffff'; k.fillRect(0, 0, 16, 16); k.fillStyle = '#cfcfcf'; k.fillRect(0, 0, 8, 8); k.fillRect(8, 8, 8, 8);
  return (checker = ctx.createPattern(c, 'repeat'));
}

function drawMain() {
  const doc = S.doc, w = cv.width, h = cv.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--stage').trim() || '#262626';
  ctx.fillRect(0, 0, w, h);
  if (!doc) return;
  const v = doc.view, z = v.z * dpr, ox = Math.round(v.x * dpr), oy = Math.round(v.y * dpr), dw = doc.w * z, dh = doc.h * z;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 18 * dpr; ctx.fillStyle = '#fff'; ctx.fillRect(ox, oy, dw, dh);
  ctx.restore();
  ctx.save();
  ctx.beginPath(); ctx.rect(ox, oy, dw, dh); ctx.clip();
  ctx.translate(ox, oy); ctx.fillStyle = getChecker(); ctx.fillRect(0, 0, dw, dh);
  ctx.restore();
  const sk = stage.getContext('2d');
  sk.setTransform(1, 0, 0, 1, 0, 0); sk.globalAlpha = 1; sk.globalCompositeOperation = 'source-over'; sk.clearRect(0, 0, w, h);
  renderDoc(sk, doc, z, ox, oy, w, h);
  ctx.drawImage(stage, 0, 0);
  if (v.z >= 8) { // pixel grid
    ctx.save(); ctx.strokeStyle = 'rgba(128,128,128,.35)'; ctx.lineWidth = 1; ctx.beginPath();
    const x0 = Math.max(0, Math.floor(-ox / z)), x1 = Math.min(doc.w, Math.ceil((w - ox) / z)), y0 = Math.max(0, Math.floor(-oy / z)), y1 = Math.min(doc.h, Math.ceil((h - oy) / z));
    for (let x = x0; x <= x1; x++) { const X = Math.round(ox + x * z) + 0.5; ctx.moveTo(X, Math.max(0, oy + y0 * z)); ctx.lineTo(X, Math.min(h, oy + y1 * z)); }
    for (let y = y0; y <= y1; y++) { const Y = Math.round(oy + y * z) + 0.5; ctx.moveTo(Math.max(0, ox + x0 * z), Y); ctx.lineTo(Math.min(w, ox + x1 * z), Y); }
    ctx.stroke(); ctx.restore();
  }
}

function drawOverlay() {
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, ov.width, ov.height);
  const doc = S.doc;
  if (!doc) return;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const v = doc.view, f = doc.float;
  // marching ants
  if (doc.sel && !(f && (f.sx !== 1 || f.sy !== 1 || f.rot))) {
    if (segCache.sel !== doc.sel) segCache = { sel: doc.sel, segs: edgeSegments(doc.sel, doc.w, doc.h, doc.selBounds()) };
    const segs = segCache.segs, ox = v.x + (f ? f.tx : 0) * v.z, oy = v.y + (f ? f.ty : 0) * v.z;
    if (segs.length) {
      const path = new Path2D();
      for (let i = 0; i < segs.length; i += 4) { path.moveTo(ox + segs[i] * v.z, oy + segs[i + 1] * v.z); path.lineTo(ox + segs[i + 2] * v.z, oy + segs[i + 3] * v.z); }
      octx.lineWidth = 1; octx.strokeStyle = '#fff'; octx.setLineDash([]); octx.stroke(path);
      octx.strokeStyle = '#000'; octx.setLineDash([4, 4]); octx.lineDashOffset = -phase * 0.5; octx.stroke(path); octx.setLineDash([]);
    }
  }
  if (f && f.free) transform.overlay(octx, v);
  else { const t = TOOLS[S.tool]; if (t && t.overlay) t.overlay(octx, v); }
}

// ---- pointer routing ----
function mkp(e) {
  const r = ov.getBoundingClientRect(), v = S.doc.view, sx = e.clientX - r.left, sy = e.clientY - r.top;
  return { x: (sx - v.x) / v.z, y: (sy - v.y) / v.z, sx, sy, pressure: e.pointerType === 'pen' ? e.pressure || 0.5 : 1, pen: e.pointerType === 'pen', shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, dbl: e.detail >= 2 };
}
const handler = () => (S.doc.float && S.doc.float.free ? transform : TOOLS[S.tool]);

function down(e) {
  if (!S.doc) return;
  ov.focus({ preventScroll: true });
  if (e.button === 2) return;
  ov.setPointerCapture(e.pointerId);
  const p = mkp(e), v = S.doc.view;
  if (e.button === 1 || space || S.tool === 'hand') { drag = { pan: true, sx: e.clientX, sy: e.clientY, vx: v.x, vy: v.y }; ov.style.cursor = 'grabbing'; return; }
  if (e.button !== 0) return;
  const h = handler();
  drag = { h };
  h.down && h.down(p);
}
function move(e) {
  const doc = S.doc;
  if (!doc) return;
  const p = mkp(e);
  S.ptr = { sx: p.sx, sy: p.sy, in: true };
  const xy = document.getElementById('st-xy');
  if (xy) xy.textContent = `${Math.floor(p.x)}, ${Math.floor(p.y)} px`;
  if (drag && drag.pan) { const v = doc.view; v.x = drag.vx + e.clientX - drag.sx; v.y = drag.vy + e.clientY - drag.sy; v.fit = false; S.render(); return; }
  if (drag) {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    if (evs.length > 1) for (const ce of evs) drag.h.move && drag.h.move(mkp(ce)); else drag.h.move && drag.h.move(p);
    S.overlay();
    return;
  }
  const h = handler();
  if (h.hover) h.hover(p);
  if (space || S.tool === 'hand') ov.style.cursor = 'grab';
  else if (h === transform) ov.style.cursor = transform.cursor(p);
  else if (!h.hover || h.cursor) ov.style.cursor = typeof h.cursor === 'function' ? h.cursor(p) : h.cursor || 'default';
  S.overlay();
}
function up(e) {
  if (!S.doc || !drag) return;
  const d = drag; drag = null;
  if (d.pan) { ov.style.cursor = space || S.tool === 'hand' ? 'grab' : ''; return; }
  d.h.up && d.h.up(mkp(e));
  S.render(); S.status();
}
function wheel(e) {
  if (!S.doc) return;
  e.preventDefault();
  const r = ov.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top, v = S.doc.view;
  if (e.ctrlKey || e.altKey || e.metaKey) zoomAt(sx, sy, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)));
  else { v.x -= e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX; v.y -= e.shiftKey && !e.deltaX ? 0 : e.deltaY; v.fit = false; S.render(); }
}

export const cancelDrag = () => { drag = null; };
