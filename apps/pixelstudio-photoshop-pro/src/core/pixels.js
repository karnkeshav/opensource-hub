// Pure pixel operations. "img" is anything shaped like ImageData: { data: Uint8ClampedArray (straight RGBA), width, height }.
// Nothing here touches the DOM, so all of it is unit-tested in Node.
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---- look-up tables ----
export function makeLut(fn) { const l = new Uint8ClampedArray(256); for (let i = 0; i < 256; i++) l[i] = fn(i); return l; }
export function applyLut(img, r, g = r, b = r) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = r[d[i]]; d[i + 1] = g[d[i + 1]]; d[i + 2] = b[d[i + 2]]; }
}
export const identityLut = () => makeLut((v) => v);

export function brightnessContrast(img, brightness, contrast) {
  const c = contrast * 2.55, f = (259 * (c + 255)) / (255 * (259 - c));
  applyLut(img, makeLut((v) => (v - 128) * f + 128 + brightness * 2.55));
}

// Levels: input black/white points, midtone gamma, output range.
export function levelsLut(inB, gamma, inW, outB, outW) {
  const span = Math.max(1, inW - inB), g = 1 / Math.max(0.01, gamma);
  return makeLut((v) => outB + Math.pow(clamp((v - inB) / span, 0, 1), g) * (outW - outB));
}

// Monotone cubic (Fritsch-Carlson) through control points [[x,y],...]; never overshoots like a plain spline would.
export function curveLut(points) {
  const p = [...points].sort((a, b) => a[0] - b[0]).filter((q, i, a) => !i || q[0] !== a[i - 1][0]);
  const n = p.length;
  if (n < 2) return n ? makeLut(() => p[0][1]) : identityLut();
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]), d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return makeLut((x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let k = 0; while (x > xs[k + 1]) k++;
    const h = xs[k + 1] - xs[k], t = (x - xs[k]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[k] + (t3 - 2 * t2 + t) * h * m[k] + (-2 * t3 + 3 * t2) * ys[k + 1] + (t3 - t2) * h * m[k + 1];
  });
}

// ---- colour adjustments ----
function hue2rgb(p, q, t) {
  if (t < 0) t += 1; else if (t > 1) t -= 1;
  return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
}
export function hueSat(img, hue, sat, light) {
  const d = img.data, hs = hue / 360, sf = sat / 100, lf = light / 100;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
    let h = 0, s = 0, l = (mx + mn) / 2;
    if (dd > 1e-6) {
      s = l > 0.5 ? dd / (2 - mx - mn) : dd / (mx + mn);
      h = mx === r ? (g - b) / dd + (g < b ? 6 : 0) : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
      h /= 6;
      s = sf >= 0 ? s + (1 - s) * sf : s * (1 + sf);
    }
    h = (((h + hs) % 1) + 1) % 1;
    l = lf >= 0 ? l + (1 - l) * lf : l * (1 + lf);
    if (s <= 0) { d[i] = d[i + 1] = d[i + 2] = l * 255 + 0.5; continue; }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    d[i] = hue2rgb(p, q, h + 1 / 3) * 255 + 0.5; d[i + 1] = hue2rgb(p, q, h) * 255 + 0.5; d[i + 2] = hue2rgb(p, q, h - 1 / 3) * 255 + 0.5;
  }
}
// Temperature: + warms (more red, less blue); tint: + pushes magenta (less green).
export function colorTemp(img, temp, tint) {
  const d = img.data, t = temp / 100, n = tint / 100;
  for (let i = 0; i < d.length; i += 4) { d[i] *= 1 + 0.25 * t; d[i + 2] *= 1 - 0.25 * t; d[i + 1] *= 1 - 0.2 * n; }
}
export function invert(img) { const d = img.data; for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; } }
export function grayscale(img) { const d = img.data; for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] + 0.5; }
export function threshold(img, t) { const d = img.data; for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] >= t ? 255 : 0; }
export function posterize(img, levels) {
  const n = Math.max(2, levels | 0);
  applyLut(img, makeLut((v) => Math.round(Math.floor((v / 256) * n) * (255 / (n - 1)))));
}
export function sepia(img) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    d[i] = 0.393 * r + 0.769 * g + 0.189 * b; d[i + 1] = 0.349 * r + 0.686 * g + 0.168 * b; d[i + 2] = 0.272 * r + 0.534 * g + 0.131 * b;
  }
}
export function histogram(img) {
  const d = img.data, l = new Uint32Array(256), r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { if (!d[i + 3]) continue; r[d[i]]++; g[d[i + 1]]++; b[d[i + 2]]++; l[(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0]++; }
  return { l, r, g, b };
}

// ---- alpha helpers ----
export function premultiply(d) { for (let i = 0; i < d.length; i += 4) { const a = d[i + 3]; if (a !== 255) { d[i] = (d[i] * a + 127) / 255; d[i + 1] = (d[i + 1] * a + 127) / 255; d[i + 2] = (d[i + 2] * a + 127) / 255; } } }
export function unpremultiply(d) {
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a === 255) continue;
    if (!a) { d[i] = d[i + 1] = d[i + 2] = 0; continue; }
    d[i] = Math.min(255, (d[i] * 255) / a + 0.5); d[i + 1] = Math.min(255, (d[i + 1] * 255) / a + 0.5); d[i + 2] = Math.min(255, (d[i + 2] * 255) / a + 0.5);
  }
}
const isOpaque = (d) => { for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return false; return true; };

// ---- blur (three box passes approximate a Gaussian; cost does not grow with radius) ----
function boxesForGauss(sigma, n) {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
  const wu = wl + 2, m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}
function boxPass(src, dst, w, h, nc, r, horiz) {
  const n = horiz ? w : h, lines = horiz ? h : w, step = horiz ? nc : w * nc, ls = horiz ? w * nc : nc, inv = 1 / (2 * r + 1);
  for (let ln = 0; ln < lines; ln++) {
    for (let c = 0; c < nc; c++) {
      const base = ln * ls + c;
      let val = r * src[base];
      for (let j = 0; j <= r; j++) val += src[base + Math.min(j, n - 1) * step];
      for (let i = 0; i < n; i++) {
        dst[base + i * step] = val * inv;
        val += src[base + Math.min(i + r + 1, n - 1) * step] - src[base + Math.max(i - r, 0) * step];
      }
    }
  }
}
// In place on an interleaved Uint8ClampedArray with `nc` channels (4 = RGBA, 1 = a mask).
export function blurChannels(buf, w, h, nc, sigma) {
  if (sigma < 0.35) return;
  const tmp = new Uint8ClampedArray(buf.length);
  for (const s of boxesForGauss(sigma, 3)) {
    const r = (s - 1) >> 1;
    if (r < 1) continue;
    boxPass(buf, tmp, w, h, nc, r, true);
    boxPass(tmp, buf, w, h, nc, r, false);
  }
}
export function gaussianBlur(img, sigma) {
  const d = img.data, op = isOpaque(d);
  if (!op) premultiply(d);
  blurChannels(d, img.width, img.height, 4, sigma);
  if (!op) unpremultiply(d);
}
export function motionBlur(img, angleDeg, dist) {
  const { width: w, height: h, data: d } = img, src = new Uint8ClampedArray(d), n = clamp(Math.round(dist), 1, 200);
  const dx = Math.cos((angleDeg * Math.PI) / 180), dy = -Math.sin((angleDeg * Math.PI) / 180);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < n; k++) {
        const t = n === 1 ? 0 : k / (n - 1) - 0.5;
        const sx = clamp(Math.round(x + dx * t * dist), 0, w - 1), sy = clamp(Math.round(y + dy * t * dist), 0, h - 1), p = (sy * w + sx) * 4, al = src[p + 3];
        r += src[p] * al; g += src[p + 1] * al; b += src[p + 2] * al; a += al;
      }
      const o = (y * w + x) * 4;
      if (a > 0) { d[o] = r / a; d[o + 1] = g / a; d[o + 2] = b / a; }
      d[o + 3] = a / n;
    }
  }
}
export function unsharp(img, amount, sigma, thresh) {
  const d = img.data, bl = { data: new Uint8ClampedArray(d), width: img.width, height: img.height }, k = amount / 100;
  gaussianBlur(bl, sigma);
  const b = bl.data;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    for (let c = 0; c < 3; c++) { const df = d[i + c] - b[i + c]; if (Math.abs(df) >= thresh) d[i + c] = d[i + c] + df * k; }
  }
}

// ---- convolution and stylize ----
export function convolve(img, k, div = 1, off = 0) {
  const { width: w, height: h, data: d } = img, s = new Uint8ClampedArray(d);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4; let r = 0, g = 0, b = 0;
      for (let j = -1; j <= 1; j++) {
        const yy = clamp(y + j, 0, h - 1);
        for (let i = -1; i <= 1; i++) { const p = (yy * w + clamp(x + i, 0, w - 1)) * 4, kv = k[(j + 1) * 3 + i + 1]; r += s[p] * kv; g += s[p + 1] * kv; b += s[p + 2] * kv; }
      }
      d[o] = r / div + off; d[o + 1] = g / div + off; d[o + 2] = b / div + off;
    }
  }
}
export const sharpen = (img) => convolve(img, [0, -1, 0, -1, 5, -1, 0, -1, 0]);
export function emboss(img) { convolve(img, [-2, -1, 0, -1, 1, 1, 0, 1, 2], 1, 128); }
export function findEdges(img) {
  const { width: w, height: h, data: d } = img, s = new Uint8ClampedArray(d), lum = (x, y) => { const p = (clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)) * 4; return 0.299 * s[p] + 0.587 * s[p + 1] + 0.114 * s[p + 2]; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const gx = lum(x + 1, y - 1) + 2 * lum(x + 1, y) + lum(x + 1, y + 1) - lum(x - 1, y - 1) - 2 * lum(x - 1, y) - lum(x - 1, y + 1);
    const gy = lum(x - 1, y + 1) + 2 * lum(x, y + 1) + lum(x + 1, y + 1) - lum(x - 1, y - 1) - 2 * lum(x, y - 1) - lum(x + 1, y - 1);
    const o = (y * w + x) * 4, v = 255 - Math.min(255, Math.hypot(gx, gy));
    d[o] = d[o + 1] = d[o + 2] = v;
  }
}
export function pixelate(img, size) {
  const { width: w, height: h, data: d } = img, n = Math.max(1, size | 0);
  for (let by = 0; by < h; by += n) for (let bx = 0; bx < w; bx += n) {
    const x1 = Math.min(w, bx + n), y1 = Math.min(h, by + n); let r = 0, g = 0, b = 0, a = 0, c = 0;
    for (let y = by; y < y1; y++) for (let x = bx; x < x1; x++) { const p = (y * w + x) * 4; r += d[p] * d[p + 3]; g += d[p + 1] * d[p + 3]; b += d[p + 2] * d[p + 3]; a += d[p + 3]; c++; }
    const al = a ? 1 / a : 0;
    for (let y = by; y < y1; y++) for (let x = bx; x < x1; x++) { const p = (y * w + x) * 4; d[p] = r * al; d[p + 1] = g * al; d[p + 2] = b * al; d[p + 3] = a / c; }
  }
}
export function median(img, radius) {
  const { width: w, height: h, data: d } = img, s = new Uint8ClampedArray(d), r = clamp(radius | 0, 1, 3), cnt = (2 * r + 1) ** 2, win = new Uint8Array(cnt);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) {
      let k = 0;
      for (let j = -r; j <= r; j++) { const yy = clamp(y + j, 0, h - 1); for (let i = -r; i <= r; i++) win[k++] = s[(yy * w + clamp(x + i, 0, w - 1)) * 4 + c]; }
      win.sort(); d[o + c] = win[cnt >> 1];
    }
  }
}
export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export function addNoise(img, amount, mono, seed = 1) {
  const d = img.data, rnd = rng(seed), k = amount * 2.55;
  const g = () => (rnd() + rnd() + rnd() - 1.5) * 2;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    if (mono) { const n = g() * k; d[i] += n; d[i + 1] += n; d[i + 2] += n; } else { d[i] += g() * k; d[i + 1] += g() * k; d[i + 2] += g() * k; }
  }
}
// Darken towards the corners. amount 0..100, midpoint 0..100 (how far out the effect starts).
export function vignette(img, amount, midpoint) {
  const { width: w, height: h, data: d } = img, cx = w / 2, cy = h / 2, maxR = Math.hypot(cx, cy), start = (midpoint / 100) * maxR, k = amount / 100;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = Math.hypot(x - cx, y - cy);
    if (r <= start) continue;
    const t = clamp((r - start) / Math.max(1, maxR - start), 0, 1), f = 1 - k * t * t, o = (y * w + x) * 4;
    d[o] *= f; d[o + 1] *= f; d[o + 2] *= f;
  }
}

// ---- flood fill (magic wand / paint bucket): returns a 0/255 mask the size of the image ----
export function floodFill(img, sx, sy, tol, contiguous = true) {
  const { width: w, height: h, data: d } = img, out = new Uint8Array(w * h);
  sx |= 0; sy |= 0;
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return out;
  const si = (sy * w + sx) * 4, r0 = d[si], g0 = d[si + 1], b0 = d[si + 2], a0 = d[si + 3];
  const match = (i) => {
    const p = i * 4;
    if (a0 === 0 || d[p + 3] === 0) return a0 === d[p + 3];
    return Math.abs(d[p] - r0) <= tol && Math.abs(d[p + 1] - g0) <= tol && Math.abs(d[p + 2] - b0) <= tol && Math.abs(d[p + 3] - a0) <= tol;
  };
  if (!contiguous) { for (let i = 0; i < w * h; i++) if (match(i)) out[i] = 255; return out; }
  const stack = [sx, sy];
  while (stack.length) {
    const y = stack.pop(), x = stack.pop(); let x1 = x;
    while (x1 >= 0 && !out[y * w + x1] && match(y * w + x1)) x1--;
    x1++;
    let up = false, dn = false;
    while (x1 < w && !out[y * w + x1] && match(y * w + x1)) {
      out[y * w + x1] = 255;
      if (y > 0) { const m = !out[(y - 1) * w + x1] && match((y - 1) * w + x1); if (!up && m) { stack.push(x1, y - 1); up = true; } else if (up && !m) up = false; }
      if (y < h - 1) { const m = !out[(y + 1) * w + x1] && match((y + 1) * w + x1); if (!dn && m) { stack.push(x1, y + 1); dn = true; } else if (dn && !m) dn = false; }
      x1++;
    }
  }
  return out;
}

// Result = original where the mask is 0, filtered where it is 255, a blend in between.
// `orig` and `filt` are region ImageData; the mask is document-sized and the region sits at (x0, y0).
export function mixMasked(orig, filt, mask, maskW, x0, y0) {
  if (!mask) return filt;
  const { width: w, height: h } = filt, o = orig.data, f = filt.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const m = mask[(y0 + y) * maskW + x0 + x];
      if (m === 255) continue;
      const p = (y * w + x) * 4;
      if (m === 0) { f[p] = o[p]; f[p + 1] = o[p + 1]; f[p + 2] = o[p + 2]; f[p + 3] = o[p + 3]; continue; }
      const k = m / 255, j = 1 - k;
      f[p] = o[p] * j + f[p] * k; f[p + 1] = o[p + 1] * j + f[p + 1] * k; f[p + 2] = o[p + 2] * j + f[p + 2] * k; f[p + 3] = o[p + 3] * j + f[p + 3] * k;
    }
  }
  return filt;
}

// Bounding box of pixels with alpha > 0, or null when fully transparent.
export function alphaBounds(img) {
  const { width: w, height: h, data: d } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4 + 3;
    for (let x = 0; x < w; x++) if (d[row + x * 4]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
