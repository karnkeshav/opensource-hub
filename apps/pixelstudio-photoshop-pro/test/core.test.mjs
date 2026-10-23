import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../src/core/pixels.js';
import * as S from '../src/core/select.js';
import { writePsd, readPsd, packBits, unPackBits } from '../src/core/psd.js';
import { packProject, unpackProject } from '../src/core/container.js';

const img = (w, h, f = () => [0, 0, 0, 255]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { data, width: w, height: h };
};
const px = (im, x, y) => Array.from(im.data.slice((y * im.width + x) * 4, (y * im.width + x) * 4 + 4));

test('brightness/contrast: zero is identity, +100 brightness saturates, contrast pivots on 128', () => {
  const a = img(2, 1, (x) => (x ? [40, 128, 220, 255] : [0, 255, 77, 255])), b = img(2, 1, (x) => (x ? [40, 128, 220, 255] : [0, 255, 77, 255]));
  P.brightnessContrast(a, 0, 0); assert.deepEqual(Array.from(a.data), Array.from(b.data));
  P.brightnessContrast(b, 100, 0); assert.deepEqual(px(b, 0, 0), [255, 255, 255, 255]);
  const c = img(1, 1, () => [128, 128, 128, 255]); P.brightnessContrast(c, 0, 80); assert.equal(c.data[0], 128);
  const d = img(1, 1, () => [200, 50, 128, 255]); P.brightnessContrast(d, 0, 50); assert.ok(d.data[0] > 200 && d.data[1] < 50);
});

test('levels: black/white points stretch, gamma lifts midtones', () => {
  const l = P.levelsLut(50, 1, 200, 0, 255);
  assert.equal(l[50], 0); assert.equal(l[200], 255); assert.equal(l[10], 0); assert.equal(l[255], 255);
  assert.ok(P.levelsLut(0, 2, 255, 0, 255)[128] > 128);
  assert.ok(P.levelsLut(0, 0.5, 255, 0, 255)[128] < 128);
});

test('curves: identity through endpoints, monotone, passes through control points, no overshoot', () => {
  const id = P.curveLut([[0, 0], [255, 255]]);
  for (let i = 0; i < 256; i += 15) assert.ok(Math.abs(id[i] - i) <= 1);
  const c = P.curveLut([[0, 0], [64, 128], [192, 200], [255, 255]]);
  assert.equal(c[64], 128); assert.equal(c[192], 200);
  for (let i = 1; i < 256; i++) assert.ok(c[i] >= c[i - 1], 'monotone at ' + i);
  const flat = P.curveLut([[0, 100], [255, 100]]); assert.equal(flat[0], 100); assert.equal(flat[200], 100);
});

test('hue/saturation: grey stays grey, desaturate -100 gives grey, +180 hue turns red cyan', () => {
  const g = img(1, 1, () => [100, 100, 100, 255]); P.hueSat(g, 90, 80, 0); assert.deepEqual(px(g, 0, 0), [100, 100, 100, 255]);
  const r = img(1, 1, () => [255, 0, 0, 255]); P.hueSat(r, 0, -100, 0); assert.equal(r.data[0], r.data[1]); assert.equal(r.data[1], r.data[2]);
  const h = img(1, 1, () => [255, 0, 0, 255]); P.hueSat(h, 180, 0, 0); assert.deepEqual(px(h, 0, 0), [0, 255, 255, 255]);
  const t = img(1, 1, () => [10, 20, 30, 0]); P.hueSat(t, 60, 50, 50); assert.deepEqual(px(t, 0, 0), [10, 20, 30, 0], 'transparent pixels untouched');
  const l = img(1, 1, () => [100, 50, 50, 255]); P.hueSat(l, 0, 0, 100); assert.deepEqual(px(l, 0, 0), [255, 255, 255, 255]);
});

test('simple adjustments', () => {
  const a = img(1, 1, () => [10, 200, 30, 99]); P.invert(a); assert.deepEqual(px(a, 0, 0), [245, 55, 225, 99]);
  const t = img(2, 1, (x) => (x ? [250, 250, 250, 255] : [5, 5, 5, 255])); P.threshold(t, 128); assert.deepEqual(px(t, 0, 0), [0, 0, 0, 255]); assert.deepEqual(px(t, 1, 0), [255, 255, 255, 255]);
  const p = img(256, 1, (x) => [x, x, x, 255]); P.posterize(p, 4); assert.equal(new Set(Array.from(p.data).filter((_, i) => i % 4 === 0)).size, 4);
  const w = img(1, 1, () => [200, 200, 200, 255]); P.sepia(w); assert.ok(w.data[0] > w.data[2]);
  const h = P.histogram(img(4, 1, (x) => [x * 10, 0, 0, x === 3 ? 0 : 255])); assert.equal(h.r.reduce((a, b) => a + b), 3);
});

test('gaussian blur: preserves flat colour and total energy, spreads an impulse, handles alpha without dark fringes', () => {
  const flat = img(20, 20, () => [90, 120, 150, 255]); P.gaussianBlur(flat, 4); assert.deepEqual(px(flat, 10, 10), [90, 120, 150, 255]); assert.deepEqual(px(flat, 0, 0), [90, 120, 150, 255]);
  const dot = img(41, 41, (x, y) => (x === 20 && y === 20 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  P.gaussianBlur(dot, 3);
  assert.ok(px(dot, 20, 20)[0] < 255 && px(dot, 20, 20)[0] > px(dot, 24, 20)[0] && px(dot, 24, 20)[0] > 0);
  let sum = 0; for (let i = 0; i < dot.data.length; i += 4) sum += dot.data[i];
  assert.ok(Math.abs(sum - 255) < 30, 'energy ' + sum);
  const half = img(20, 4, (x) => (x < 10 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
  P.gaussianBlur(half, 3);
  const e = px(half, 10, 1); assert.ok(e[3] > 0 && e[3] < 255); assert.ok(e[0] > 240 && e[1] === 0, 'edge colour stays red, not dark: ' + e);
});

test('blur on a mask channel and box edge cases', () => {
  const m = new Uint8ClampedArray(10 * 10); for (let y = 0; y < 10; y++) for (let x = 0; x < 5; x++) m[y * 10 + x] = 255;
  P.blurChannels(m, 10, 10, 1, 2);
  assert.ok(m[5] > 0 && m[5] < 255 && m[0] > 200 && m[9] < 50);
  const tiny = img(1, 1, () => [5, 6, 7, 255]); P.gaussianBlur(tiny, 8); assert.deepEqual(px(tiny, 0, 0), [5, 6, 7, 255]);
});

test('motion blur, unsharp, convolve, pixelate, median, noise, vignette behave', () => {
  const stripe = img(20, 3, (x) => (x === 10 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  P.motionBlur(stripe, 0, 6); assert.ok(px(stripe, 8, 1)[0] > 0 && px(stripe, 10, 1)[0] < 255);
  const soft = img(20, 1, (x) => (x < 10 ? [60, 60, 60, 255] : [180, 180, 180, 255])); P.gaussianBlur(soft, 2);
  const before = px(soft, 9, 0)[0]; P.unsharp(soft, 200, 2, 0); assert.ok(px(soft, 9, 0)[0] < before, 'edge contrast increases');
  const flat = img(5, 5, () => [100, 100, 100, 255]); P.sharpen(flat); assert.deepEqual(px(flat, 2, 2), [100, 100, 100, 255], 'sharpen leaves flat areas alone'); P.emboss(flat); assert.deepEqual(px(flat, 2, 2), [228, 228, 228, 255], 'kernel sum is 1, so flat 100 lifts by the 128 offset');
  const pix = img(4, 4, (x) => (x < 2 ? [0, 0, 0, 255] : [200, 200, 200, 255])); P.pixelate(pix, 2); assert.deepEqual(px(pix, 1, 3), [0, 0, 0, 255]); assert.deepEqual(px(pix, 2, 0), [200, 200, 200, 255]);
  const sp = img(5, 5, (x, y) => (x === 2 && y === 2 ? [255, 255, 255, 255] : [10, 10, 10, 255])); P.median(sp, 1); assert.deepEqual(px(sp, 2, 2), [10, 10, 10, 255]);
  const n1 = img(8, 8, () => [128, 128, 128, 255]), n2 = img(8, 8, () => [128, 128, 128, 255]); P.addNoise(n1, 30, true, 7); P.addNoise(n2, 30, true, 7);
  assert.deepEqual(Array.from(n1.data), Array.from(n2.data), 'seeded noise is deterministic'); assert.ok(new Set(n1.data).size > 3);
  const v = img(21, 21, () => [200, 200, 200, 255]); P.vignette(v, 100, 20); assert.equal(px(v, 10, 10)[0], 200); assert.ok(px(v, 0, 0)[0] < 100);
  const ed = img(6, 6, (x) => (x < 3 ? [0, 0, 0, 255] : [255, 255, 255, 255])); P.findEdges(ed); assert.ok(px(ed, 3, 3)[0] < 50 && px(ed, 0, 3)[0] === 255);
});

test('flood fill: contiguous vs global, tolerance, bounds, transparent regions', () => {
  const a = img(6, 3, (x) => (x === 2 || x === 3 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  const c = P.floodFill(a, 0, 0, 0, true), g = P.floodFill(a, 0, 0, 0, false);
  assert.equal(c.filter(Boolean).length, 6, 'only the left block'); assert.equal(g.filter(Boolean).length, 12, 'both black blocks');
  const grad = img(4, 1, (x) => [x * 20, 0, 0, 255]);
  assert.equal(P.floodFill(grad, 0, 0, 25, true).filter(Boolean).length, 2); assert.equal(P.floodFill(grad, 0, 0, 100, true).filter(Boolean).length, 4);
  assert.equal(P.floodFill(a, -5, 0, 10).filter(Boolean).length, 0);
  const tr = img(3, 1, (x) => (x === 1 ? [9, 9, 9, 255] : [1, 2, 3, 0])); assert.equal(P.floodFill(tr, 0, 0, 0, false).filter(Boolean).length, 2, 'transparent pixels match each other regardless of rgb');
  const big = img(300, 300); assert.equal(P.floodFill(big, 5, 5, 0).filter(Boolean).length, 90000);
  const ring = img(5, 5, (x, y) => (x === 0 || y === 0 || x === 4 || y === 4 ? [0, 0, 0, 255] : [255, 255, 255, 255])); assert.equal(P.floodFill(ring, 2, 2, 0).filter(Boolean).length, 9);
});

test('mixMasked blends by selection coverage; alphaBounds finds content', () => {
  const o = img(2, 1, () => [0, 0, 0, 255]), f = img(2, 1, () => [200, 200, 200, 255]);
  P.mixMasked(o, f, Uint8Array.of(0, 128), 4, 1, 0);
  assert.ok(true);
  const o2 = img(2, 1, () => [0, 0, 0, 255]), f2 = img(2, 1, () => [200, 200, 200, 255]), m = Uint8Array.of(9, 0, 128, 255);
  P.mixMasked(o2, f2, m, 4, 1, 0);
  assert.equal(f2.data[0], 0); assert.ok(Math.abs(f2.data[4] - 100) <= 1);
  const b = P.alphaBounds(img(5, 4, (x, y) => (x >= 1 && x <= 2 && y === 2 ? [1, 1, 1, 255] : [0, 0, 0, 0]))); assert.deepEqual(b, { x: 1, y: 2, w: 2, h: 1 });
  assert.equal(P.alphaBounds(img(3, 3, () => [0, 0, 0, 0])), null);
});

test('selection shapes, combine modes, invert, grow/shrink, bounds, feather', () => {
  const w = 20, h = 20, r = S.rectMask(w, h, 5, 5, 10, 12), cnt = (m) => m.reduce((a, v) => a + (v > 127 ? 1 : 0), 0);
  assert.equal(cnt(r), 35); assert.deepEqual(S.maskBounds(r, w, h), { x: 5, y: 5, w: 5, h: 7 });
  assert.equal(cnt(S.rectMask(w, h, -50, -50, 500, 500)), 400, 'clamped to canvas');
  const e = S.ellipseMask(w, h, 2, 2, 18, 18), area = e.reduce((a, v) => a + v / 255, 0);
  assert.ok(Math.abs(area - Math.PI * 64) < 8, 'ellipse area ' + area); assert.equal(e[10 * w + 10], 255); assert.equal(e[0], 0);
  const poly = S.polygonMask(w, h, [[2, 2], [12, 2], [12, 12], [2, 12]]); assert.equal(cnt(poly), 100);
  const tri = S.polygonMask(w, h, [[0, 0], [20, 0], [0, 20]]); assert.ok(Math.abs(tri.reduce((a, v) => a + v / 255, 0) - 200) < 6);
  const a = S.rectMask(w, h, 0, 0, 10, 10), b = S.rectMask(w, h, 5, 5, 15, 15);
  assert.equal(cnt(S.combine(a, b, 'add')), 175); assert.equal(cnt(S.combine(a, b, 'sub')), 75); assert.equal(cnt(S.combine(a, b, 'inter')), 25);
  assert.equal(S.combine(null, b, 'add'), b); assert.equal(S.combine(null, b, 'sub'), null); assert.equal(S.combine(a, b, 'replace'), b);
  assert.equal(cnt(S.invertMask(a)), 300); assert.equal(S.invertMask(null), null);
  assert.equal(cnt(S.growMask(r, w, h, 2)), 9 * 11); assert.equal(cnt(S.shrinkMask(S.rectMask(w, h, 3, 3, 15, 15), w, h, 2)), 8 * 8);
  assert.equal(S.maskBounds(new Uint8Array(400), w, h), null);
  const f = S.featherMask(S.rectMask(w, h, 5, 5, 15, 15), w, h, 2); assert.ok(f[10 * w + 10] > 200 && f[10 * w + 4] > 0 && f[10 * w + 4] < 128 && f[0] === 0);
  const edge = S.edgeList(S.rectMask(w, h, 5, 5, 10, 10), w, h, { x: 5, y: 5, w: 5, h: 5 }); assert.equal(edge.length / 2, 16);
  const segs = S.edgeSegments(S.rectMask(w, h, 5, 5, 10, 10), w, h, { x: 5, y: 5, w: 5, h: 5 }); assert.equal(segs.length / 4, 4, 'a rectangle outline is four merged runs');
  const ring = S.edgeSegments(S.combine(S.rectMask(w, h, 2, 2, 12, 12), S.rectMask(w, h, 5, 5, 9, 9), 'sub'), w, h, { x: 2, y: 2, w: 10, h: 10 }); assert.equal(ring.length / 4, 8, 'outer and inner outline');
  const cr = S.colorRange(img(3, 1, (x) => [x * 100, 0, 0, 255]), 100, 0, 0, 60); assert.equal(cr[1], 255); assert.equal(cr[0], 0); assert.equal(cr[2], 0);
});

test('PackBits round-trips runs, literals and mixed rows', () => {
  const rows = [new Uint8Array(0), Uint8Array.of(7), new Uint8Array(300).fill(5), Uint8Array.from({ length: 200 }, (_, i) => i), Uint8Array.of(1, 1, 1, 2, 3, 3, 3, 3, 4, 5, 6, 6)];
  for (const row of rows) { const enc = Uint8Array.from(packBits(row)); assert.deepEqual(Array.from(unPackBits(enc, 0, enc.length, row.length)), Array.from(row)); }
});

const rnd = (w, h, seed = 3) => { const r = P.rng(seed), d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < d.length; i++) d[i] = (r() * 256) | 0; return d; };

test('PSD round trip keeps layers, order, names (incl. unicode), opacity, visibility, blend, pixels and offsets', () => {
  const W = 37, H = 23, mk = (fn) => { const d = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (fn(x, y)) d.set([x * 6, y * 10, 99, 200 - x], (y * W + x) * 4); return d; };
  const L1 = { name: 'Background', visible: true, opacity: 1, blend: 'source-over', data: mk(() => true) };
  const L2 = { name: 'Café ☕ 日本', visible: false, opacity: 0.5, blend: 'multiply', data: mk((x, y) => x > 8 && x < 20 && y > 3 && y < 15) };
  const L3 = { name: 'empty', visible: true, opacity: 0.25, blend: 'screen', data: new Uint8ClampedArray(W * H * 4) };
  const merged = rnd(W, H);
  const bytes = writePsd({ width: W, height: H, layers: [L1, L2, L3], merged });
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), '8BPS');
  const out = readPsd(bytes);
  assert.equal(out.width, W); assert.equal(out.height, H);
  assert.equal(out.layers.length, 2, 'the empty layer has no pixels, so it is dropped');
  const [a, b] = out.layers;
  assert.equal(a.name, 'Background'); assert.deepEqual([a.left, a.top, a.w, a.h], [0, 0, W, H]); assert.deepEqual(Array.from(a.data), Array.from(L1.data));
  assert.equal(b.name, 'Café ☕ 日本'); assert.equal(b.visible, false); assert.equal(b.blend, 'multiply'); assert.ok(Math.abs(b.opacity - 0.5) < 0.01);
  assert.deepEqual([b.left, b.top, b.w, b.h], [9, 4, 11, 11]);
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) assert.deepEqual(Array.from(b.data.slice((y * b.w + x) * 4, (y * b.w + x) * 4 + 4)), Array.from(L2.data.slice(((b.top + y) * W + b.left + x) * 4, ((b.top + y) * W + b.left + x) * 4 + 4)));
  assert.equal(out.merged.length, W * H * 4);
  for (let i = 0; i < W * H; i++) { const al = merged[i * 4 + 3] / 255; assert.ok(Math.abs(out.merged[i * 4] - (merged[i * 4] * al + 255 * (1 - al))) <= 1); assert.equal(out.merged[i * 4 + 3], 255); }
});

test('PSD: raw (uncompressed) layers and 16-bit grayscale merged images are read; damaged and unsupported files fail clearly', () => {
  const be32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255], be16 = (v) => [(v >> 8) & 255, v & 255];
  const hdr = (ch, h, w, depth, mode) => [...Buffer.from('8BPS'), 0, 1, 0, 0, 0, 0, 0, 0, ...be16(ch), ...be32(h), ...be32(w), ...be16(depth), ...be16(mode), ...be32(0), ...be32(0), ...be32(0)];
  // 2x1 gray 16-bit, raw merged
  const g16 = Uint8Array.from([...hdr(1, 1, 2, 16, 1), ...be16(0), 0x80, 0x00, 0xff, 0xff]);
  const r = readPsd(g16); assert.equal(r.layers.length, 0); assert.deepEqual(Array.from(r.merged.slice(0, 8)), [128, 128, 128, 255, 255, 255, 255, 255]);
  assert.throws(() => readPsd(Uint8Array.from([...hdr(4, 1, 1, 8, 4), 0, 0, 1, 2, 3, 4])), /CMYK/);
  assert.throws(() => readPsd(Uint8Array.from([1, 2, 3, 4, 5])), /Not a PSD/);
  const good = writePsd({ width: 4, height: 4, layers: [{ name: 'a', visible: true, opacity: 1, blend: 'source-over', data: rnd(4, 4) }], merged: rnd(4, 4) });
  assert.throws(() => readPsd(good.slice(0, 60)), /truncated|damaged|Damaged/i);
  assert.throws(() => readPsd(Uint8Array.from([...hdr(3, 1, 1, 8, 3), ...be16(2), 1, 2, 3])), /ZIP/);
});

test('project container round-trips metadata and blobs, rejects junk and truncation', () => {
  const blobs = [Uint8Array.of(1, 2, 3), new Uint8Array(0), Uint8Array.from({ length: 1000 }, (_, i) => i)];
  const packed = packProject({ w: 10, h: 20, layers: [{ name: 'Ünï' }] }, blobs), out = unpackProject(packed);
  assert.equal(out.meta.w, 10); assert.equal(out.meta.layers[0].name, 'Ünï'); assert.deepEqual(out.blobs.map((b) => Array.from(b)), blobs.map((b) => Array.from(b)));
  assert.throws(() => unpackProject(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11)), /Not a PixelStudio/);
  assert.throws(() => unpackProject(packed.slice(0, packed.length - 5)), /truncated/);
});
