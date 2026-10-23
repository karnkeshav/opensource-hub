// Document model: layers, masks, selection, history and the compositor. Canvas-based, so browser only.
import { alphaBounds, mixMasked, clamp } from './core/pixels.js';
import { maskBounds, fullMask } from './core/select.js';

export const BLENDS = [
  ['Normal', 'source-over'], ['Darken', 'darken'], ['Multiply', 'multiply'], ['Color Burn', 'color-burn'], ['Lighten', 'lighten'], ['Screen', 'screen'], ['Color Dodge', 'color-dodge'],
  ['Overlay', 'overlay'], ['Soft Light', 'soft-light'], ['Hard Light', 'hard-light'], ['Difference', 'difference'], ['Exclusion', 'exclusion'], ['Hue', 'hue'], ['Saturation', 'saturation'], ['Color', 'color'], ['Luminosity', 'luminosity'],
];
export const MAX_SIDE = 16384, MAX_PIXELS = 64e6;
const HIST_BUDGET = 400e6;

export const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w | 0); c.height = Math.max(1, h | 0); return c; };
export const cx = (c) => c.getContext('2d', { willReadFrequently: true });
export const cloneCanvas = (c) => { const o = mk(c.width, c.height); cx(o).drawImage(c, 0, 0); return o; };
export const clone = (o) => (o ? JSON.parse(JSON.stringify(o)) : o);
export const clipRect = (r, w, h) => {
  const x = clamp(Math.floor(r.x), 0, w), y = clamp(Math.floor(r.y), 0, h), x1 = clamp(Math.ceil(r.x + r.w), 0, w), y1 = clamp(Math.ceil(r.y + r.h), 0, h);
  return x1 > x && y1 > y ? { x, y, w: x1 - x, h: y1 - y } : null;
};
const unionRect = (a, b) => { if (!a) return b; if (!b) return a; const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; };

// ---- layer masks: `canvas` is grey (white = visible); `alpha` is a derived canvas whose alpha is that grey, used for compositing ----
export function refreshMask(m, r) {
  const W = m.canvas.width, H = m.canvas.height;
  r = r ? clipRect(r, W, H) : { x: 0, y: 0, w: W, h: H };
  if (!r) return;
  const id = cx(m.canvas).getImageData(r.x, r.y, r.w, r.h), d = id.data;
  for (let i = 0; i < d.length; i += 4) { d[i + 3] = d[i]; d[i] = d[i + 1] = d[i + 2] = 0; }
  cx(m.alpha).putImageData(id, r.x, r.y);
}
export function newMask(w, h, v = 255) {
  const m = { canvas: mk(w, h), alpha: mk(w, h) }, c = cx(m.canvas);
  c.fillStyle = `rgb(${v},${v},${v})`; c.fillRect(0, 0, w, h);
  refreshMask(m);
  return m;
}
export function maskFromSel(w, h, sel) {
  const m = { canvas: mk(w, h), alpha: mk(w, h) }, c = cx(m.canvas), id = c.createImageData(w, h), d = id.data;
  for (let i = 0; i < w * h; i++) { const v = sel[i]; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
  c.putImageData(id, 0, 0);
  refreshMask(m);
  return m;
}

let nextLayerId = 1, nextDocId = 1;
export class Layer {
  constructor(w, h, name = 'Layer') {
    this.id = nextLayerId++; this.name = name; this.canvas = mk(w, h);
    this.visible = true; this.opacity = 1; this.blend = 'source-over'; this.lockAlpha = false; this.lockAll = false;
    this.mask = null; this.maskOn = true; this.fx = null; this.text = null;
  }
}
export const defaultFx = () => ({
  shadow: { on: false, color: '#000000', opacity: 0.6, dx: 6, dy: 6, blur: 8 },
  stroke: { on: false, color: '#ffffff', opacity: 1, size: 3 },
  overlay: { on: false, color: '#ff0000', opacity: 1 },
});
const hasFx = (l) => l.fx && (l.fx.shadow.on || l.fx.stroke.on || l.fx.overlay.on);
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

// ---- text layers ----
const measureCtx = cx(mk(8, 8));
export const fontOf = (t) => `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${t.size}px ${t.family}`;
export function textMetrics(t) {
  measureCtx.font = fontOf(t);
  if ('letterSpacing' in measureCtx) measureCtx.letterSpacing = (t.spacing || 0) + 'px';
  const lines = String(t.str).split('\n'), widths = lines.map((l) => measureCtx.measureText(l).width), w = Math.max(1, ...widths), lh = t.size * (t.lh || 1.25);
  const bx = t.align === 'center' ? t.x - w / 2 : t.align === 'right' ? t.x - w : t.x;
  return { lines, widths, w, h: lh * lines.length, lh, box: { x: bx, y: t.y, w, h: lh * lines.length } };
}
export function drawText(c, t) {
  const m = textMetrics(t);
  c.save();
  c.font = fontOf(t); c.fillStyle = t.color; c.textBaseline = 'top'; c.textAlign = t.align || 'left';
  if ('letterSpacing' in c) c.letterSpacing = (t.spacing || 0) + 'px';
  m.lines.forEach((ln, i) => c.fillText(ln, t.x, t.y + i * m.lh + (m.lh - t.size) / 2));
  c.restore();
}

// ---- compositor: draws visible layers into ctx at scale s, document origin (ox, oy), inside a W x H target ----
const scratchPool = [];
function scratch(i, W, H) {
  let c = scratchPool[i];
  if (!c) c = scratchPool[i] = document.createElement('canvas');
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } else cx(c).clearRect(0, 0, W, H);
  const k = cx(c);
  k.setTransform(1, 0, 0, 1, 0, 0); k.globalAlpha = 1; k.globalCompositeOperation = 'source-over';
  return c;
}
function drawScaled(c, img, doc, s, ox, oy, W, H) {
  const x0 = Math.max(0, Math.floor(-ox / s)), y0 = Math.max(0, Math.floor(-oy / s)), x1 = Math.min(doc.w, Math.ceil((W - ox) / s)), y1 = Math.min(doc.h, Math.ceil((H - oy) / s));
  if (x1 > x0 && y1 > y0) c.drawImage(img, x0, y0, x1 - x0, y1 - y0, ox + x0 * s, oy + y0 * s, (x1 - x0) * s, (y1 - y0) * s);
}
export function drawFloat(c, f, s, ox, oy) {
  c.save();
  c.translate(ox + (f.cx + f.tx) * s, oy + (f.cy + f.ty) * s); c.rotate(f.rot); c.scale(f.sx * s, f.sy * s);
  c.imageSmoothingEnabled = !(f.sx === 1 && f.sy === 1 && f.rot === 0 && s >= 1);
  c.drawImage(f.canvas, -f.bw / 2, -f.bh / 2);
  c.restore();
}
function renderLayer(ctx, doc, l, s, ox, oy, W, H) {
  ctx.imageSmoothingEnabled = s < 2; ctx.imageSmoothingQuality = 'high';
  const f = doc.float && doc.float.layer === l ? doc.float : null, b = doc.buffer && doc.buffer.layer === l && doc.buffer.target === 'layer' ? doc.buffer : null;
  const masked = l.mask && l.maskOn;
  if (!f && !b && !masked && !hasFx(l)) {
    ctx.globalAlpha = l.opacity; ctx.globalCompositeOperation = l.blend;
    drawScaled(ctx, l.canvas, doc, s, ox, oy, W, H);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    return;
  }
  const t = scratch(0, W, H), tc = cx(t);
  tc.imageSmoothingEnabled = ctx.imageSmoothingEnabled; tc.imageSmoothingQuality = 'high';
  drawScaled(tc, l.canvas, doc, s, ox, oy, W, H);
  if (f) drawFloat(tc, f, s, ox, oy);
  if (b) {
    tc.globalCompositeOperation = b.erase ? 'destination-out' : l.lockAlpha ? 'source-atop' : 'source-over'; tc.globalAlpha = b.opacity;
    drawScaled(tc, b.canvas, doc, s, ox, oy, W, H);
    tc.globalAlpha = 1;
  }
  if (masked) { tc.globalCompositeOperation = 'destination-in'; drawScaled(tc, l.mask.alpha, doc, s, ox, oy, W, H); }
  tc.globalCompositeOperation = 'source-over';
  const fx = l.fx;
  if (fx && fx.overlay.on) { tc.globalCompositeOperation = 'source-atop'; tc.globalAlpha = fx.overlay.opacity; tc.fillStyle = fx.overlay.color; tc.fillRect(0, 0, W, H); tc.globalAlpha = 1; tc.globalCompositeOperation = 'source-over'; }
  let src = t;
  if (fx && fx.stroke.on) {
    const g = scratch(2, W, H), gc = cx(g), sil = scratch(1, W, H), sc = cx(sil), rad = Math.max(0.5, fx.stroke.size * s);
    for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2; sc.drawImage(t, Math.cos(a) * rad, Math.sin(a) * rad); }
    sc.globalCompositeOperation = 'source-in'; sc.fillStyle = fx.stroke.color; sc.globalAlpha = fx.stroke.opacity; sc.fillRect(0, 0, W, H);
    gc.drawImage(sil, 0, 0); gc.drawImage(t, 0, 0);
    src = g;
  }
  ctx.save();
  ctx.globalAlpha = l.opacity; ctx.globalCompositeOperation = l.blend;
  if (fx && fx.shadow.on) { ctx.shadowColor = rgba(fx.shadow.color, fx.shadow.opacity); ctx.shadowBlur = fx.shadow.blur * s; ctx.shadowOffsetX = fx.shadow.dx * s; ctx.shadowOffsetY = fx.shadow.dy * s; }
  ctx.drawImage(src, 0, 0);
  ctx.restore();
}
export function renderDoc(ctx, doc, s, ox, oy, W, H) {
  for (const l of doc.layers) if (l.visible) renderLayer(ctx, doc, l, s, ox, oy, W, H);
}
// The whole document at 100% (export, flatten, sampling). White background is optional.
export function flatten(doc, { white = false } = {}) {
  const c = mk(doc.w, doc.h), k = cx(c);
  if (white) { k.fillStyle = '#fff'; k.fillRect(0, 0, doc.w, doc.h); }
  renderDoc(k, doc, 1, 0, 0, doc.w, doc.h);
  return c;
}

const resample = (src, nw, nh) => {
  let c = src;
  while (c.width / 2 >= nw && c.height / 2 >= nh) { const n = mk(Math.ceil(c.width / 2), Math.ceil(c.height / 2)), k = cx(n); k.imageSmoothingQuality = 'high'; k.drawImage(c, 0, 0, n.width, n.height); c = n; }
  const o = mk(nw, nh), k = cx(o); k.imageSmoothingEnabled = true; k.imageSmoothingQuality = 'high'; k.drawImage(c, 0, 0, nw, nh);
  return o;
};

export class Doc {
  constructor(name, w, h) {
    this.id = nextDocId++; this.name = name; this.w = w; this.h = h; this.layers = []; this.activeId = 0; this.target = 'layer';
    this.sel = null; this.lastSel = null; this.float = null; this.buffer = null; this.direct = null; this.bufCanvas = null;
    this.view = { z: 1, x: 0, y: 0, fit: true }; this.listeners = new Set();
    this.hist = [{ type: 'start', label: 'Open', cost: 0 }]; this.pos = 0; this.savedPos = 0; this._sb = null;
  }
  get dirty() { return this.pos !== this.savedPos; }
  get layer() { return this.layers.find((l) => l.id === this.activeId) || null; }
  byId(id) { return this.layers.find((l) => l.id === id) || null; }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  touch(kind = 'pix') { for (const f of this.listeners) f(kind); }
  targetCanvas(l = this.layer, t = this.target) { return l ? (t === 'mask' && l.mask ? l.mask.canvas : l.canvas) : null; }

  // ---- history ----
  snap() {
    return {
      w: this.w, h: this.h, activeId: this.activeId, sel: this.sel,
      layers: this.layers.map((l) => ({ id: l.id, name: l.name, canvas: l.canvas, visible: l.visible, opacity: l.opacity, blend: l.blend, lockAlpha: l.lockAlpha, lockAll: l.lockAll, mask: l.mask, maskOn: l.maskOn, fx: clone(l.fx), text: clone(l.text) })),
    };
  }
  restore(s) {
    this.w = s.w; this.h = s.h; this.sel = s.sel; this._sb = null;
    this.layers = s.layers.map((o) => Object.assign(Object.create(Layer.prototype), o, { fx: clone(o.fx), text: clone(o.text) }));
    this.activeId = this.byId(s.activeId) ? s.activeId : this.layers.length ? this.layers[this.layers.length - 1].id : 0;
    if (this.target === 'mask' && !(this.layer && this.layer.mask)) this.target = 'layer';
  }
  push(e) {
    this.hist.length = this.pos + 1;
    this.hist.push(e); this.pos = this.hist.length - 1;
    if (this.savedPos > this.pos) this.savedPos = -1;
    let total = 0; for (const x of this.hist) total += x.cost || 0;
    while (total > HIST_BUDGET && this.hist.length > 2) { total -= this.hist[1].cost || 0; this.hist.splice(1, 1); this.pos--; this.savedPos--; }
    this.touch('hist');
  }
  change(label, fn, cost = 2000) {
    const before = this.snap();
    fn();
    this.push({ type: 'struct', label, before, after: this.snap(), cost });
    this.touch('struct');
  }
  pushPix(label, layerId, target, rect, old, extra = {}) { this.push({ type: 'pix', label, layerId, target, rect, data: old, cost: rect.w * rect.h * 4, ...extra }); }
  setSel(mask, label = 'Select') {
    const old = this.sel;
    if (old === mask || (!old && !mask)) return;
    if (!mask && old) this.lastSel = old;
    this.sel = mask; this._sb = null;
    this.push({ type: 'sel', label, a: old, b: mask, cost: (old ? old.length : 0) + (mask ? mask.length : 0) });
    this.touch('sel');
  }
  selBounds() {
    if (!this.sel) return null;
    if (!this._sb || this._sb.sel !== this.sel) this._sb = { sel: this.sel, b: maskBounds(this.sel, this.w, this.h) };
    return this._sb.b;
  }
  apply(e, undo) {
    if (e.type === 'struct') this.restore(undo ? e.before : e.after);
    else if (e.type === 'sel') { this.sel = undo ? e.a : e.b; this._sb = null; }
    else if (e.type === 'pix') {
      const l = this.byId(e.layerId), cv = l && (e.target === 'mask' && l.mask ? l.mask.canvas : l.canvas);
      if (cv) {
        const k = cx(cv), cur = k.getImageData(e.rect.x, e.rect.y, e.rect.w, e.rect.h);
        k.putImageData(e.data, e.rect.x, e.rect.y); e.data = cur;
        if (e.target === 'mask' && l.mask) refreshMask(l.mask, e.rect);
      }
      if (e.sel) { this.sel = undo ? e.sel[0] : e.sel[1]; this._sb = null; }
      if (e.text && l) l.text = clone(undo ? e.text[0] : e.text[1]);
    }
  }
  undo() { this.endLive(); if (this.pos <= 0) return false; this.apply(this.hist[this.pos], true); this.pos--; this.touch('struct'); return true; }
  redo() { this.endLive(); if (this.pos >= this.hist.length - 1) return false; this.pos++; this.apply(this.hist[this.pos], false); this.touch('struct'); return true; }
  goto(i) { while (this.pos > i && this.undo()); while (this.pos < i && this.redo()); }
  endLive() { if (this.float) this.commitFloat('Transform'); if (this.buffer) this.commitBuffer('Paint'); if (this.direct) this.endDirect('Paint'); }

  // ---- paint buffer (strokes are drawn here, then composited onto the layer at the stroke's opacity) ----
  beginBuffer(layer, target, { erase = false, opacity = 1 } = {}) {
    if (!this.bufCanvas || this.bufCanvas.width !== this.w || this.bufCanvas.height !== this.h) this.bufCanvas = mk(this.w, this.h);
    this.buffer = { layer, target, canvas: this.bufCanvas, erase, opacity, dirty: null };
    return this.buffer;
  }
  dirtyBuf(r) { const b = this.buffer; if (b) b.dirty = unionRect(b.dirty, r); }
  commitBuffer(label) {
    const b = this.buffer;
    if (!b) return;
    this.buffer = null;
    const r = b.dirty && clipRect({ x: b.dirty.x - 1, y: b.dirty.y - 1, w: b.dirty.w + 2, h: b.dirty.h + 2 }, this.w, this.h);
    if (!r) { cx(b.canvas).clearRect(0, 0, this.w, this.h); this.touch(); return; }
    const l = b.layer, bc = cx(b.canvas);
    if (this.sel) {
      const id = bc.getImageData(r.x, r.y, r.w, r.h), d = id.data;
      for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) { const m = this.sel[(r.y + y) * this.w + r.x + x]; if (m !== 255) { const p = (y * r.w + x) * 4 + 3; d[p] = (d[p] * m) / 255; } }
      bc.putImageData(id, r.x, r.y);
    }
    const tgt = b.target === 'mask' && l.mask ? l.mask.canvas : l.canvas, tc = cx(tgt), old = tc.getImageData(r.x, r.y, r.w, r.h);
    tc.save();
    tc.globalAlpha = b.opacity;
    tc.globalCompositeOperation = b.erase ? 'destination-out' : l.lockAlpha && b.target === 'layer' ? 'source-atop' : 'source-over';
    tc.drawImage(b.canvas, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    tc.restore();
    bc.clearRect(r.x, r.y, r.w, r.h);
    if (b.target === 'mask' && l.mask) refreshMask(l.mask, r);
    this.pushPix(label, l.id, b.target, r, old);
    this.touch('struct');
  }
  cancelBuffer() { const b = this.buffer; if (!b) return; this.buffer = null; cx(b.canvas).clearRect(0, 0, this.w, this.h); this.touch(); }

  // ---- direct editing session (smudge, clone, blur ...): works on the canvas, history is cut from a snapshot ----
  beginDirect(layer, target) { this.direct = { layer, target, snap: cloneCanvas(target === 'mask' && layer.mask ? layer.mask.canvas : layer.canvas), dirty: null }; return this.direct; }
  dirtyDirect(r) { const d = this.direct; if (d) d.dirty = unionRect(d.dirty, r); }
  endDirect(label) {
    const d = this.direct;
    if (!d) return;
    this.direct = null;
    const r = d.dirty && clipRect(d.dirty, this.w, this.h);
    if (!r) return;
    const l = d.layer, tgt = d.target === 'mask' && l.mask ? l.mask.canvas : l.canvas, tc = cx(tgt), orig = cx(d.snap).getImageData(r.x, r.y, r.w, r.h);
    if (this.sel) { const cur = tc.getImageData(r.x, r.y, r.w, r.h); mixMasked(orig, cur, this.sel, this.w, r.x, r.y); tc.putImageData(cur, r.x, r.y); }
    if (d.target === 'mask' && l.mask) refreshMask(l.mask, r);
    this.pushPix(label, l.id, d.target, r, orig);
    this.touch('struct');
  }

  // ---- floating pixels: Move and Free Transform lift the layer (or selection) content, then commit it back ----
  liftFloat() {
    const l = this.layer;
    if (!l || l.lockAll || this.float || this.target === 'mask') return false;
    const lc = cx(l.canvas), snap = cloneCanvas(l.canvas);
    let b;
    if (this.sel) b = this.selBounds();
    else b = alphaBounds(lc.getImageData(0, 0, this.w, this.h));
    if (!b) return false;
    const id = lc.getImageData(b.x, b.y, b.w, b.h), fc = mk(b.w, b.h);
    let fmask = null;
    if (this.sel) {
      fmask = new Uint8Array(b.w * b.h);
      const rest = new ImageData(new Uint8ClampedArray(id.data), b.w, b.h), fd = id.data, rd = rest.data;
      for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
        const m = this.sel[(b.y + y) * this.w + b.x + x], p = (y * b.w + x) * 4 + 3;
        fmask[y * b.w + x] = m; fd[p] = (fd[p] * m) / 255; rd[p] = (rd[p] * (255 - m)) / 255;
      }
      cx(fc).putImageData(id, 0, 0); lc.putImageData(rest, b.x, b.y);
    } else { cx(fc).putImageData(id, 0, 0); lc.clearRect(b.x, b.y, b.w, b.h); }
    this.float = { layer: l, canvas: fc, bw: b.w, bh: b.h, bx: b.x, by: b.y, cx: b.x + b.w / 2, cy: b.y + b.h / 2, tx: 0, ty: 0, sx: 1, sy: 1, rot: 0, mask: fmask, snap, selBefore: this.sel, textBefore: clone(l.text) };
    this.touch();
    return true;
  }
  floatCorners(f = this.float) {
    const co = Math.cos(f.rot), si = Math.sin(f.rot), hw = (f.bw * f.sx) / 2, hh = (f.bh * f.sy) / 2;
    return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [f.cx + f.tx + x * co - y * si, f.cy + f.ty + x * si + y * co]);
  }
  commitFloat(label = 'Move') {
    const f = this.float;
    if (!f) return;
    this.float = null;
    const l = f.layer, lc = cx(l.canvas), pure = f.sx === 1 && f.sy === 1 && f.rot === 0;
    if (pure) { f.tx = Math.round(f.tx); f.ty = Math.round(f.ty); }
    const cs = this.floatCorners(f), xs = cs.map((p) => p[0]), ys = cs.map((p) => p[1]);
    const dst = { x: Math.min(...xs) - 1, y: Math.min(...ys) - 1, w: Math.max(...xs) - Math.min(...xs) + 2, h: Math.max(...ys) - Math.min(...ys) + 2 };
    const rect = clipRect(unionRect(dst, { x: f.bx, y: f.by, w: f.bw, h: f.bh }), this.w, this.h);
    if (!rect) return;
    lc.save();
    lc.imageSmoothingEnabled = !pure; lc.imageSmoothingQuality = 'high';
    if (l.lockAlpha) lc.globalCompositeOperation = 'source-atop';
    lc.translate(f.cx + f.tx, f.cy + f.ty); lc.rotate(f.rot); lc.scale(f.sx, f.sy);
    lc.drawImage(f.canvas, -f.bw / 2, -f.bh / 2);
    lc.restore();
    const extra = {};
    if (f.mask) {
      const mc = mk(f.bw, f.bh), id = cx(mc).createImageData(f.bw, f.bh);
      for (let i = 0; i < f.mask.length; i++) id.data[i * 4 + 3] = f.mask[i];
      cx(mc).putImageData(id, 0, 0);
      const full = mk(this.w, this.h), fk = cx(full);
      fk.imageSmoothingEnabled = !pure; fk.translate(f.cx + f.tx, f.cy + f.ty); fk.rotate(f.rot); fk.scale(f.sx, f.sy); fk.drawImage(mc, -f.bw / 2, -f.bh / 2);
      const out = fk.getImageData(0, 0, this.w, this.h).data, ns = new Uint8Array(this.w * this.h);
      for (let i = 0; i < ns.length; i++) ns[i] = out[i * 4 + 3];
      extra.sel = [f.selBefore, ns]; this.sel = ns; this._sb = null;
    }
    if (l.text) {
      if (pure) { l.text.x += f.tx; l.text.y += f.ty; } else l.text = null;
      extra.text = [f.textBefore, clone(l.text)];
    }
    const old = cx(f.snap).getImageData(rect.x, rect.y, rect.w, rect.h);
    this.pushPix(label, l.id, 'layer', rect, old, extra);
    this.touch('struct');
  }
  cancelFloat() {
    const f = this.float;
    if (!f) return;
    this.float = null;
    const lc = cx(f.layer.canvas);
    lc.clearRect(0, 0, this.w, this.h); lc.drawImage(f.snap, 0, 0);
    this.touch();
  }

  // ---- layers ----
  addLayer(name = 'Layer', canvas = null, label = 'New layer') {
    const l = new Layer(this.w, this.h, name);
    this.change(label, () => {
      if (canvas) cx(l.canvas).drawImage(canvas, 0, 0);
      const i = this.layers.indexOf(this.layer);
      this.layers.splice(i < 0 ? this.layers.length : i + 1, 0, l);
      this.activeId = l.id; this.target = 'layer';
    });
    return l;
  }
  duplicateLayer() {
    const s = this.layer;
    if (!s) return null;
    const l = new Layer(this.w, this.h, s.name + ' copy');
    this.change('Duplicate layer', () => {
      l.canvas = cloneCanvas(s.canvas); Object.assign(l, { visible: s.visible, opacity: s.opacity, blend: s.blend, lockAlpha: s.lockAlpha, maskOn: s.maskOn, fx: clone(s.fx), text: clone(s.text) });
      if (s.mask) { l.mask = { canvas: cloneCanvas(s.mask.canvas), alpha: mk(this.w, this.h) }; refreshMask(l.mask); }
      this.layers.splice(this.layers.indexOf(s) + 1, 0, l); this.activeId = l.id;
    });
    return l;
  }
  deleteLayer() {
    const s = this.layer;
    if (!s) return;
    this.change('Delete layer', () => {
      const i = this.layers.indexOf(s);
      this.layers.splice(i, 1);
      if (!this.layers.length) { const l = new Layer(this.w, this.h, 'Layer 1'); this.layers.push(l); }
      this.activeId = this.layers[Math.min(i, this.layers.length - 1)].id; this.target = 'layer';
    });
  }
  moveLayer(id, to) {
    const l = this.byId(id), from = this.layers.indexOf(l);
    to = clamp(to, 0, this.layers.length - 1);
    if (!l || from === to) return;
    this.change('Reorder layers', () => { this.layers.splice(from, 1); this.layers.splice(to, 0, l); });
  }
  set(l, props, label = 'Layer change') { this.change(label, () => Object.assign(l, props)); }
  // Merge a layer onto the one below, or merge all visible layers (flatten also fills with white and drops hidden layers).
  mergeDown() {
    const i = this.layers.indexOf(this.layer);
    if (i < 1) return false;
    const top = this.layers[i], low = this.layers[i - 1], show = (l) => Object.assign(Object.create(Layer.prototype), l, { visible: true });
    this.change('Merge down', () => {
      const out = mk(this.w, this.h);
      renderDoc(cx(out), { w: this.w, h: this.h, layers: [show(low), show(top)], float: null, buffer: null }, 1, 0, 0, this.w, this.h);
      const m = new Layer(this.w, this.h, low.name); m.canvas = out;
      this.layers.splice(i - 1, 2, m); this.activeId = m.id; this.target = 'layer';
    });
    return true;
  }
  mergeVisible(all = false) {
    const src = this.layers.filter((l) => l.visible);
    if (!src.length || (!all && src.length < 2)) return false;
    this.change(all ? 'Flatten image' : 'Merge visible', () => {
      const out = mk(this.w, this.h), k = cx(out);
      if (all) { k.fillStyle = '#fff'; k.fillRect(0, 0, this.w, this.h); }
      renderDoc(k, { w: this.w, h: this.h, layers: src, float: null, buffer: null }, 1, 0, 0, this.w, this.h);
      const m = new Layer(this.w, this.h, all ? 'Background' : 'Merged'); m.canvas = out;
      const keep = all ? [] : this.layers.filter((l) => !src.includes(l)), at = all ? 0 : this.layers.slice(0, this.layers.indexOf(src[0])).filter((l) => keep.includes(l)).length;
      keep.splice(at, 0, m); this.layers = keep; this.activeId = m.id; this.target = 'layer';
    });
    return true;
  }
  addMask(kind) {
    const l = this.layer;
    if (!l || l.mask) return false;
    this.change('Add layer mask', () => { l.mask = kind === 'sel' && this.sel ? maskFromSel(this.w, this.h, this.sel) : newMask(this.w, this.h, kind === 'hide' ? 0 : 255); l.maskOn = true; this.target = 'mask'; });
    return true;
  }
  removeMask(apply) {
    const l = this.layer;
    if (!l || !l.mask) return;
    this.change(apply ? 'Apply layer mask' : 'Delete layer mask', () => {
      if (apply) {
        const n = mk(this.w, this.h), nk = cx(n);
        nk.drawImage(l.canvas, 0, 0); nk.globalCompositeOperation = 'destination-in'; nk.drawImage(l.mask.alpha, 0, 0); l.canvas = n;
      }
      l.mask = null; this.target = 'layer';
    });
  }
  // Re-render a text layer into a fresh canvas (so older history states keep theirs).
  setText(l, t) {
    this.change(l.text ? 'Edit text' : 'Add text', () => {
      const c = mk(this.w, this.h); drawText(cx(c), t); l.canvas = c; l.text = clone(t); l.name = String(t.str).split('\n')[0].slice(0, 24) || 'Text';
    });
  }

  // ---- geometry ----
  rebuild(label, nw, nh, mapCanvas, mapText) {
    const cost = this.w * this.h * 4 * this.layers.length;
    this.change(label, () => {
      for (const l of this.layers) {
        l.canvas = mapCanvas(l.canvas, false);
        if (l.mask) { const m = mapCanvas(l.mask.canvas, true); l.mask = { canvas: m, alpha: mk(nw, nh) }; refreshMask(l.mask); }
        if (l.text) { if (mapText) mapText(l.text); else l.text = null; }
      }
      this.w = nw; this.h = nh; this.sel = null; this._sb = null; this.bufCanvas = null;
    }, cost);
  }
  resizeImage(nw, nh) { this.rebuild('Image size', nw, nh, (c) => resample(c, nw, nh)); }
  // Canvas size / crop: the old image lands at (dx, dy) on the new canvas. New areas of masks are white.
  resizeCanvas(nw, nh, dx, dy, label = 'Canvas size') {
    this.rebuild(label, nw, nh, (c, isMask) => { const n = mk(nw, nh), k = cx(n); if (isMask) { k.fillStyle = '#fff'; k.fillRect(0, 0, nw, nh); } k.drawImage(c, dx, dy); return n; }, (t) => { t.x += dx; t.y += dy; });
  }
  rotate(quarter) { // 1 = 90 clockwise, -1 = counter-clockwise, 2 = 180
    const swap = quarter % 2 !== 0, nw = swap ? this.h : this.w, nh = swap ? this.w : this.h;
    this.rebuild(quarter === 2 ? 'Rotate 180' : quarter === 1 ? 'Rotate 90 clockwise' : 'Rotate 90 counter-clockwise', nw, nh, (c) => {
      const n = mk(nw, nh), k = cx(n);
      k.translate(nw / 2, nh / 2); k.rotate((quarter * Math.PI) / 2); k.drawImage(c, -c.width / 2, -c.height / 2);
      return n;
    });
  }
  flip(horizontal) {
    this.rebuild(horizontal ? 'Flip horizontal' : 'Flip vertical', this.w, this.h, (c) => {
      const n = mk(c.width, c.height), k = cx(n);
      if (horizontal) { k.translate(c.width, 0); k.scale(-1, 1); } else { k.translate(0, c.height); k.scale(1, -1); }
      k.drawImage(c, 0, 0);
      return n;
    });
  }
}

export function newDoc(name, w, h, bg) {
  const d = new Doc(name, w, h), l = new Layer(w, h, 'Background');
  if (bg) { const k = cx(l.canvas); k.fillStyle = bg; k.fillRect(0, 0, w, h); }
  d.layers.push(l); d.activeId = l.id;
  return d;
}
export const fullSel = (d) => fullMask(d.w, d.h);

