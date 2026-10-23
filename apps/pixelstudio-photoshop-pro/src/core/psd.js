// Minimal Photoshop (.psd) reader and writer: 8-bit RGB, layers with name / visibility / opacity / blend mode, RLE or raw.
// Not supported: layer masks, effects, text/vector data, adjustment layers, groups (flattened), CMYK/Lab/indexed.
// Pure (Uint8Array in/out) so it is unit-tested in Node.

// [canvas composite operation, PSD blend key]
export const BLEND_KEYS = {
  'source-over': 'norm', darken: 'dark', multiply: 'mul ', 'color-burn': 'idiv', lighten: 'lite', screen: 'scrn', 'color-dodge': 'div ', overlay: 'over',
  'soft-light': 'sLit', 'hard-light': 'hLit', difference: 'diff', exclusion: 'smud', hue: 'hue ', saturation: 'sat ', color: 'colr', luminosity: 'lum ',
};
const KEY_BLEND = Object.fromEntries(Object.entries(BLEND_KEYS).map(([k, v]) => [v, k]));

// ---- PackBits ----
export function packBits(row) {
  const out = [];
  let i = 0;
  const n = row.length;
  while (i < n) {
    let run = 1;
    while (i + run < n && run < 128 && row[i + run] === row[i]) run++;
    if (run >= 2) { out.push(257 - run, row[i]); i += run; continue; }
    let j = i + 1;
    while (j < n && j - i < 128 && !(j + 1 < n && row[j] === row[j + 1])) j++;
    out.push(j - i - 1);
    for (let k = i; k < j; k++) out.push(row[k]);
    i = j;
  }
  return out;
}
export function unPackBits(src, pos, len, rowLen) {
  const out = new Uint8Array(rowLen), end = pos + len;
  let o = 0;
  while (pos < end && o < rowLen) {
    const c = (src[pos++] << 24) >> 24;
    if (c >= 0) { for (let k = 0; k <= c && o < rowLen; k++) out[o++] = src[pos++]; }
    else if (c !== -128) { const v = src[pos++]; for (let k = 0; k < 1 - c && o < rowLen; k++) out[o++] = v; }
  }
  return out;
}

class Out {
  constructor() { this.parts = []; this.len = 0; }
  bytes(a) { const u = a instanceof Uint8Array ? a : Uint8Array.from(a); this.parts.push(u); this.len += u.length; }
  u8(v) { this.bytes([v & 255]); }
  u16(v) { this.bytes([(v >> 8) & 255, v & 255]); }
  i16(v) { this.u16(v & 0xffff); }
  u32(v) { this.bytes([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]); }
  i32(v) { this.u32(v >>> 0); }
  str(s) { this.bytes(Uint8Array.from(s, (c) => c.charCodeAt(0) & 255)); }
  pad(m) { while (this.len % m) this.u8(0); }
  done() { const o = new Uint8Array(this.len); let p = 0; for (const a of this.parts) { o.set(a, p); p += a.length; } return o; }
}

// One channel of a w*h region (plane = Uint8Array w*h) as RLE: row counts then row data.
function rleChannel(plane, w, h) {
  const counts = [], rows = [];
  for (let y = 0; y < h; y++) { const r = packBits(plane.subarray(y * w, (y + 1) * w)); counts.push(r.length); rows.push(r); }
  return { counts, rows, size: 2 + 2 * h + counts.reduce((a, b) => a + b, 0) };
}
const bounds = (d, w, h) => {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? { x: 0, y: 0, w: 0, h: 0 } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
};

// doc: { width, height, layers: [{ name, visible, opacity 0..1, blend (canvas op), data: Uint8ClampedArray RGBA doc-sized }], merged: RGBA doc-sized }
export function writePsd(doc) {
  const { width: W, height: H } = doc, o = new Out();
  o.str('8BPS'); o.u16(1); o.bytes(new Uint8Array(6)); o.u16(3); o.u32(H); o.u32(W); o.u16(8); o.u16(3);
  o.u32(0); // colour mode data
  o.u32(0); // image resources

  const info = new Out();
  info.i16(doc.layers.length);
  const chans = [];
  for (const L of doc.layers) {
    const b = bounds(L.data, W, H), planes = [0, 1, 2, 3].map(() => new Uint8Array(b.w * b.h));
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
      const s = ((b.y + y) * W + b.x + x) * 4, p = y * b.w + x;
      planes[0][p] = L.data[s]; planes[1][p] = L.data[s + 1]; planes[2][p] = L.data[s + 2]; planes[3][p] = L.data[s + 3];
    }
    const enc = planes.map((pl) => rleChannel(pl, b.w, b.h));
    chans.push({ b, enc });
    info.i32(b.y); info.i32(b.x); info.i32(b.y + b.h); info.i32(b.x + b.w);
    info.u16(4);
    [0, 1, 2, -1].forEach((id, i) => { info.i16(id); info.u32(i === 3 ? enc[3].size : enc[i].size); });
    info.str('8BIM'); info.str(BLEND_KEYS[L.blend] || 'norm');
    info.u8(Math.round(Math.max(0, Math.min(1, L.opacity)) * 255)); info.u8(0); info.u8((L.visible ? 0 : 2) | 8); info.u8(0);
    const name = String(L.name || 'Layer'), pas = name.replace(/[^\x20-\x7e]/g, '?').slice(0, 255);
    const extra = new Out();
    extra.u32(0); extra.u32(0);
    extra.u8(pas.length); extra.str(pas); extra.pad(4);
    const chars = [...name.slice(0, 200)], uni = new Out();
    uni.u32(chars.length); for (const ch of chars) { const c = ch.codePointAt(0); if (c > 0xffff) { const v = c - 0x10000; uni.u16(0xd800 + (v >> 10)); uni.u16(0xdc00 + (v & 1023)); } else uni.u16(c); }
    uni.pad(4);
    const uniBytes = uni.done();
    extra.str('8BIM'); extra.str('luni'); extra.u32(uniBytes.length); extra.bytes(uniBytes);
    const eb = extra.done();
    info.u32(eb.length); info.bytes(eb);
  }
  for (const { b, enc } of chans) {
    for (const idx of [0, 1, 2, 3]) {
      const e = enc[idx];
      info.u16(1);
      for (const c of e.counts) info.u16(c);
      for (const r of e.rows) info.bytes(r);
    }
  }
  info.pad(4);
  const infoBytes = info.done();
  o.u32(4 + infoBytes.length + 4); o.u32(infoBytes.length); o.bytes(infoBytes); o.u32(0);

  // merged image (RGB, RLE); transparent areas are flattened onto white
  const m = doc.merged, planes = [0, 1, 2].map(() => new Uint8Array(W * H));
  for (let i = 0; i < W * H; i++) {
    const a = m[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) planes[c][i] = m[i * 4 + c] * a + 255 * (1 - a) + 0.5;
  }
  const enc = planes.map((pl) => rleChannel(pl, W, H));
  o.u16(1);
  for (const e of enc) for (const c of e.counts) o.u16(c);
  for (const e of enc) for (const r of e.rows) o.bytes(r);
  return o.done();
}

class In {
  constructor(u8) { this.u = u8; this.p = 0; }
  need(n) { if (this.p + n > this.u.length) throw new Error('This PSD file is truncated or damaged.'); }
  u8() { this.need(1); return this.u[this.p++]; }
  u16() { this.need(2); const v = (this.u[this.p] << 8) | this.u[this.p + 1]; this.p += 2; return v; }
  i16() { return (this.u16() << 16) >> 16; }
  u32() { this.need(4); const v = ((this.u[this.p] << 24) | (this.u[this.p + 1] << 16) | (this.u[this.p + 2] << 8) | this.u[this.p + 3]) >>> 0; this.p += 4; return v; }
  i32() { return this.u32() | 0; }
  skip() { const n = this.u32(); this.need(n); this.p += n; }
  str(n) { this.need(n); let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(this.u[this.p + i]); this.p += n; return s; }
}

// Decodes one channel's data (compression word already read) into a depth-8 plane of w*h.
function readPlane(r, w, h, depth, comp, rowCounts, rowIdx) {
  const bpp = depth / 8, rowLen = w * bpp, plane = new Uint8Array(w * h);
  if (comp === 0) {
    r.need(rowLen * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) plane[y * w + x] = r.u[r.p + y * rowLen + x * bpp];
    r.p += rowLen * h;
  } else if (comp === 1) {
    for (let y = 0; y < h; y++) {
      const len = rowCounts[rowIdx + y]; r.need(len);
      const row = unPackBits(r.u, r.p, len, rowLen); r.p += len;
      for (let x = 0; x < w; x++) plane[y * w + x] = row[x * bpp];
    }
  } else throw new Error('This PSD uses ZIP compression, which this app cannot read. Re-save it from Photoshop with "Maximize Compatibility" or as PNG.');
  return plane;
}

export function readPsd(u8) {
  const r = new In(u8);
  if (r.str(4) !== '8BPS') throw new Error('Not a PSD file.');
  const ver = r.u16();
  if (ver !== 1) throw new Error('PSB (large document) files are not supported.');
  r.p += 6;
  const nch = r.u16(), H = r.u32(), W = r.u32(), depth = r.u16(), mode = r.u16();
  if (mode !== 3 && mode !== 1) throw new Error('Only RGB and grayscale PSD files are supported (this one is ' + ({ 0: 'bitmap', 2: 'indexed', 4: 'CMYK', 7: 'multichannel', 8: 'duotone', 9: 'Lab' }[mode] || 'another colour mode') + ').');
  if (depth !== 8 && depth !== 16) throw new Error('Only 8 and 16 bits per channel are supported.');
  if (W > 30000 || H > 30000 || !W || !H) throw new Error('Unsupported PSD size.');
  r.skip(); // colour mode data
  r.skip(); // image resources
  const lmLen = r.u32(), lmEnd = r.p + lmLen, layers = [];
  let note = '', layerErr = null;
  if (lmLen > 0) {
    try {
      const liLen = r.u32(), liEnd = r.p + liLen;
      if (liLen > 0) {
        let count = r.i16(); count = Math.abs(count);
        const recs = [];
        for (let i = 0; i < count; i++) {
          const top = r.i32(), left = r.i32(), bottom = r.i32(), right = r.i32(), nc = r.u16(), ch = [];
          for (let c = 0; c < nc; c++) ch.push({ id: r.i16(), len: r.u32() });
          if (r.str(4) !== '8BIM') throw new Error('Damaged layer record.');
          const key = r.str(4), opacity = r.u8(); r.u8(); const flags = r.u8(); r.u8();
          const exLen = r.u32(), exEnd = r.p + exLen;
          r.skip(); r.skip();
          const nl = r.u8(); let name = r.str(nl);
          r.p += (4 - ((nl + 1) % 4)) % 4;
          let divider = 0;
          while (r.p + 12 <= exEnd) {
            r.str(4); const k = r.str(4), l = r.u32(), next = r.p + l;
            if (k === 'luni' && l >= 4) { const n = r.u32(); let s = ''; for (let j = 0; j < n && r.p + 2 <= next; j++) s += String.fromCharCode(r.u16()); name = s; }
            else if (k === 'lsct' && l >= 4) divider = r.u32();
            r.p = next;
          }
          r.p = exEnd;
          recs.push({ top, left, w: Math.max(0, right - left), h: Math.max(0, bottom - top), ch, key, opacity, visible: !(flags & 2), name, divider });
        }
        for (const L of recs) {
          const planes = {};
          for (const c of L.ch) {
            const start = r.p, next = start + c.len;
            if (L.w > 0 && L.h > 0 && c.len >= 2) {
              const comp = r.u16(); let counts = null;
              if (comp === 1) { counts = []; for (let y = 0; y < L.h; y++) counts.push(r.u16()); }
              if (c.id >= -1) planes[c.id] = readPlane(r, L.w, L.h, depth, comp, counts, 0);
            }
            r.p = next;
          }
          if (L.w <= 0 || L.h <= 0 || L.divider) { if (!L.divider) note = 'Some layers without pixels (adjustment or empty layers) were skipped.'; continue; }
          const data = new Uint8ClampedArray(L.w * L.h * 4), n = L.w * L.h, R = planes[0] || planes[1], G = planes[1] || planes[0], B = planes[2] || planes[0], A = planes[-1];
          for (let i = 0; i < n; i++) { data[i * 4] = R ? R[i] : 0; data[i * 4 + 1] = G ? G[i] : 0; data[i * 4 + 2] = B ? B[i] : 0; data[i * 4 + 3] = A ? A[i] : 255; }
          layers.push({ name: L.name, visible: L.visible, opacity: L.opacity / 255, blend: KEY_BLEND[L.key] || 'source-over', left: L.left, top: L.top, w: L.w, h: L.h, data });
        }
        if (recs.some((x) => x.divider)) note = (note ? note + ' ' : '') + 'Layer groups were flattened into a single list.';
      }
    } catch (e) { layers.length = 0; layerErr = e; }
  }
  r.p = lmEnd;
  // merged image: fallback when there are no readable layers
  let merged = null;
  try {
    const comp = r.u16(), n = W * H, nc = Math.min(nch, mode === 1 ? 2 : 4); let counts = null;
    if (comp === 1) { counts = []; for (let i = 0; i < nch * H; i++) counts.push(r.u16()); }
    const pl = [];
    for (let c = 0; c < nc; c++) pl.push(readPlane(r, W, H, depth, comp, counts, c * H));
    merged = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const gray = mode === 1;
      merged[i * 4] = pl[0][i]; merged[i * 4 + 1] = gray ? pl[0][i] : pl[1][i]; merged[i * 4 + 2] = gray ? pl[0][i] : pl[2][i];
      merged[i * 4 + 3] = !gray && nc >= 4 ? pl[3][i] : 255;
    }
  } catch (e) { if (!layers.length) throw layerErr || e; }
  if (layerErr && layers.length === 0) note = 'The layers could not be read (' + layerErr.message + '); the flattened image was opened instead.';
  return { width: W, height: H, layers, merged, note };
}

