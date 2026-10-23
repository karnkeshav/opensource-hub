// Tools. Each tool: { down(p), move(p), up(p), hover(p), overlay(c, v), key(e), cancel(), cursor }.
// p = { x, y (document px), sx, sy (screen css px), pressure, shift, alt, ctrl, dbl }.
import { S, gray, hexRgb } from './ui/state.js';
import { cx, mk, flatten, refreshMask, clipRect, textMetrics } from './model.js';
import * as P from './core/pixels.js';
import * as SEL from './core/select.js';
import { toast } from './ui/util.js';

const hyp = Math.hypot, clamp = P.clamp;
const rgba = (rgb, a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;

// ---------- brush tips ----------
const tips = new Map();
function getTip(d, hard, rgb, aliased) {
  const key = `${d.toFixed(1)}|${hard}|${rgb}|${aliased ? 1 : 0}`;
  let t = tips.get(key);
  if (t) return t;
  if (tips.size > 80) tips.clear();
  if (aliased) {
    const n = Math.max(1, Math.round(d)), c = mk(n, n), k = cx(c), id = k.createImageData(n, n), r = n / 2;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (hyp(x + 0.5 - r, y + 0.5 - r) <= r + (n === 1 ? 1 : 0.01)) { const p = (y * n + x) * 4; id.data[p] = rgb[0]; id.data[p + 1] = rgb[1]; id.data[p + 2] = rgb[2]; id.data[p + 3] = 255; }
    k.putImageData(id, 0, 0);
    t = c;
  } else {
    const size = Math.ceil(d) + 2, c = mk(size, size), k = cx(c), m = size / 2, g = k.createRadialGradient(m, m, 0, m, m, Math.max(0.5, d / 2));
    g.addColorStop(0, rgba(rgb, 1)); g.addColorStop(clamp(hard, 0, 0.995), rgba(rgb, 1)); g.addColorStop(1, rgba(rgb, 0));
    k.fillStyle = g; k.fillRect(0, 0, size, size);
    t = c;
  }
  tips.set(key, t);
  return t;
}
const alphaProfiles = new Map();
function tipAlpha(d, hard) {
  const key = d + '|' + hard;
  let a = alphaProfiles.get(key);
  if (a) return a;
  if (alphaProfiles.size > 40) alphaProfiles.clear();
  a = new Float32Array(d * d);
  const r = d / 2;
  for (let y = 0; y < d; y++) for (let x = 0; x < d; x++) {
    const t = hyp(x + 0.5 - r, y + 0.5 - r) / r;
    a[y * d + x] = t <= hard ? 1 : t >= 1 ? 0 : 1 - (t - hard) / Math.max(0.001, 1 - hard);
  }
  alphaProfiles.set(key, a);
  return a;
}

function canPaint(allowMask = true) {
  const doc = S.doc, l = doc && doc.layer;
  if (!l) { toast('There is no layer to edit.'); return null; }
  if (!l.visible) { toast('This layer is hidden. Turn it on to edit it.'); return null; }
  if (l.lockAll && !(allowMask && doc.target === 'mask' && l.mask)) { toast('This layer is locked.'); return null; }
  if (l.text && doc.target !== 'mask') doc.change('Rasterize text', () => { l.text = null; });
  return l;
}

// ---------- brush / pencil / eraser ----------
function painter(kind) {
  let st = null;
  const label = { brush: 'Brush', pencil: 'Pencil', eraser: 'Eraser' }[kind];
  function dab(x, y, pr) {
    const o = st.o, doc = S.doc;
    let d = o.size * (st.pen && o.pSize ? Math.max(0.15, pr) : 1);
    d = Math.max(1, d);
    const tip = getTip(d, kind === 'pencil' ? 1 : (o.hardness ?? 100) / 100, st.rgb, kind === 'pencil');
    let a = st.flow * (st.pen && o.pFlow ? pr : 1);
    if (st.mask) a *= st.opacity;
    st.c.globalAlpha = a;
    let dx, dy;
    if (kind === 'pencil') { dx = Math.floor(x) - (tip.width >> 1); dy = Math.floor(y) - (tip.height >> 1); st.c.imageSmoothingEnabled = false; }
    else { dx = x - tip.width / 2; dy = y - tip.height / 2; }
    st.c.drawImage(tip, dx, dy);
    const r = { x: dx - 1, y: dy - 1, w: tip.width + 2, h: tip.height + 2 };
    if (st.mask) { doc.dirtyDirect(r); refreshMask(st.l.mask, r); } else doc.dirtyBuf(r);
  }
  function seg(x, y, pr) {
    const o = st.o, spacing = Math.max(1, (kind === 'pencil' ? 0.1 : 0.2) * o.size * (st.pen && o.pSize ? Math.max(0.3, pr) : 1));
    if (!st.last) { dab(x, y, pr); st.last = { x, y, pr }; st.carry = spacing; return; }
    const dx = x - st.last.x, dy = y - st.last.y, dist = hyp(dx, dy);
    let s = st.carry;
    while (s <= dist) { const t = dist ? s / dist : 0; dab(st.last.x + dx * t, st.last.y + dy * t, st.last.pr + (pr - st.last.pr) * t); s += spacing; }
    st.carry = s - dist;
    st.last = { x, y, pr };
  }
  return {
    cursor: 'none',
    down(p) {
      const doc = S.doc, l = canPaint();
      if (!l) return;
      const o = S.opt[kind], mask = doc.target === 'mask' && l.mask, color = kind === 'eraser' ? (mask ? gray(S.bg) : '#000000') : mask ? gray(S.fg) : S.fg;
      st = { l, mask: !!mask, o, rgb: hexRgb(color), last: null, carry: 0, sx: p.x, sy: p.y, flow: (o.flow ?? 100) / 100, opacity: (o.opacity ?? 100) / 100, pen: p.pen };
      if (mask) { doc.beginDirect(l, 'mask'); st.c = cx(l.mask.canvas); }
      else { doc.beginBuffer(l, 'layer', { erase: kind === 'eraser', opacity: st.opacity }); st.c = cx(doc.buffer.canvas); }
      if (p.shift && doc.lastPt && doc.lastPt.id === l.id) st.last = { x: doc.lastPt.x, y: doc.lastPt.y, pr: 1 };
      seg(p.x, p.y, p.pressure);
      S.render();
    },
    move(p) {
      if (!st) return;
      const k = ((st.o.smooth || 0) / 100) * 0.92;
      st.sx += (p.x - st.sx) * (1 - k); st.sy += (p.y - st.sy) * (1 - k);
      seg(st.sx, st.sy, p.pressure);
      S.render();
    },
    up() {
      if (!st) return;
      const doc = S.doc;
      doc.lastPt = st.last && { id: st.l.id, x: st.last.x, y: st.last.y };
      st.c.globalAlpha = 1;
      if (st.mask) doc.endDirect(label); else doc.commitBuffer(label);
      st = null; S.render(); S.panels('thumbs');
    },
    cancel() { if (st) { const doc = S.doc; if (st.mask) doc.endDirect(label); else doc.cancelBuffer(); st = null; } },
    overlay: brushRing(() => S.opt[kind].size),
  };
}
function brushRing(sizeFn) {
  return (c, v) => {
    const q = S.ptr;
    if (!q || !q.in) return;
    const r = Math.max(1.5, (sizeFn() * v.z) / 2);
    c.save(); c.lineWidth = 1;
    c.strokeStyle = 'rgba(0,0,0,.8)'; c.beginPath(); c.arc(q.sx, q.sy, r, 0, 7); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.9)'; c.beginPath(); c.arc(q.sx, q.sy, r - 1, 0, 7); c.stroke();
    c.restore();
  };
}

// ---------- retouch tools (work on pixels directly) ----------
function retouch(kind) {
  let st = null;
  const label = { clone: 'Clone stamp', blur: 'Blur', sharpen: 'Sharpen', smudge: 'Smudge', dodge: 'Dodge', burn: 'Burn' }[kind];
  const avg3 = (src, w, h, x, y) => { // alpha-weighted 3x3 average
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const xx = clamp(x + i, 0, w - 1), yy = clamp(y + j, 0, h - 1), p = (yy * w + xx) * 4, al = src[p + 3];
      r += src[p] * al; g += src[p + 1] * al; b += src[p + 2] * al; a += al; n++;
    }
    return a ? [r / a, g / a, b / a, a / n] : [0, 0, 0, 0];
  };
  function dab(x, y) {
    const o = st.o, doc = S.doc, d = Math.max(2, Math.round(o.size)), x0 = Math.round(x - d / 2), y0 = Math.round(y - d / 2);
    const rect = clipRect({ x: x0, y: y0, w: d, h: d }, doc.w, doc.h);
    if (!rect) return;
    doc.dirtyDirect(rect);
    if (kind === 'clone') {
      const sx = x + st.off.x, sy = y + st.off.y, t = mk(d, d), tk = cx(t), tip = getTip(d, (o.hardness ?? 50) / 100, [0, 0, 0], false);
      tk.drawImage(st.snap, Math.round(sx - d / 2), Math.round(sy - d / 2), d, d, 0, 0, d, d);
      tk.globalCompositeOperation = 'destination-in'; tk.drawImage(tip, (d - tip.width) / 2, (d - tip.height) / 2);
      st.c.globalAlpha = (o.opacity ?? 100) / 100; st.c.drawImage(t, x0, y0); st.c.globalAlpha = 1;
      return;
    }
    const id = st.c.getImageData(rect.x, rect.y, rect.w, rect.h), data = id.data, src = new Uint8ClampedArray(data), A = tipAlpha(d, 0.5), k = (o.strength ?? o.exposure ?? 50) / 100;
    const ox = rect.x - x0, oy = rect.y - y0;
    for (let j = 0; j < rect.h; j++) {
      for (let i = 0; i < rect.w; i++) {
        const a = A[(oy + j) * d + ox + i];
        if (a <= 0) continue;
        const p = (j * rect.w + i) * 4;
        if (kind === 'blur' || kind === 'sharpen') {
          const v = avg3(src, rect.w, rect.h, i, j), m = a * k * (kind === 'blur' ? 1 : -1.2);
          for (let c = 0; c < 3; c++) data[p + c] = src[p + c] + (v[c] - src[p + c]) * m;
          if (kind === 'blur') data[p + 3] = src[p + 3] + (v[3] - src[p + 3]) * m;
        } else if (kind === 'smudge') {
          const fp = ((oy + j) * d + ox + i) * 4, f = st.finger, m = a * k;
          for (let c = 0; c < 4; c++) { const cur = src[p + c]; data[p + c] = cur * (1 - m) + f[fp + c] * m; f[fp + c] = f[fp + c] * k + cur * (1 - k); }
        } else if (src[p + 3]) {
          const L = (0.299 * src[p] + 0.587 * src[p + 1] + 0.114 * src[p + 2]) / 255, w = o.range === 'shadows' ? (1 - L) ** 2 : o.range === 'high' ? L * L : 1 - Math.abs(2 * L - 1) * 0.9, e = k * 0.4 * a * w;
          for (let c = 0; c < 3; c++) data[p + c] = kind === 'dodge' ? src[p + c] + (255 - src[p + c]) * e : src[p + c] * (1 - e);
        }
      }
    }
    st.c.putImageData(id, rect.x, rect.y);
  }
  function seg(x, y) {
    const sp = Math.max(1, st.o.size * (kind === 'smudge' ? 0.12 : 0.2));
    if (!st.last) { dab(x, y); st.last = { x, y }; st.carry = sp; return; }
    const dx = x - st.last.x, dy = y - st.last.y, dist = hyp(dx, dy);
    let s = st.carry;
    while (s <= dist) { const t = dist ? s / dist : 0; dab(st.last.x + dx * t, st.last.y + dy * t); s += sp; }
    st.carry = s - dist; st.last = { x, y };
  }
  return {
    cursor: 'none',
    down(p) {
      const doc = S.doc;
      if (doc.target === 'mask') { toast('Select the layer thumbnail first; this tool does not work on masks.'); return; }
      if (kind === 'clone' && p.alt) { S.cloneSrc = { x: p.x, y: p.y, id: doc.activeId }; toast('Clone source set. Now paint where you want the copy.'); S.render(); return; }
      if (kind === 'clone' && (!S.cloneSrc || S.cloneSrc.id !== doc.activeId)) { toast('Alt+click to pick the area to copy from, then paint.'); return; }
      const l = canPaint(false);
      if (!l) return;
      const o = S.opt[kind], dr = doc.beginDirect(l, 'layer');
      st = { l, o, c: cx(l.canvas), last: null, carry: 0, snap: dr.snap };
      if (kind === 'clone') st.off = { x: S.cloneSrc.x - p.x, y: S.cloneSrc.y - p.y };
      if (kind === 'smudge') {
        const d = Math.max(2, Math.round(o.size)), id = st.c.getImageData(Math.round(p.x - d / 2), Math.round(p.y - d / 2), d, d); // out-of-image parts read as transparent
        st.finger = new Float32Array(id.data);
      }
      seg(p.x, p.y);
      S.render();
    },
    move(p) { if (st) { seg(p.x, p.y); S.render(); } },
    up() { if (!st) return; S.doc.endDirect(label); st = null; S.render(); S.panels('thumbs'); },
    cancel() { if (st) { S.doc.endDirect(label); st = null; } },
    overlay(c, v) {
      brushRing(() => S.opt[kind].size)(c, v);
      const s = S.cloneSrc;
      if (kind !== 'clone' || !s || s.id !== S.doc.activeId) return;
      let px = v.x + s.x * v.z, py = v.y + s.y * v.z;
      if (st && S.ptr && S.ptr.in) { px = S.ptr.sx + st.off.x * v.z; py = S.ptr.sy + st.off.y * v.z; }
      c.save(); c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(px - 8, py); c.lineTo(px + 8, py); c.moveTo(px, py - 8); c.lineTo(px, py + 8); c.stroke(); c.restore();    },
  };
}

// ---------- paint bucket ----------
const bucket = {
  cursor: 'crosshair',
  down(p) {
    const doc = S.doc, l = canPaint();
    if (!l) return;
    const o = S.opt.bucket, mask = doc.target === 'mask' && l.mask;
    const srcC = o.all && !mask ? flatten(doc) : doc.targetCanvas(l, mask ? 'mask' : 'layer');
    const img = cx(srcC).getImageData(0, 0, doc.w, doc.h), m = P.floodFill(img, Math.floor(p.x), Math.floor(p.y), o.tol, o.contig);
    const b = SEL.maskBounds(m, doc.w, doc.h);
    if (!b) return;
    const rgb = hexRgb(mask ? gray(S.fg) : S.fg), buf = doc.beginBuffer(l, mask ? 'mask' : 'layer', { opacity: o.opacity / 100 }), bk = cx(buf.canvas), id = bk.createImageData(b.w, b.h);
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) { const v = m[(b.y + y) * doc.w + b.x + x], q = (y * b.w + x) * 4; id.data[q] = rgb[0]; id.data[q + 1] = rgb[1]; id.data[q + 2] = rgb[2]; id.data[q + 3] = v; }
    bk.putImageData(id, b.x, b.y);
    doc.dirtyBuf(b);
    doc.commitBuffer('Paint bucket');
    S.render(); S.panels('thumbs');
  },
};

// ---------- gradient ----------
const gradient = {
  cursor: 'crosshair', st: null,
  down(p) {
    const doc = S.doc, l = canPaint();
    if (!l) return;
    const mask = doc.target === 'mask' && l.mask;
    doc.beginBuffer(l, mask ? 'mask' : 'layer', { opacity: S.opt.gradient.opacity / 100 });
    this.st = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, mask: !!mask };
  },
  paint() {
    const doc = S.doc, s = this.st, o = S.opt.gradient, b = doc.buffer;
    if (!s || !b) return;
    const k = cx(b.canvas), A = hexRgb(s.mask ? gray(S.fg) : S.fg), B = hexRgb(s.mask ? gray(S.bg) : S.bg);
    k.clearRect(0, 0, doc.w, doc.h);
    const dx = s.x1 - s.x0, dy = s.y1 - s.y0, len = hyp(dx, dy);
    if (len < 1) return;
    const g = o.type === 'radial' ? k.createRadialGradient(s.x0, s.y0, 0, s.x0, s.y0, len) : k.createLinearGradient(s.x0, s.y0, s.x1, s.y1);
    let c0 = rgba(A, 1), c1 = o.colors === 'fgt' ? rgba(A, 0) : rgba(B, 1);
    if (o.reverse) [c0, c1] = [c1, c0];
    g.addColorStop(0, c0); g.addColorStop(1, c1);
    k.fillStyle = g; k.fillRect(0, 0, doc.w, doc.h);
    doc.dirtyBuf({ x: 0, y: 0, w: doc.w, h: doc.h });
  },
  move(p) { if (!this.st) return; let { x, y } = p; if (p.shift) { const dx = x - this.st.x0, dy = y - this.st.y0, a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), L = hyp(dx, dy); x = this.st.x0 + Math.cos(a) * L; y = this.st.y0 + Math.sin(a) * L; } this.st.x1 = x; this.st.y1 = y; this.paint(); S.render(); },
  up() { if (!this.st) return; this.paint(); this.st = null; S.doc.commitBuffer('Gradient'); S.render(); S.panels('thumbs'); },
  cancel() { if (this.st) { S.doc.cancelBuffer(); this.st = null; } },
  overlay(c, v) { const s = this.st; if (!s) return; c.save(); c.strokeStyle = '#fff'; c.setLineDash([5, 4]); c.beginPath(); c.moveTo(v.x + s.x0 * v.z, v.y + s.y0 * v.z); c.lineTo(v.x + s.x1 * v.z, v.y + s.y1 * v.z); c.stroke(); c.restore(); },
};

// ---------- shapes ----------
const shape = {
  cursor: 'crosshair', st: null,
  down(p) {
    const doc = S.doc, l = canPaint(false);
    if (!l) return;
    doc.beginBuffer(l, 'layer', { opacity: S.opt.shape.opacity / 100 });
    this.st = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
  },
  paint(p) {
    const doc = S.doc, s = this.st, o = S.opt.shape, b = doc.buffer;
    if (!s || !b) return;
    const k = cx(b.canvas);
    k.clearRect(0, 0, doc.w, doc.h);
    let x0 = s.x0, y0 = s.y0, x1 = s.x1, y1 = s.y1;
    if (o.kind !== 'line') {
      if (p && p.shift) { const m = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); x1 = x0 + Math.sign(x1 - x0 || 1) * m; y1 = y0 + Math.sign(y1 - y0 || 1) * m; }
      if (p && p.alt) { x0 = 2 * s.x0 - x1; y0 = 2 * s.y0 - y1; }
    } else if (p && p.shift) { const dx = x1 - x0, dy = y1 - y0, a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), L = hyp(dx, dy); x1 = x0 + Math.cos(a) * L; y1 = y0 + Math.sin(a) * L; }
    const x = Math.min(x0, x1), y = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
    k.beginPath();
    if (o.kind === 'rect') k.rect(x, y, w, h);
    else if (o.kind === 'rounded') k.roundRect(x, y, w, h, Math.min(o.radius, w / 2, h / 2));
    else if (o.kind === 'ellipse') k.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (o.kind === 'line') { k.moveTo(x0, y0); k.lineTo(x1, y1); }
    else { // polygon / star inscribed in the box
      const n = Math.max(3, o.sides | 0), star = o.kind === 'star', pts = star ? n * 2 : n, cxx = x + w / 2, cyy = y + h / 2;
      for (let i = 0; i < pts; i++) { const a = -Math.PI / 2 + (i * 2 * Math.PI) / pts, r = star && i % 2 ? 0.45 : 1; k[i ? 'lineTo' : 'moveTo'](cxx + Math.cos(a) * (w / 2) * r, cyy + Math.sin(a) * (h / 2) * r); }
      k.closePath();
    }
    if (o.kind === 'line') { k.strokeStyle = o.strokeColor; k.lineWidth = Math.max(1, o.width); k.lineCap = 'round'; k.stroke(); }
    else {
      if (o.fill) { k.fillStyle = o.fillColor; k.fill(); }
      if (o.stroke) { k.strokeStyle = o.strokeColor; k.lineWidth = Math.max(1, o.width); k.lineJoin = 'round'; k.stroke(); }
    }
    doc.dirtyBuf({ x: x - o.width - 2, y: y - o.width - 2, w: w + o.width * 2 + 4, h: h + o.width * 2 + 4 });
    if (o.kind === 'line') doc.dirtyBuf({ x: Math.min(x0, x1) - o.width, y: Math.min(y0, y1) - o.width, w: w + o.width * 2, h: h + o.width * 2 });
  },
  move(p) { if (!this.st) return; this.st.x1 = p.x; this.st.y1 = p.y; this.paint(p); S.render(); },
  up(p) { if (!this.st) return; this.paint(p); this.st = null; S.doc.commitBuffer('Shape'); S.render(); S.panels('thumbs'); },
  cancel() { if (this.st) { S.doc.cancelBuffer(); this.st = null; } },
};

// ---------- selection tools ----------
const modeOf = (p, base) => (p.shift && p.alt ? 'inter' : p.shift ? 'add' : p.alt ? 'sub' : base);
function finishSel(m, mode, feather, label) {
  const doc = S.doc;
  if (m && feather > 0) m = SEL.featherMask(m, doc.w, doc.h, feather / 2);
  let out = SEL.combine(doc.sel, m, mode);
  if (out && !SEL.maskBounds(out, doc.w, doc.h)) out = null;
  doc.setSel(out, label);
}
const marquee = {
  cursor: 'crosshair', st: null,
  down(p) { this.st = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, mode: modeOf(p, S.opt.marquee.mode), p: { shift: p.shift, alt: p.alt } }; },
  box(s) {
    let { x0, y0, x1, y1 } = s;
    if (s.p.shift) { const m = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); x1 = x0 + Math.sign(x1 - x0 || 1) * m; y1 = y0 + Math.sign(y1 - y0 || 1) * m; }
    if (s.p.alt) { x0 = 2 * s.x0 - x1; y0 = 2 * s.y0 - y1; }
    return [x0, y0, x1, y1];
  },
  move(p) { const s = this.st; if (!s) return; s.x1 = p.x; s.y1 = p.y; s.p = { shift: p.shift, alt: p.alt }; S.render(); },
  up(p) {
    const s = this.st, doc = S.doc;
    if (!s) return;
    s.x1 = p.x; s.y1 = p.y; s.p = { shift: p.shift, alt: p.alt };
    const [x0, y0, x1, y1] = this.box(s);
    this.st = null;
    if (Math.abs(x1 - x0) < 2 && Math.abs(y1 - y0) < 2) { if (s.mode === 'replace') doc.setSel(null, 'Deselect'); S.render(); return; }
    const o = S.opt.marquee;
    finishSel(o.shape === 'ellipse' ? SEL.ellipseMask(doc.w, doc.h, x0, y0, x1, y1) : SEL.rectMask(doc.w, doc.h, x0, y0, x1, y1), s.mode, o.feather, 'Marquee');
    S.render();
  },  cancel() { this.st = null; },
  overlay(c, v) {
    const s = this.st;
    if (!s) return;
    const [x0, y0, x1, y1] = this.box(s), X = v.x + Math.min(x0, x1) * v.z, Y = v.y + Math.min(y0, y1) * v.z, W = Math.abs(x1 - x0) * v.z, H = Math.abs(y1 - y0) * v.z;
    c.save(); c.lineWidth = 1; c.setLineDash([5, 4]);
    c.strokeStyle = '#000'; c.beginPath(); if (S.opt.marquee.shape === 'ellipse') c.ellipse(X + W / 2, Y + H / 2, W / 2, H / 2, 0, 0, 7); else c.rect(X, Y, W, H); c.stroke();
    c.strokeStyle = '#fff'; c.lineDashOffset = 4.5; c.stroke(); c.restore();
  },
};
const lasso = {
  cursor: 'crosshair', st: null,
  down(p) {
    const o = S.opt.lasso;
    if (o.kind === 'poly') {
      if (!this.st) this.st = { pts: [], mode: modeOf(p, o.mode), cur: null };
      const f = this.st.pts[0];
      if (f && (p.dbl || (this.st.pts.length > 2 && hyp(p.sx - f.sx, p.sy - f.sy) < 8))) { this.close(); return; }
      this.st.pts.push([p.x, p.y]); this.st.pts[this.st.pts.length - 1].sx = p.sx; this.st.pts[this.st.pts.length - 1].sy = p.sy; this.st.cur = [p.x, p.y];
    } else this.st = { pts: [[p.x, p.y]], mode: modeOf(p, o.mode), free: true };
    S.render();
  },
  move(p) {
    const s = this.st;
    if (!s) return;
    if (s.free) { const l = s.pts[s.pts.length - 1]; if (hyp(p.x - l[0], p.y - l[1]) * S.doc.view.z >= 2) s.pts.push([p.x, p.y]); }
    else s.cur = [p.x, p.y];
    S.render();
  },
  up() { if (this.st && this.st.free) this.close(); },
  hover(p) { if (this.st && !this.st.free) { this.st.cur = [p.x, p.y]; S.render(); } },
  close() {
    const s = this.st, doc = S.doc, o = S.opt.lasso;
    this.st = null;
    if (!s || s.pts.length < 3) { if (s && s.pts.length < 3 && s.free) doc.setSel(null, 'Deselect'); S.render(); return; }
    finishSel(SEL.polygonMask(doc.w, doc.h, s.pts), s.mode, o.feather, 'Lasso');
    S.render();
  },
  key(e) { if (!this.st) return false; if (e.key === 'Enter') { this.close(); return true; } if (e.key === 'Escape') { this.st = null; S.render(); return true; } if (e.key === 'Backspace') { this.st.pts.pop(); if (!this.st.pts.length) this.st = null; S.render(); return true; } return false; },
  cancel() { this.st = null; },
  overlay(c, v) {
    const s = this.st;
    if (!s) return;
    const pts = s.cur ? [...s.pts, s.cur] : s.pts;
    c.save(); c.lineWidth = 1;
    const path = () => { c.beginPath(); pts.forEach((q, i) => c[i ? 'lineTo' : 'moveTo'](v.x + q[0] * v.z, v.y + q[1] * v.z)); c.stroke(); };
    c.strokeStyle = '#000'; path(); c.setLineDash([4, 4]); c.strokeStyle = '#fff'; path(); c.restore();
  },
};
const wand = {
  cursor: 'crosshair',
  down(p) {
    const doc = S.doc, o = S.opt.wand, l = doc.layer;
    if (!l) return;
    const c = o.all ? flatten(doc) : doc.targetCanvas(l, doc.target), img = cx(c).getImageData(0, 0, doc.w, doc.h);
    const x = Math.floor(p.x), y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= doc.w || y >= doc.h) return;
    finishSel(P.floodFill(img, x, y, o.tol, o.contig), modeOf(p, o.mode), 0, 'Magic wand');
    S.render();
  },
};

// ---------- crop ----------
const crop = {
  cursor: 'crosshair', st: null,
  handles(v) {
    const s = this.st, X0 = v.x + Math.min(s.x0, s.x1) * v.z, X1 = v.x + Math.max(s.x0, s.x1) * v.z, Y0 = v.y + Math.min(s.y0, s.y1) * v.z, Y1 = v.y + Math.max(s.y0, s.y1) * v.z, mx = (X0 + X1) / 2, my = (Y0 + Y1) / 2;
    return [['nw', X0, Y0], ['n', mx, Y0], ['ne', X1, Y0], ['e', X1, my], ['se', X1, Y1], ['s', mx, Y1], ['sw', X0, Y1], ['w', X0, my]];
  },
  hit(p) {
    const s = this.st, v = S.doc.view;
    if (!s) return null;
    for (const [n, x, y] of this.handles(v)) if (hyp(p.sx - x, p.sy - y) <= 9) return n;
    const x0 = Math.min(s.x0, s.x1), x1 = Math.max(s.x0, s.x1), y0 = Math.min(s.y0, s.y1), y1 = Math.max(s.y0, s.y1);
    return p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 ? 'move' : null;
  },
  down(p) {
    const h = this.hit(p);
    if (h) { const s = this.st; this.drag = { h, px: p.x, py: p.y, o: { x0: Math.min(s.x0, s.x1), x1: Math.max(s.x0, s.x1), y0: Math.min(s.y0, s.y1), y1: Math.max(s.y0, s.y1) } }; if (p.dbl && h === 'move') this.commit(); return; }
    this.st = { x0: p.x, y0: p.y, x1: p.x, y1: p.y }; this.drag = { h: 'new' };
  },
  move(p) {
    const d = this.drag, s = this.st;
    if (!d || !s) return;
    if (d.h === 'new') { s.x1 = p.x; s.y1 = p.y; }
    else if (d.h === 'move') { const dx = p.x - d.px, dy = p.y - d.py; s.x0 = d.o.x0 + dx; s.x1 = d.o.x1 + dx; s.y0 = d.o.y0 + dy; s.y1 = d.o.y1 + dy; }
    else {
      const n = d.h; let { x0, x1, y0, y1 } = d.o;
      if (n.includes('w')) x0 = p.x; if (n.includes('e')) x1 = p.x; if (n.includes('n')) y0 = p.y; if (n.includes('s')) y1 = p.y;
      Object.assign(s, { x0, x1, y0, y1 });
    }
    S.render();
  },
  up() { this.drag = null; S.render(); },
  hover(p) { const h = this.st && this.hit(p); S.cursor(h ? ({ nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', move: 'move' })[h] : 'crosshair'); },
  commit() {
    const s = this.st, doc = S.doc;
    if (!s) return;
    const x = Math.round(Math.min(s.x0, s.x1)), y = Math.round(Math.min(s.y0, s.y1)), w = Math.round(Math.abs(s.x1 - s.x0)), h = Math.round(Math.abs(s.y1 - s.y0));
    this.st = null;
    if (w < 1 || h < 1) { S.render(); return; }
    if (w * h > 64e6) { toast('That size is too large.'); S.render(); return; }
    doc.resizeCanvas(w, h, -x, -y, 'Crop');
    doc.view.fit = true; S.render();
  },
  key(e) { if (!this.st) return false; if (e.key === 'Enter') { this.commit(); return true; } if (e.key === 'Escape') { this.st = null; S.render(); return true; } return false; },
  cancel() { this.st = null; },
  overlay(c, v) {
    const s = this.st;
    if (!s) return;
    const X = v.x + Math.min(s.x0, s.x1) * v.z, Y = v.y + Math.min(s.y0, s.y1) * v.z, W = Math.abs(s.x1 - s.x0) * v.z, H = Math.abs(s.y1 - s.y0) * v.z;
    c.save();
    c.fillStyle = 'rgba(0,0,0,.55)';
    const dx = v.x, dy = v.y, dw = S.doc.w * v.z, dh = S.doc.h * v.z;
    c.fillRect(dx, dy, dw, Y - dy); c.fillRect(dx, Y + H, dw, dy + dh - Y - H); c.fillRect(dx, Y, X - dx, H); c.fillRect(X + W, Y, dx + dw - X - W, H);
    c.strokeStyle = '#fff'; c.lineWidth = 1; c.strokeRect(X + 0.5, Y + 0.5, W, H);
    c.globalAlpha = 0.5; c.beginPath(); for (let i = 1; i < 3; i++) { c.moveTo(X + (W * i) / 3, Y); c.lineTo(X + (W * i) / 3, Y + H); c.moveTo(X, Y + (H * i) / 3); c.lineTo(X + W, Y + (H * i) / 3); } c.stroke(); c.globalAlpha = 1;
    c.fillStyle = '#fff'; c.strokeStyle = '#000';
    for (const [, x, y] of this.handles(v)) { c.fillRect(x - 4, y - 4, 8, 8); c.strokeRect(x - 3.5, y - 3.5, 7, 7); }
    c.restore();
  },
};

// ---------- eyedropper ----------
const eyedropper = {
  cursor: 'crosshair', src: null,
  sample(p) {
    const doc = S.doc, o = S.opt.eyedropper, x = Math.floor(p.x), y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= doc.w || y >= doc.h) return;
    const n = o.size, r = (n - 1) >> 1, rect = clipRect({ x: x - r, y: y - r, w: n, h: n }, doc.w, doc.h);
    if (!rect) return;
    const d = cx(this.src).getImageData(rect.x, rect.y, rect.w, rect.h).data;
    let R = 0, G = 0, B = 0, A = 0;
    for (let i = 0; i < d.length; i += 4) { R += d[i] * d[i + 3]; G += d[i + 1] * d[i + 3]; B += d[i + 2] * d[i + 3]; A += d[i + 3]; }
    if (!A) return;
    const hex = '#' + [R / A, G / A, B / A].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    if (p.alt) S.bg = hex; else S.fg = hex;
    S.panels('color');
  },
  down(p) { const doc = S.doc; this.src = S.opt.eyedropper.all ? flatten(doc) : doc.targetCanvas(doc.layer, 'layer'); if (this.src) this.sample(p); },
  move(p) { if (this.src) this.sample(p); },
  up() { this.src = null; },
};

// ---------- move ----------
const move = {
  cursor: 'move', st: null,
  down(p) {
    const doc = S.doc;
    let auto = false;
    if (!doc.float) {
      if (doc.layer && doc.layer.lockAll) { toast('This layer is locked.'); return; }
      if (doc.target === 'mask') { toast('Select the layer thumbnail to move its pixels.'); return; }
      if (!doc.liftFloat()) { toast(doc.sel ? 'The selection is empty.' : 'This layer has no pixels to move.'); return; }
      auto = true;
    }
    this.st = { auto, x: p.x, y: p.y, tx: doc.float.tx, ty: doc.float.ty };
  },
  move(p) {
    const s = this.st, f = S.doc.float;
    if (!s || !f) return;
    let dx = p.x - s.x, dy = p.y - s.y;
    if (p.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    f.tx = s.tx + dx; f.ty = s.ty + dy;
    S.render();
  },
  up() { const s = this.st; this.st = null; if (s && s.auto) { S.doc.commitFloat('Move'); S.render(); S.panels('thumbs'); } },
  key(e) {
    const doc = S.doc, step = e.shiftKey ? 10 : 1, d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d || this.st) return false;
    if (doc.float) { doc.float.tx += d[0]; doc.float.ty += d[1]; S.render(); return true; }
    if (!doc.liftFloat()) return true;
    doc.float.tx = d[0]; doc.float.ty = d[1];
    doc.commitFloat('Move'); S.render(); S.panels('thumbs');
    return true;
  },
  cancel() { if (this.st && this.st.auto && S.doc) S.doc.cancelFloat(); this.st = null; },
};

// ---------- free transform (Ctrl+T): handled before the active tool while a float is `free` ----------
export const transform = {
  st: null,
  geo(f) { const co = Math.cos(f.rot), si = Math.sin(f.rot); return { co, si, cxx: f.cx + f.tx, cyy: f.cy + f.ty, hw: (f.bw * f.sx) / 2, hh: (f.bh * f.sy) / 2 }; },
  local(f, x, y) { const g = this.geo(f), dx = x - g.cxx, dy = y - g.cyy; return [dx * g.co + dy * g.si, -dx * g.si + dy * g.co]; },
  handles(f, v) {
    const g = this.geo(f), pt = (hx, hy) => [v.x + (g.cxx + hx * g.hw * g.co - hy * g.hh * g.si) * v.z, v.y + (g.cyy + hx * g.hw * g.si + hy * g.hh * g.co) * v.z];
    return [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([hx, hy]) => ({ hx, hy, p: pt(hx, hy) }));
  },
  down(p) {
    const doc = S.doc, f = doc.float, v = doc.view;
    for (const h of this.handles(f, v)) if (hyp(p.sx - h.p[0], p.sy - h.p[1]) <= 9) {
      const g = this.geo(f), opp = [g.cxx + -h.hx * g.hw * g.co - -h.hy * g.hh * g.si, g.cyy + -h.hx * g.hw * g.si + -h.hy * g.hh * g.co];
      this.st = { kind: 'scale', hx: h.hx, hy: h.hy, opp, sx: f.sx, sy: f.sy, tx: f.tx, ty: f.ty };
      return;
    }
    const [lx, ly] = this.local(f, p.x, p.y), g = this.geo(f);
    if (Math.abs(lx) <= g.hw && Math.abs(ly) <= g.hh) { this.st = { kind: 'move', x: p.x, y: p.y, tx: f.tx, ty: f.ty }; return; }
    this.st = { kind: 'rot', a0: Math.atan2(p.y - g.cyy, p.x - g.cxx), rot: f.rot };
  },
  move(p) {
    const s = this.st, f = S.doc.float;
    if (!s || !f) return;
    if (s.kind === 'move') { f.tx = s.tx + p.x - s.x; f.ty = s.ty + p.y - s.y; }
    else if (s.kind === 'rot') {
      const g = this.geo(f);
      let r = s.rot + Math.atan2(p.y - g.cyy, p.x - g.cxx) - s.a0;
      if (p.shift) r = Math.round(r / (Math.PI / 12)) * (Math.PI / 12);
      f.rot = r;
    } else {
      const co = Math.cos(f.rot), si = Math.sin(f.rot), dx = p.x - s.opp[0], dy = p.y - s.opp[1], lx = dx * co + dy * si, ly = -dx * si + dy * co;
      let W = s.hx ? Math.max(1, s.hx * lx) : f.bw * f.sx, H = s.hy ? Math.max(1, s.hy * ly) : f.bh * f.sy;
      if (s.hx && s.hy && p.shift) { const k = Math.max(W / (f.bw * s.sx), H / (f.bh * s.sy)); W = f.bw * s.sx * k; H = f.bh * s.sy * k; }
      f.sx = W / f.bw; f.sy = H / f.bh;
      const cxn = s.opp[0] + s.hx * (W / 2) * co - s.hy * (H / 2) * si, cyn = s.opp[1] + s.hx * (W / 2) * si + s.hy * (H / 2) * co;
      f.tx = cxn - f.cx; f.ty = cyn - f.cy;
    }
    S.render();
  },
  up() { this.st = null; },
  key(e) {
    const doc = S.doc;
    if (e.key === 'Enter') { doc.commitFloat('Free transform'); S.render(); S.panels('thumbs'); return true; }
    if (e.key === 'Escape') { doc.cancelFloat(); S.render(); return true; }
    return false;
  },
  cursor(p) {
    const f = S.doc.float;
    for (const h of this.handles(f, S.doc.view)) if (hyp(p.sx - h.p[0], p.sy - h.p[1]) <= 9) return h.hx && h.hy ? (h.hx * h.hy > 0 ? 'nwse-resize' : 'nesw-resize') : h.hx ? 'ew-resize' : 'ns-resize';
    const [lx, ly] = this.local(f, p.x, p.y), g = this.geo(f);
    return Math.abs(lx) <= g.hw && Math.abs(ly) <= g.hh ? 'move' : 'alias';
  },
  overlay(c, v) {
    const f = S.doc.float, hs = this.handles(f, v);
    c.save(); c.lineWidth = 1; c.strokeStyle = '#4da3ff';
    c.beginPath(); [0, 2, 4, 6].forEach((i, k) => c[k ? 'lineTo' : 'moveTo'](...hs[i].p)); c.closePath(); c.stroke();
    c.fillStyle = '#fff'; c.strokeStyle = '#1b6fd1';
    for (const h of hs) { c.fillRect(h.p[0] - 4, h.p[1] - 4, 8, 8); c.strokeRect(h.p[0] - 3.5, h.p[1] - 3.5, 7, 7); }
    c.restore();
  },
};
// ---------- text, hand, zoom ----------
const text = {
  cursor: 'text',
  down(p) {
    const doc = S.doc, l = doc.layer;
    if (l && l.text) { const b = textMetrics(l.text).box; if (p.x >= b.x - 4 && p.x <= b.x + b.w + 4 && p.y >= b.y - 4 && p.y <= b.y + b.h + 4) { S.editText(l); return; } }
    for (let i = doc.layers.length - 1; i >= 0; i--) {
      const t = doc.layers[i];
      if (t.visible && t.text) { const b = textMetrics(t.text).box; if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) { doc.activeId = t.id; doc.target = 'layer'; doc.touch('struct'); S.editText(t); return; } }
    }
    S.editText(null, { x: p.x, y: p.y });
  },
};
const hand = { cursor: 'grab' };
const zoom = {
  cursor: 'zoom-in',
  down(p) { S.zoomAt(p.sx, p.sy, p.alt ? 1 / 1.6 : 1.6); },
};

export const TOOLS = {
  move, marquee, lasso, wand, crop, eyedropper,
  brush: painter('brush'), pencil: painter('pencil'), eraser: painter('eraser'),
  clone: retouch('clone'), blur: retouch('blur'), sharpen: retouch('sharpen'), smudge: retouch('smudge'), dodge: retouch('dodge'), burn: retouch('burn'),
  bucket, gradient, text, shape, hand, zoom,
};

// [id, name, key, svg path(s) on a 24px grid]
export const TOOL_LIST = [
  ['move', 'Move', 'V', '<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>'],
  ['marquee', 'Marquee', 'M', '<rect x="4" y="5" width="16" height="14" stroke-dasharray="3 2.5"/>'],
  ['lasso', 'Lasso', 'L', '<path d="M12 4c5 0 8 2.2 8 5s-3.500 5-8 5c-1.500 0-2.800-.2-4-.6M8 13.400C5.500 12.600 4 11.300 4 9.500 4 6.500 7.500 4 12 4"/><path d="M8 13.500c-1 2-.5 4.500 2 5.500"/>'],
  ['wand', 'Magic wand', 'W', '<path d="M5 19L15 9M13 5l1.200 2.300L17 8.500l-2.500 1L13 12l-1-2.500L9.500 8.500l2.500-1zM18 14l.6 1.200 1.400.6-1.400.6L18 17.600l-.6-1.200-1.400-.6 1.400-.6z"/>'],
  ['crop', 'Crop', 'C', '<path d="M7 3v14h14M3 7h14v14"/>'],
  ['eyedropper', 'Eyedropper', 'I', '<path d="M4 20l1-4 9.500-9.500 3 3L8 19zM13.500 7.500l2-2a2.100 2.100 0 013 3l-2 2"/>'],
  ['brush', 'Brush', 'B', '<path d="M20 4c-5 2-9 6-10 10a3 3 0 11-5 2c2 0 2.500-1 3-2 2-4 6-8 12-10z"/>'],
  ['pencil', 'Pencil', 'N', '<path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3"/>'],
  ['eraser', 'Eraser', 'E', '<path d="M4 16l9-10 7 6-6 7H8zM9 20h11M8 11l7 6"/>'],
  ['clone', 'Clone stamp', 'S', '<path d="M9 14h6l1 6H8zM12 14V9M8 9h8a1 1 0 000-4H8a1 1 0 000 4z"/>'],
  ['blur', 'Blur', 'R', '<path d="M12 4c3 4 6 6.500 6 10a6 6 0 01-12 0c0-3.500 3-6 6-10z"/>'],
  ['sharpen', 'Sharpen', '', '<path d="M12 4l8 15H4z"/>'],
  ['smudge', 'Smudge', '', '<path d="M5 18c4 1 8-1 10-5l3-6M9 14c1 2 3 3 6 2"/>'],
  ['dodge', 'Dodge', 'O', '<circle cx="12" cy="12" r="4"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2 2M16.400 16.400l2 2M5.600 18.400l2-2M16.400 7.600l2-2"/>'],
  ['burn', 'Burn', '', '<path d="M12 3c1 4 5 5 5 10a5 5 0 01-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-6 1-9z"/>'],
  ['bucket', 'Paint bucket', 'G', '<path d="M5 11l7-7 7 7-7 7zM19 15c1.500 2 2 3 2 4a2 2 0 01-4 0c0-1 .5-2 2-4zM5 11h14"/>'],
  ['gradient', 'Gradient', '', '<rect x="4" y="5" width="16" height="14" rx="1.500"/><path d="M4 9h16M4 13h16" stroke-opacity=".5"/>'],
  ['text', 'Text', 'T', '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>'],
  ['shape', 'Shape', 'U', '<rect x="4" y="10" width="9" height="9"/><circle cx="15" cy="9" r="5"/>'],
  ['hand', 'Hand', 'H', '<path d="M8 12V6a1.500 1.500 0 013 0v5V4.500a1.500 1.500 0 013 0V11V6a1.500 1.500 0 013 0v8c0 4-2.500 6-6 6-3 0-4.500-1.500-6-4l-2-3.500a1.500 1.500 0 012.500-1.500z"/>'],
  ['zoom', 'Zoom', 'Z', '<circle cx="10.500" cy="10.500" r="6"/><path d="M15 15l5 5M8 10.500h5M10.500 8v5"/>'],
];

export const OPTS = {
  brush: [['size', 'Size', 'range', 1, 500], ['hardness', 'Hardness', 'range', 0, 100], ['opacity', 'Opacity', 'range', 1, 100], ['flow', 'Flow', 'range', 1, 100], ['smooth', 'Smoothing', 'range', 0, 95], ['pSize', 'Pen pressure sizes', 'check']],
  pencil: [['size', 'Size', 'range', 1, 100], ['opacity', 'Opacity', 'range', 1, 100]],
  eraser: [['size', 'Size', 'range', 1, 500], ['hardness', 'Hardness', 'range', 0, 100], ['opacity', 'Opacity', 'range', 1, 100], ['flow', 'Flow', 'range', 1, 100]],
  clone: [['size', 'Size', 'range', 1, 500], ['hardness', 'Hardness', 'range', 0, 100], ['opacity', 'Opacity', 'range', 1, 100], ['note', 'Alt+click sets the source']],
  blur: [['size', 'Size', 'range', 2, 300], ['strength', 'Strength', 'range', 1, 100]],
  sharpen: [['size', 'Size', 'range', 2, 300], ['strength', 'Strength', 'range', 1, 100]],
  smudge: [['size', 'Size', 'range', 2, 300], ['strength', 'Strength', 'range', 1, 100]],
  dodge: [['size', 'Size', 'range', 2, 300], ['exposure', 'Exposure', 'range', 1, 100], ['range', 'Range', 'select', [['shadows', 'Shadows'], ['mid', 'Midtones'], ['high', 'Highlights']]]],
  burn: [['size', 'Size', 'range', 2, 300], ['exposure', 'Exposure', 'range', 1, 100], ['range', 'Range', 'select', [['shadows', 'Shadows'], ['mid', 'Midtones'], ['high', 'Highlights']]]],
  bucket: [['tol', 'Tolerance', 'range', 0, 255], ['contig', 'Contiguous', 'check'], ['all', 'All layers', 'check'], ['opacity', 'Opacity', 'range', 1, 100]],
  gradient: [['type', 'Type', 'select', [['linear', 'Linear'], ['radial', 'Radial']]], ['colors', 'Colors', 'select', [['fgbg', 'Foreground to background'], ['fgt', 'Foreground to transparent']]], ['reverse', 'Reverse', 'check'], ['opacity', 'Opacity', 'range', 1, 100]],
  marquee: [['shape', 'Shape', 'select', [['rect', 'Rectangle'], ['ellipse', 'Ellipse']]], ['mode', 'Mode', 'mode'], ['feather', 'Feather', 'range', 0, 100], ['note', 'Shift = add or square, Alt = subtract or from centre']],
  lasso: [['kind', 'Type', 'select', [['free', 'Freehand'], ['poly', 'Polygonal (click points)']]], ['mode', 'Mode', 'mode'], ['feather', 'Feather', 'range', 0, 100]],
  wand: [['tol', 'Tolerance', 'range', 0, 255], ['contig', 'Contiguous', 'check'], ['all', 'All layers', 'check'], ['mode', 'Mode', 'mode']],
  eyedropper: [['size', 'Sample', 'select', [[1, 'Point'], [3, '3 x 3'], [5, '5 x 5'], [11, '11 x 11']]], ['all', 'All layers', 'check'], ['note', 'Alt+click sets background']],
  shape: [['kind', 'Shape', 'select', [['rect', 'Rectangle'], ['rounded', 'Rounded rectangle'], ['ellipse', 'Ellipse'], ['line', 'Line'], ['polygon', 'Polygon'], ['star', 'Star']]], ['fill', 'Fill', 'check'], ['fillColor', '', 'color'], ['stroke', 'Stroke', 'check'], ['strokeColor', '', 'color'], ['width', 'Width', 'range', 1, 100], ['radius', 'Corner', 'range', 0, 200], ['sides', 'Sides', 'range', 3, 20], ['opacity', 'Opacity', 'range', 1, 100]],
  crop: [['note', 'Drag a box, then Enter or double-click inside it. Esc cancels.']],
  move: [['note', 'Drag to move the layer or selection. Arrow keys nudge. Ctrl+T free-transforms.']],
  text: [['note', 'Click the canvas to add text; click existing text to edit it.']],
  hand: [['note', 'Drag to pan. Hold Space with any tool to pan temporarily.']],
  zoom: [['note', 'Click to zoom in, Alt+click to zoom out.']],
};

