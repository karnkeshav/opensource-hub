// Project file (.pxs): "PXSTUDIO1" + u32 JSON length + JSON (layer settings, each layer's PNG referenced by index) + PNG blobs.
// Keeps layers, masks, blend modes and effects exactly; PSD export is lossy by comparison.
const MAGIC = 'PXSTUDIO1';

export function packProject(meta, blobs) {
  const json = new TextEncoder().encode(JSON.stringify({ ...meta, blobs: blobs.map((b) => b.length) }));
  const head = new TextEncoder().encode(MAGIC), total = head.length + 4 + json.length + blobs.reduce((a, b) => a + b.length, 0), out = new Uint8Array(total);
  out.set(head, 0);
  new DataView(out.buffer).setUint32(head.length, json.length);
  out.set(json, head.length + 4);
  let p = head.length + 4 + json.length;
  for (const b of blobs) { out.set(b, p); p += b.length; }
  return out;
}

export function unpackProject(u8) {
  const head = new TextEncoder().encode(MAGIC);
  for (let i = 0; i < head.length; i++) if (u8[i] !== head[i]) throw new Error('Not a PixelStudio project file.');
  const jl = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(head.length);
  if (head.length + 4 + jl > u8.length) throw new Error('This project file is truncated.');
  const meta = JSON.parse(new TextDecoder().decode(u8.subarray(head.length + 4, head.length + 4 + jl)));
  let p = head.length + 4 + jl;
  const blobs = [];
  for (const n of meta.blobs || []) {
    if (p + n > u8.length) throw new Error('This project file is truncated.');
    blobs.push(u8.subarray(p, p + n)); p += n;
  }
  return { meta, blobs };
}
