// Selection masks: a Uint8Array (w*h, 0..255) or null for "no selection". Masks are never mutated in place,
// so history can keep references to old ones. Pure functions, unit-tested in Node.
import { blurChannels, clamp } from './pixels.js';

export const fullMask = (w, h) => new Uint8Array(w * h).fill(255);

export function rectMask(w, h, x0, y0, x1, y1) {
  const m = new Uint8Array(w * h);
  const ax = clamp(Math.round(Math.min(x0, x1)), 0, w), bx = clamp(Math.round(Math.max(x0, x1)), 0, w);
  const ay = clamp(Math.round(Math.min(y0, y1)), 0, h), by = clamp(Math.round(Math.max(y0, y1)), 0, h);
  for (let y = ay; y < by; y++) m.fill(255, y * w + ax, y * w + bx);
  return m;
}

// Anti-aliased ellipse inscribed in the box.
export function ellipseMask(w, h, x0, y0, x1, y1) {
  const m = new Uint8Array(w * h), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
  if (rx < 0.5 || ry < 0.5) return m;
  const ya = Math.max(0, Math.floor(cy - ry)), yb = Math.min(h - 1, Math.ceil(cy + ry)), xa = Math.max(0, Math.floor(cx - rx)), xb = Math.min(w - 1, Math.ceil(cx + rx)), rm = (rx + ry) / 2;
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    const d = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry);
    m[y * w + x] = clamp(Math.round((1 - d) * rm * 255 + 127.5), 0, 255);
  }
  return m;
}

// Even-odd polygon fill with 4 sub-scanlines per pixel row for soft edges.
export function polygonMask(w, h, pts) {
  const m = new Uint8Array(w * h), n = pts.length;
  if (n < 3) return m;
  let ymin = Infinity, ymax = -Infinity;
  for (const p of pts) { ymin = Math.min(ymin, p[1]); ymax = Math.max(ymax, p[1]); }
  const ya = Math.max(0, Math.floor(ymin)), yb = Math.min(h - 1, Math.floor(ymax)), acc = new Float32Array(w);
  for (let y = ya; y <= yb; y++) {
    acc.fill(0);
    for (let k = 0; k < 4; k++) {
      const sy = y + (k + 0.5) / 4, xs = [];
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        if ((a[1] <= sy && b[1] > sy) || (b[1] <= sy && a[1] > sy)) xs.push(a[0] + ((sy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const xa = clamp(xs[i], 0, w), xb = clamp(xs[i + 1], 0, w);
        for (let x = Math.floor(xa); x <= Math.min(w - 1, Math.floor(xb)); x++) acc[x] += Math.max(0, Math.min(x + 1, xb) - Math.max(x, xa)) / 4;
      }
    }
    for (let x = 0; x < w; x++) if (acc[x] > 0) m[y * w + x] = Math.min(255, Math.round(acc[x] * 255));
  }
  return m;
}

// mode: 'replace' | 'add' | 'sub' | 'inter'. A null `a` means "nothing selected yet".
export function combine(a, b, mode) {
  if (mode === 'replace' || !a) return mode === 'sub' || mode === 'inter' ? null : b;
  const o = new Uint8Array(a.length);
  if (mode === 'add') for (let i = 0; i < o.length; i++) o[i] = a[i] > b[i] ? a[i] : b[i];
  else if (mode === 'sub') for (let i = 0; i < o.length; i++) o[i] = (a[i] * (255 - b[i]) + 127) / 255;
  else for (let i = 0; i < o.length; i++) o[i] = (a[i] * b[i] + 127) / 255;
  return o;
}
export function invertMask(m) { if (!m) return null; const o = new Uint8Array(m.length); for (let i = 0; i < o.length; i++) o[i] = 255 - m[i]; return o; }
export function featherMask(m, w, h, sigma) { if (!m) return null; const o = new Uint8ClampedArray(m); blurChannels(o, w, h, 1, sigma); return new Uint8Array(o.buffer); }

// Sliding-window maximum along one line (monotonic deque, O(n)); positions outside the line count as 0.
function slidingMax(src, dst, n, r, base, step, q) {
  let head = 0, tail = 0;
  for (let i = 0; i < n + r; i++) {
    if (i < n) {
      const v = src[base + i * step];
      while (tail > head && src[base + q[tail - 1] * step] <= v) tail--;
      q[tail++] = i;
    }
    const o = i - r;
    if (o >= 0) {
      while (q[head] < o - r) head++;
      dst[base + o * step] = src[base + q[head] * step];
    }
  }
}
export function dilateMask(m, w, h, r) {
  if (!m || r < 1) return m;
  const t = new Uint8Array(m.length), o = new Uint8Array(m.length), q = new Int32Array(Math.max(w, h) + 1);
  for (let y = 0; y < h; y++) slidingMax(m, t, w, r, y * w, 1, q);
  for (let x = 0; x < w; x++) slidingMax(t, o, h, r, x, w, q);
  return o;
}
export const growMask = dilateMask;
export const shrinkMask = (m, w, h, r) => invertMask(dilateMask(invertMask(m), w, h, r));

// Pixels with coverage >= 50%, bounding box or null when empty.
export function maskBounds(m, w, h) {
  if (!m) return null;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) { const row = y * w; for (let x = 0; x < w; x++) if (m[row + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; } }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// Boundary pixels of the selection (for the marching-ants overlay), inside its bounds.
export function edgeList(m, w, h, b) {
  const pts = [];
  if (!m || !b) return pts;
  for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) {
    if (m[y * w + x] < 128) continue;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || m[y * w + x - 1] < 128 || m[y * w + x + 1] < 128 || m[(y - 1) * w + x] < 128 || m[(y + 1) * w + x] < 128) pts.push(x, y);
  }
  return pts;
}

// Selection outline as merged runs: flat [x1,y1,x2,y2,...] in pixel-corner coordinates (few segments even for big selections).
export function edgeSegments(m, w, h, b) {
  const segs = [];
  if (!m || !b) return segs;
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] >= 128;
  for (let y = b.y; y <= b.y + b.h; y++) {
    let run = -1;
    for (let x = b.x; x <= b.x + b.w; x++) {
      const e = x < b.x + b.w && on(x, y - 1) !== on(x, y);
      if (e) { if (run < 0) run = x; } else if (run >= 0) { segs.push(run, y, x, y); run = -1; }
    }
  }
  for (let x = b.x; x <= b.x + b.w; x++) {
    let run = -1;
    for (let y = b.y; y <= b.y + b.h; y++) {
      const e = y < b.y + b.h && on(x - 1, y) !== on(x, y);
      if (e) { if (run < 0) run = y; } else if (run >= 0) { segs.push(x, run, x, y); run = -1; }
    }
  }
  return segs;
}

// Select by colour anywhere in the image (non-contiguous), fuzziness 0..200.
export function colorRange(img, r, g, b, fuzz) {
  const { width: w, height: h, data: d } = img, out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4, dist = Math.max(Math.abs(d[p] - r), Math.abs(d[p + 1] - g), Math.abs(d[p + 2] - b));
    out[i] = d[p + 3] ? clamp(Math.round(((fuzz - dist) / Math.max(1, fuzz * 0.25)) * 255), 0, 255) : 0;
  }
  return out;
}
