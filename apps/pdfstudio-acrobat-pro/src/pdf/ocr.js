// Zero-dependency offline OCR engine using adaptive thresholding, connected-component glyph segmentation,
// and runtime-rendered multi-font canvas prototypes. DOM/Canvas-based (runs in browser); fits in ~9 KB raw.

const CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789' +
  '.,:;!?/-+()%$@&#*\'"_';
const FONTS = [
  '32px Arial, Helvetica, sans-serif',
  'bold 32px Arial, Helvetica, sans-serif',
  '32px "Times New Roman", Georgia, serif',
  '32px "Courier New", monospace',
];
const GW = 12, GH = 16, N = GW * GH;
let _bank = null;

function normVec(src, sw, sh, x0, y0, x1, y1) {
  const bw = Math.max(1, x1 - x0 + 1), bh = Math.max(1, y1 - y0 + 1);
  const v = new Float32Array(N);
  let sum = 0;
  for (let gy = 0; gy < GH; gy++) {
    const sy0 = y0 + (gy * bh) / GH, sy1 = y0 + ((gy + 1) * bh) / GH;
    const iy0 = Math.floor(sy0), iy1 = Math.min(y1, Math.floor(sy1));
    for (let gx = 0; gx < GW; gx++) {
      const sx0 = x0 + (gx * bw) / GW, sx1 = x0 + ((gx + 1) * bw) / GW;
      const ix0 = Math.floor(sx0), ix1 = Math.min(x1, Math.floor(sx1));
      let acc = 0, cnt = 0;
      for (let py = iy0; py <= iy1; py++) {
        const row = py * sw;
        for (let px = ix0; px <= ix1; px++) { acc += src[row + px]; cnt++; }
      }
      const val = cnt ? acc / cnt : 0;
      v[gy * GW + gx] = val;
      sum += val;
    }
  }
  const mean = sum / N;
  let norm = 0;
  for (let i = 0; i < N; i++) { v[i] -= mean; norm += v[i] * v[i]; }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < N; i++) v[i] /= norm;
  return v;
}

function buildBank() {
  if (_bank) return _bank;
  const cv = document.createElement('canvas');
  cv.width = 64; cv.height = 64;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const bank = [];
  for (const font of FONTS) {
    ctx.font = font;
    // Measure reference cap height ('H') and baseline ('y' descender)
    const refBox = measureGlyph(ctx, cv, 'H', 40);
    const baseY = refBox ? refBox.y1 : 40;
    const capH = refBox ? Math.max(8, refBox.y1 - refBox.y0 + 1) : 22;
    for (const ch of CHARS) {
      const g = measureGlyph(ctx, cv, ch, 40);
      if (!g) continue;
      const vec = normVec(g.ink, 64, 64, g.x0, g.y0, g.x1, g.y1);
      const w = g.x1 - g.x0 + 1, h = g.y1 - g.y0 + 1;
      bank.push({
        ch, vec,
        aspect: w / h,
        relH: h / capH,
        relTop: (g.y0 - (baseY - capH)) / capH,
        relBot: (g.y1 - baseY) / capH,
      });
    }
  }
  _bank = bank;
  return bank;
}

function measureGlyph(ctx, cv, ch, base) {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#000';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(ch, 16, base);
  const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
  const ink = new Float32Array(cv.width * cv.height);
  let x0 = cv.width, y0 = cv.height, x1 = -1, y1 = -1;
  for (let y = 0; y < cv.height; y++) {
    for (let x = 0; x < cv.width; x++) {
      const p = (y * cv.width + x) * 4;
      const val = (255 - (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2])) / 255;
      ink[y * cv.width + x] = val;
      if (val > 0.2) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  return x1 >= x0 ? { ink, x0, y0, x1, y1 } : null;
}

function otsuThreshold(hist, total) {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, maxVar = -1, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > maxVar) { maxVar = v; thr = t; }
  }
  return thr;
}

function binarize(rgba, w, h) {
  const n = w * h;
  const lum = new Uint8Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const l = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) | 0;
    lum[i] = l;
    hist[l]++;
  }
  const gThr = otsuThreshold(hist, n);
  // Tile-based local Otsu handles shaded banners/cards cleanly
  const tw = 64, bin = new Uint8Array(n), ink = new Float32Array(n);
  for (let ty = 0; ty < h; ty += tw) {
    const ye = Math.min(h, ty + tw);
    for (let tx = 0; tx < w; tx += tw) {
      const xe = Math.min(w, tx + tw);
      const th = new Uint32Array(256);
      let cnt = 0, minL = 255, maxL = 0;
      for (let y = ty; y < ye; y++) {
        for (let x = tx; x < xe; x++) {
          const l = lum[y * w + x];
          th[l]++; cnt++;
          if (l < minL) minL = l; if (l > maxL) maxL = l;
        }
      }
      const thr = maxL - minL > 28 ? otsuThreshold(th, cnt) : gThr;
      // Check tile polarity (dark-on-light vs light-on-dark)
      let darkCnt = 0;
      for (let i = 0; i < thr; i++) darkCnt += th[i];
      const darkText = darkCnt <= cnt * 0.55;
      for (let y = ty; y < ye; y++) {
        for (let x = tx; x < xe; x++) {
          const idx = y * w + x, l = lum[idx];
          const isFg = darkText ? l < thr : l > thr;
          if (isFg) {
            bin[idx] = 1;
            ink[idx] = darkText ? Math.min(1, (255 - l) / Math.max(1, 255 - minL)) : Math.min(1, l / Math.max(1, maxL));
          }
        }
      }
    }
  }
  return { bin, ink };
}

function components(bin, w, h) {
  const vis = new Uint8Array(w * h);
  const stack = new Int32Array(Math.min(w * h, 65536));
  const boxes = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (!bin[start] || vis[start]) continue;
      let sp = 0;
      stack[sp++] = start;
      vis[start] = 1;
      let x0 = x, x1 = x, y0 = y, y1 = y, area = 0;
      while (sp > 0) {
        const cur = stack[--sp];
        const cy = (cur / w) | 0, cx = cur - cy * w;
        area++;
        if (cx < x0) x0 = cx; if (cx > x1) x1 = cx;
        if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
        if (cx > 0 && bin[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; if (sp < stack.length) stack[sp++] = cur - 1; }
        if (cx + 1 < w && bin[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; if (sp < stack.length) stack[sp++] = cur + 1; }
        if (cy > 0 && bin[cur - w] && !vis[cur - w]) { vis[cur - w] = 1; if (sp < stack.length) stack[sp++] = cur - w; }
        if (cy + 1 < h && bin[cur + w] && !vis[cur + w]) { vis[cur + w] = 1; if (sp < stack.length) stack[sp++] = cur + w; }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      // Skip large borders/graphics, long divider rules, and tiny specks
      if (bw > w * 0.45 || bh > h * 0.25) continue;
      if ((bw > 6 * bh && bh <= 4 && bw > 40) || (bh > 8 * bw && bw <= 4 && bh > 50)) continue;
      if (area < 3 || (bw < 2 && bh < 3)) continue;
      boxes.push({ x0, y0, x1, y1, bw, bh, area });
    }
  }
  // Merge vertically stacked parts (i, j, :, ;, ?, !, =, ")
  boxes.sort((a, b) => a.x0 - b.x0);
  const alive = new Uint8Array(boxes.length).fill(1);
  for (let i = 0; i < boxes.length; i++) {
    if (!alive[i]) continue;
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length; j++) {
      if (!alive[j]) continue;
      const b = boxes[j];
      if (b.x0 > a.x1 + 4) break;
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const minW = Math.min(a.bw, b.bw);
      if (ox < -2 || (ox < 0.15 * minW && minW > 4)) continue;
      const dy = Math.max(b.y0 - a.y1, a.y0 - b.y1);
      const maxH = Math.max(a.bh, b.bh);
      const smallPair = a.bh <= maxH * 1.3 && b.bh <= maxH * 1.3 && maxH <= 14 && dy <= Math.max(20, maxH * 4.2) && ox >= 0.3 * minW;
      if (dy >= 0 && (dy <= 0.85 * Math.max(maxH, 10) && (a.bh < maxH * 0.55 || b.bh < maxH * 0.55) || smallPair)) {
        a.x0 = Math.min(a.x0, b.x0); a.y0 = Math.min(a.y0, b.y0);
        a.x1 = Math.max(a.x1, b.x1); a.y1 = Math.max(a.y1, b.y1);
        a.bw = a.x1 - a.x0 + 1; a.bh = a.y1 - a.y0 + 1; a.area += b.area;
        alive[j] = 0;
      }
    }
  }
  return boxes.filter((_, i) => alive[i]);
}

function groupLines(boxes) {
  // Cluster into horizontal bands first, then split by wide horizontal gaps (columns/cards)
  const sorted = boxes.slice().sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1));
  const bands = [];
  for (const b of sorted) {
    const cy = (b.y0 + b.y1) * 0.5;
    let best = null, bd = Infinity;
    for (const ln of bands) {
      const ov = Math.min(ln.y1, b.y1) - Math.max(ln.y0, b.y0);
      const d = Math.abs(cy - ln.cy);
      if ((ov > 0.25 * Math.min(ln.h, b.bh) || d < 0.4 * ln.h) && d < bd) { best = ln; bd = d; }
    }
    if (!best) bands.push({ y0: b.y0, y1: b.y1, cy, h: b.bh, items: [b] });
    else {
      best.items.push(b);
      best.y0 = Math.min(best.y0, b.y0); best.y1 = Math.max(best.y1, b.y1);
      best.h = best.y1 - best.y0 + 1;
      best.cy = (best.y0 + best.y1) * 0.5;
    }
  }
  const lines = [];
  for (const band of bands) {
    band.items.sort((a, b) => a.x0 - b.x0);
    // Estimate typical glyph height in this band (exclude tiny punctuation)
    const hs = band.items.map((g) => g.bh).sort((a, b) => a - b);
    const medH = hs[Math.floor(hs.length * 0.6)] || band.h;
    let cur = null;
    for (const g of band.items) {
      if (!cur || g.x0 - cur.x1 > Math.max(16, medH * 2.1)) {
        cur = { x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1, medH, glyphs: [g] };
        lines.push(cur);
      } else {
        cur.glyphs.push(g);
        cur.x1 = Math.max(cur.x1, g.x1);
        cur.y0 = Math.min(cur.y0, g.y0);
        cur.y1 = Math.max(cur.y1, g.y1);
      }
    }
  }
  return lines.filter((l) => l.glyphs.length >= 1 && l.medH >= 5);
}

function matchGlyph(vec, aspect, relH, relTop, relBot, bank) {
  let best1 = null, s1 = -1e9, best2 = null, s2 = -1e9;
  for (let i = 0; i < bank.length; i++) {
    const p = bank[i];
    // Fast pre-filter on aspect ratio & vertical alignment
    const ad = Math.abs(Math.log((aspect + 0.05) / (p.aspect + 0.05)));
    if (ad > 1.2) continue;
    let dot = 0;
    const pv = p.vec;
    for (let k = 0; k < N; k++) dot += vec[k] * pv[k];
    const vPen = 0.28 * (Math.abs(relTop - p.relTop) + Math.abs(relBot - p.relBot) + Math.abs(relH - p.relH));
    const score = dot - 0.35 * ad - vPen;
    if (score > s1) {
      if (best1 !== p.ch) { best2 = best1; s2 = s1; }
      best1 = p.ch; s1 = score;
    } else if (p.ch !== best1 && score > s2) {
      best2 = p.ch; s2 = score;
    }
  }
  return { ch: best1 || '?', score: s1, alt: best2, altScore: s2 };
}

function fixWord(arr) {
  // Contextual disambiguation for 0/O, 1/l/I inside alphanumeric tokens
  const s = arr.map((x) => x.ch).join('');
  const hasDigit = /\d/.test(s), hasLower = /[a-z]/.test(s);
  return arr.map((x, idx) => {
    const prev = idx > 0 ? arr[idx - 1].ch : '', next = idx + 1 < arr.length ? arr[idx + 1].ch : '';
    const nearDigit = /\d/.test(prev) || /\d/.test(next) || (/[.,:%$₹-]/.test(prev) && hasDigit) || (/[.,:%$₹-]/.test(next) && hasDigit);
    const nearLower = /[a-z]/.test(prev) || /[a-z]/.test(next);
    if ((x.ch === 'O' || x.ch === 'o') && nearDigit && !hasLower) return '0';
    if (x.ch === '0' && nearLower && x.alt && /[oO]/.test(x.alt)) return x.alt;
    if ((x.ch === 'l' || x.ch === 'I') && nearDigit && !hasLower) return '1';
    if (x.ch === '1' && nearLower && x.alt && /[lI]/.test(x.alt)) return x.alt;
    return x.ch;
  }).join('');
}

function sampleBg(rgba, w, h, line) {
  // Sample outer border pixels around the line box to recover clean background color
  const pts = [
    [Math.max(0, line.x0 - 2), Math.max(0, line.y0 - 2)],
    [Math.min(w - 1, line.x1 + 2), Math.max(0, line.y0 - 2)],
    [Math.max(0, line.x0 - 2), Math.min(h - 1, line.y1 + 2)],
    [Math.min(w - 1, line.x1 + 2), Math.min(h - 1, line.y1 + 2)],
  ];
  let r = 0, g = 0, b = 0;
  for (const [px, py] of pts) {
    const p = (py * w + px) * 4;
    r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2];
  }
  return [r / (4 * 255), g / (4 * 255), b / (4 * 255)];
}

/**
 * Recognize text lines from an HTMLImageElement / ImageBitmap / Canvas, mapped onto PDF user-space rect [x0, y0, x1, y1].
 * Returns [{ text, x, y, size, w, bg }] in PDF user space (y-up baseline).
 */
export function recognizeToPdfLines(imgSource, pdfRect) {
  const srcW = imgSource.naturalWidth || imgSource.width;
  const srcH = imgSource.naturalHeight || imgSource.height;
  if (!srcW || !srcH) return [];
  // Upscale smaller screenshots so small 10-12px fonts segment cleanly
  const up = srcW < 1100 ? 2 : 1;
  const w = Math.min(2600, srcW * up), h = Math.min(3400, Math.round(srcH * (w / srcW)));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(imgSource, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const bank = buildBank();
  const { bin, ink } = binarize(rgba, w, h);
  const boxes = components(bin, w, h);
  const rawLines = groupLines(boxes);

  const pw = pdfRect[2] - pdfRect[0], ph = pdfRect[3] - pdfRect[1];
  const sx = pw / w, sy = ph / h;
  const out = [];

  for (const ln of rawLines) {
    // Estimate line cap-top and baseline from median tall glyphs
    const tall = ln.glyphs.filter((g) => g.bh >= ln.medH * 0.72);
    const capTop = tall.length ? tall.reduce((m, g) => Math.min(m, g.y0), 1e9) : ln.y0;
    const baseYs = tall.map((g) => g.y1).sort((a, b) => a - b);
    const baseY = baseYs[Math.floor(baseYs.length * 0.5)] || ln.y1;
    const capH = Math.max(5, baseY - capTop + 1);

    const words = [];
    let curWord = [];
    let prevX1 = null;
    let avgScore = 0, cnt = 0;

    for (const g of ln.glyphs) {
      if (prevX1 !== null && g.x0 - prevX1 > Math.max(2, capH * 0.28)) {
        if (curWord.length) words.push(fixWord(curWord));
        curWord = [];
      }
      const vec = normVec(ink, w, h, g.x0, g.y0, g.x1, g.y1);
      const m = matchGlyph(vec, g.bw / g.bh, g.bh / capH, (g.y0 - capTop) / capH, (g.y1 - baseY) / capH, bank);
      // Split touching glyph pairs (e.g., rt, xt, fi, cl) at vertical ink valley if two glyphs score higher
      if (m.score < 0.72 && g.bw > capH * 0.72 && g.bw < capH * 1.8) {
        let bestX = -1, bestInk = 1e9;
        const xStart = g.x0 + Math.floor(g.bw * 0.28), xEnd = g.x1 - Math.floor(g.bw * 0.28);
        for (let sx2 = xStart; sx2 <= xEnd; sx2++) {
          let col = 0;
          for (let sy2 = g.y0; sy2 <= g.y1; sy2++) col += ink[sy2 * w + sx2];
          if (col < bestInk) { bestInk = col; bestX = sx2; }
        }
        if (bestX > g.x0 + 1 && bestX < g.x1 - 1) {
          const trim = (ax0, ax1) => {
            let ty0 = g.y1, ty1 = g.y0;
            for (let yy = g.y0; yy <= g.y1; yy++) for (let xx = ax0; xx <= ax1; xx++) if (ink[yy * w + xx] > 0.1) { if (yy < ty0) ty0 = yy; if (yy > ty1) ty1 = yy; }
            return ty1 >= ty0 ? { x0: ax0, y0: ty0, x1: ax1, y1: ty1, bw: ax1 - ax0 + 1, bh: ty1 - ty0 + 1 } : null;
          };
          const L = trim(g.x0, bestX), R = trim(bestX + 1, g.x1);
          if (L && R) {
            const mL = matchGlyph(normVec(ink, w, h, L.x0, L.y0, L.x1, L.y1), L.bw / L.bh, L.bh / capH, (L.y0 - capTop) / capH, (L.y1 - baseY) / capH, bank);
            const mR = matchGlyph(normVec(ink, w, h, R.x0, R.y0, R.x1, R.y1), R.bw / R.bh, R.bh / capH, (R.y0 - capTop) / capH, (R.y1 - baseY) / capH, bank);
            if ((mL.score + mR.score) * 0.5 > m.score + 0.06) {
              avgScore += mL.score + mR.score; cnt += 2;
              curWord.push(mL, mR);
              prevX1 = g.x1;
              continue;
            }
          }
        }
      }
      avgScore += m.score; cnt++;
      curWord.push(m);
      prevX1 = g.x1;
    }
    if (curWord.length) words.push(fixWord(curWord));
    const text = words.join(' ').trim();
    if (!text || (cnt && avgScore / cnt < 0.25)) continue;

    const pdfX = pdfRect[0] + ln.x0 * sx;
    const pdfY = pdfRect[3] - baseY * sy;
    const pdfSize = Math.max(5, capH * sy * 1.05);
    const pdfW = Math.max(10, (ln.x1 - ln.x0 + 1) * sx);
    out.push({ text, x: pdfX, y: pdfY, size: pdfSize, w: pdfW, bg: sampleBg(rgba, w, h, ln) });
  }
  cv.width = 0;
  return out;
}
