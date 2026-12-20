// Editing page content objects in place: move/resize/delete images and form XObjects, edit text runs.
import { parseContent, serContent } from '../pdf/content.js';
import { mmul, inv, Str, apply } from '../pdf/obj.js';
import { setContent, addText, addContent, rgbOps, f2 } from '../pdf/edit.js';
import { std14 } from '../pdf/fonts/glyphs.js';

export function transformObject(doc, pageIdx, o, T) {
  const page = doc.pages[pageIdx];
  const ops = parseContent(page.contents());
  const ctm = o.ctm || [1, 0, 0, 1, 0, 0];
  const M = mmul(mmul(ctm, T), inv(ctm));
  const op = ops[o.op];
  if (!op || !['Do', 'BI'].includes(op.op)) throw new Error('This object cannot be moved');
  ops.splice(o.op, 1, { op: 'q', args: [] }, { op: 'cm', args: M.map((v) => Math.round(v * 10000) / 10000) }, op, { op: 'Q', args: [] });
  setContent(doc, page.ref, serContent(ops));
}
export function deleteObject(doc, pageIdx, o) {
  const page = doc.pages[pageIdx];
  const ops = parseContent(page.contents());
  ops.splice(o.op, 1);
  setContent(doc, page.ref, serContent(ops));
}
// Group page-level characters into contiguous visual text runs (words/phrases on the same baseline & font)
export function textRuns(chars) {
  const runs = [];
  let cur = null, prev = null;
  chars.forEach((c, k) => {
    if (c.lvl !== 0) return;
    const dir = Math.atan2(c.q[1][1] - c.q[0][1], c.q[1][0] - c.q[0][0]);
    const h = Math.hypot(c.q[3][0] - c.q[0][0], c.q[3][1] - c.q[0][1]) || c.fs || 10;
    let same = false, addSpace = false;
    if (cur && prev && cur.font === c.font && Math.abs(cur.fs - c.fs) <= 0.5 && Math.abs(dir - prev.dir) <= 0.1) {
      const cos = Math.cos(prev.dir), sin = Math.sin(prev.dir);
      const dx = c.q[0][0] - prev.c.q[1][0], dy = c.q[0][1] - prev.c.q[1][1];
      const along = dx * cos + dy * sin, across = -dx * sin + dy * cos;
      const mh = Math.min(h, prev.h);
      if (Math.abs(across) <= 0.35 * mh && along >= -0.35 * mh && along <= 1.8 * mh) {
        same = true;
        if (along > 0.18 * mh && !/\s$/.test(cur.text) && !/^\s/.test(c.u)) addSpace = true;
      }
    }
    if (!same) {
      cur = { op: c.op, ops: [c.op], idx: [], text: '', b: c.b.slice(), fs: c.fs, font: c.font, c, last: c };
      runs.push(cur);
    } else if (cur.ops[cur.ops.length - 1] !== c.op) {
      cur.ops.push(c.op);
    }
    if (addSpace) cur.text += ' ';
    cur.idx.push(k); cur.text += c.u; cur.last = c;
    cur.b = [Math.min(cur.b[0], c.b[0]), Math.min(cur.b[1], c.b[1]), Math.max(cur.b[2], c.b[2]), Math.max(cur.b[3], c.b[3])];
    prev = { c, dir, h };
  });
  return runs;
}
function encoder(font) {
  const m = new Map();
  if (font.composite) {
    if (font.toUni) for (const [k, u] of font.toUni.map) { if (typeof u === 'string' && u.length && !m.has(u)) { const n = Math.floor(k / 0x1000000), code = k % 0x1000000; let s = ''; for (let i = n - 1; i >= 0; i--) s += String.fromCharCode((code >> (8 * i)) & 255); m.set(u, s); } }
  } else {
    for (let c = 0; c < 256; c++) {
      const g = font.glyphRec(c, 1, c);
      if (!g.uni || m.has(g.uni)) continue;
      if (font.prog) { const p = font.path(g); if (font.prog !== 't3' && (!p || !p.length) && g.uni !== ' ') continue; }
      m.set(g.uni, String.fromCharCode(c));
    }
  }
  return m;
}
function opPrefix(o) {
  if (o.op === "'") return [{ op: 'T*', args: [] }];
  if (o.op === '"') return [{ op: 'Tw', args: [o.args[0]] }, { op: 'Tc', args: [o.args[1]] }, { op: 'T*', args: [] }];
  return [];
}
// Replace the text of one run (spanning one or more text-showing operators). Uses the run's own font when every
// character is available on a single line; otherwise blanks all ops in the run and re-sets the new text cleanly.
export function replaceRun(doc, pageIdx, run, text) {
  const page = doc.pages[pageIdx];
  const ops = parseContent(page.contents());
  const runOps = run.ops && run.ops.length ? run.ops : [run.op];
  const o0 = ops[runOps[0]];
  if (!o0) throw new Error('Text not found');
  const isOcr = run.c.tr === 3;
  const enc = encoder(run.font);
  let s = '', ok = !isOcr && !text.includes('\n');
  if (ok) for (const ch of text) { const b = enc.get(ch); if (b === undefined) { ok = false; break; } s += b; }
  // Check if a following text-showing op in the same BT..ET relies on implicit tm without Td/Tm/T*
  let needRestoreTm = false;
  if (!ok && run.last?.endTm) {
    for (let k = runOps[runOps.length - 1] + 1; k < ops.length; k++) {
      const nop = ops[k].op;
      if (nop === 'ET' || nop === 'Tm' || nop === 'Td' || nop === 'TD' || nop === 'T*') break;
      if (nop === 'Tj' || nop === 'TJ' || nop === "'" || nop === '"') { needRestoreTm = true; break; }
    }
  }
  if (ok) {
    for (let k = runOps.length - 1; k >= 1; k--) {
      const oi = runOps[k], okOp = ops[oi];
      if (!okOp) continue;
      ops.splice(oi, 1, ...opPrefix(okOp), { op: 'Tj', args: [new Str('', true)] });
    }
    ops.splice(runOps[0], 1, ...opPrefix(o0), { op: 'Tj', args: [new Str(s, true)] });
    setContent(doc, page.ref, serContent(ops));
    return { fallback: false };
  }
  // Fallback (or delete): blank every operator in the run so zero old characters remain, then add clean text.
  if (needRestoreTm) {
    ops.splice(runOps[runOps.length - 1] + 1, 0, { op: 'Tm', args: run.last.endTm.map((v) => Math.round(v * 10000) / 10000) });
  }
  for (let k = runOps.length - 1; k >= 0; k--) {
    const oi = runOps[k], okOp = ops[oi];
    if (!okOp) continue;
    ops.splice(oi, 1, ...opPrefix(okOp), { op: 'Tj', args: [new Str('', true)] });
  }
  setContent(doc, page.ref, serContent(ops));
  const bg = Array.isArray(run.c.rgb) && run.c.rgb.length === 3 ? run.c.rgb : [1, 1, 1];
  if (isOcr) {
    const mx = run.b[0] - 1, my = run.b[1] - 1.5, mw = Math.max(4, run.b[2] - run.b[0] + 2), mh = Math.max(4, run.b[3] - run.b[1] + 3);
    addContent(doc, page.ref, `q\n${rgbOps(bg)}\n${f2(mx)} ${f2(my)} ${f2(mw)} ${f2(mh)} re f\nQ\n`, false);
  }
  if (!text.length) return { fallback: false };
  const c = run.c;
  const base = std14(run.font.base);
  const fontName = base.mono ? 'Courier' : base.serif ? (base.bold ? 'Times-Bold' : base.italic ? 'Times-Italic' : 'Times-Roman') : base.bold ? 'Helvetica-Bold' : 'Helvetica';
  const bx = c.base ? c.base[0] : c.q[0][0];
  const by = c.base ? c.base[1] : c.q[0][1] + (c.q[3][1] - c.q[0][1]) * 0.2;
  const lum = bg[0] * 0.299 + bg[1] * 0.587 + bg[2] * 0.114;
  const color = isOcr ? (lum < 0.45 ? [1, 1, 1] : [0, 0, 0]) : (Array.isArray(c.rgb) && c.rgb.length === 3 ? c.rgb : [0, 0, 0]);
  const rotate = c.rot && Math.abs(c.rot) > 0.5 ? c.rot : 0;
  addText(doc, pageIdx, text, { x: bx, y: by, size: run.fs, font: fontName, color, rotate });
  return { fallback: !isOcr };
}
