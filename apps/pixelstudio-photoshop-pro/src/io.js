// File input/output: images, PSD, project files, export, clipboard images.
import { Doc, Layer, newDoc, mk, cx, flatten, refreshMask, newMask, MAX_SIDE, MAX_PIXELS } from './model.js';
import { readPsd, writePsd } from './core/psd.js';
import { packProject, unpackProject } from './core/container.js';

export function checkSize(w, h) {
  if (w > MAX_SIDE || h > MAX_SIDE) throw new Error(`Images larger than ${MAX_SIDE} px on a side are not supported.`);
  if (w * h > MAX_PIXELS) throw new Error(`That is ${(w * h / 1e6).toFixed(0)} megapixels; the limit is ${MAX_PIXELS / 1e6} megapixels to keep your browser stable.`);
}
export async function decodeImage(blob) {
  try { return await createImageBitmap(blob); } catch {
    const url = URL.createObjectURL(blob);
    try { return await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('This file is not an image the browser can read.')); i.src = url; }); } finally { URL.revokeObjectURL(url); }
  }
}
const sizeOf = (im) => [im.width || im.naturalWidth, im.height || im.naturalHeight];
const baseName = (n) => String(n || 'Untitled').replace(/\.[^.]+$/, '') || 'Untitled';
const toBlob = (c, type = 'image/png', q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('The browser could not encode the image.'))), type, q));

export async function openFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer()), head = String.fromCharCode(...buf.slice(0, 9));
  if (head === 'PXSTUDIO1') return openProject(buf, file.name);
  if (head.startsWith('8BPS')) return openPsd(buf, file.name);
  const im = await decodeImage(file), [w, h] = sizeOf(im);
  checkSize(w, h);
  const doc = newDoc(baseName(file.name), w, h), l = doc.layers[0];
  cx(l.canvas).drawImage(im, 0, 0);
  if (im.close) im.close();
  return { doc };
}

function openPsd(buf, name) {
  const p = readPsd(buf);
  checkSize(p.width, p.height);
  const doc = new Doc(baseName(name), p.width, p.height);
  if (p.layers.length) {
    for (const L of p.layers) {
      const l = new Layer(p.width, p.height, L.name || 'Layer');
      cx(l.canvas).putImageData(new ImageData(L.data, L.w, L.h), L.left, L.top);
      l.visible = L.visible; l.opacity = L.opacity; l.blend = L.blend;
      doc.layers.push(l);
    }
  } else {
    const l = new Layer(p.width, p.height, 'Background');
    cx(l.canvas).putImageData(new ImageData(p.merged, p.width, p.height), 0, 0);
    doc.layers.push(l);
  }
  doc.activeId = doc.layers[doc.layers.length - 1].id;
  return { doc, note: p.note };
}

async function openProject(buf, name) {
  const { meta, blobs } = unpackProject(buf);
  checkSize(meta.w, meta.h);
  const doc = new Doc(meta.name || baseName(name), meta.w, meta.h), draw = async (idx, canvas) => { const im = await decodeImage(new Blob([blobs[idx]], { type: 'image/png' })); cx(canvas).drawImage(im, 0, 0); if (im.close) im.close(); };
  for (const m of meta.layers) {
    const l = new Layer(meta.w, meta.h, m.name);
    Object.assign(l, { visible: m.visible, opacity: m.opacity, blend: m.blend, lockAlpha: !!m.lockAlpha, lockAll: !!m.lockAll, maskOn: m.maskOn !== false, fx: m.fx || null, text: m.text || null });
    await draw(m.img, l.canvas);
    if (m.mask >= 0) { l.mask = newMask(meta.w, meta.h, 255); await draw(m.mask, l.mask.canvas); refreshMask(l.mask); }
    doc.layers.push(l);
  }
  if (!doc.layers.length) throw new Error('This project has no layers.');
  doc.activeId = (doc.layers[meta.active] || doc.layers[doc.layers.length - 1]).id;
  return { doc };
}

export async function projectBytes(doc) {
  doc.endLive();
  const blobs = [], layers = [];
  for (const l of doc.layers) {
    const b = new Uint8Array(await (await toBlob(l.canvas)).arrayBuffer());
    blobs.push(b); const img = blobs.length - 1;
    let mask = -1;
    if (l.mask) { blobs.push(new Uint8Array(await (await toBlob(l.mask.canvas)).arrayBuffer())); mask = blobs.length - 1; }
    layers.push({ name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, lockAlpha: l.lockAlpha, lockAll: l.lockAll, maskOn: l.maskOn, fx: l.fx, text: l.text, img, mask });
  }
  return packProject({ app: 'PixelStudio Photoshop Pro', name: doc.name, w: doc.w, h: doc.h, active: doc.layers.findIndex((l) => l.id === doc.activeId), layers }, blobs);
}

export function psdBytes(doc) {
  doc.endLive();
  const layers = doc.layers.map((l) => {
    let c = l.canvas;
    if (l.mask && l.maskOn) { c = mk(doc.w, doc.h); const k = cx(c); k.drawImage(l.canvas, 0, 0); k.globalCompositeOperation = 'destination-in'; k.drawImage(l.mask.alpha, 0, 0); }
    return { name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, data: cx(c).getImageData(0, 0, doc.w, doc.h).data };
  });
  return writePsd({ width: doc.w, height: doc.h, layers, merged: cx(flatten(doc)).getImageData(0, 0, doc.w, doc.h).data });
}

export async function exportBlob(doc, type, quality) {
  doc.endLive();
  const b = await toBlob(flatten(doc, { white: type === 'image/jpeg' }), type, quality);
  if (b.type !== type) throw new Error(`This browser cannot save ${type.replace('image/', '').toUpperCase()} files.`);
  return b;
}

export function download(data, filename, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function pickFiles(accept, multiple = false) {
  return new Promise((res) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept; i.multiple = multiple;
    i.onchange = () => res([...i.files]);
    i.click();
  });
}
export const IMAGE_ACCEPT = 'image/*,.psd,.pxs';

export async function imageCanvas(file) {
  const im = await decodeImage(file), [w, h] = sizeOf(im);
  checkSize(w, h);
  const c = mk(w, h);
  cx(c).drawImage(im, 0, 0);
  if (im.close) im.close();
  return c;
}
