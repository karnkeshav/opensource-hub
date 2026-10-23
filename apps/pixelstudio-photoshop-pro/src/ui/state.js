// Shared application state. Modules import S and call its hooks (set up by view.js / panels.js / commands.js).
export const S = {
  docs: [], doc: null,
  tool: 'brush', prevTool: 'brush',
  fg: '#000000', bg: '#ffffff',
  clip: null, // { canvas, x, y } internal clipboard
  opt: {
    brush: { size: 24, hardness: 60, opacity: 100, flow: 100, smooth: 0, pSize: true, pFlow: false },
    pencil: { size: 2, opacity: 100 },
    eraser: { size: 40, hardness: 80, opacity: 100, flow: 100 },
    clone: { size: 50, hardness: 50, opacity: 100 },
    blur: { size: 40, strength: 50 }, sharpen: { size: 40, strength: 50 }, smudge: { size: 40, strength: 60 },
    dodge: { size: 50, exposure: 25, range: 'mid' }, burn: { size: 50, exposure: 25, range: 'mid' },
    bucket: { tol: 32, contig: true, all: false, opacity: 100 },
    gradient: { type: 'linear', colors: 'fgbg', reverse: false, opacity: 100 },
    marquee: { shape: 'rect', mode: 'replace', feather: 0 },
    lasso: { kind: 'free', mode: 'replace', feather: 0 },
    wand: { tol: 32, contig: true, all: false, mode: 'replace' },
    eyedropper: { size: 1, all: true },
    text: { family: 'Arial, Helvetica, sans-serif', size: 48, bold: false, italic: false, align: 'left', lh: 1.25, spacing: 0 },
    shape: { kind: 'rect', fill: true, stroke: false, fillColor: '#e8590c', strokeColor: '#000000', width: 4, radius: 24, sides: 5, opacity: 100 },
    crop: {}, move: {}, hand: {}, zoom: {},
  },
  // hooks, replaced by the UI modules
  ptr: null, cloneSrc: null,
  render() {}, overlay() {}, panels() {}, options() {}, status() {}, setTool() {}, openDoc() {}, closeDoc() {}, cursor() {}, zoomAt() {}, editText() {},
};
export const swapColors = () => { [S.fg, S.bg] = [S.bg, S.fg]; S.panels(); };
export const gray = (hex) => { const n = parseInt(hex.slice(1), 16), v = Math.round(0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)); return '#' + v.toString(16).padStart(2, '0').repeat(3); };
export const hexRgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
export const rgbHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

