// Small DOM helpers: element builder, toast, modal dialog, form controls with live values.
export const $ = (s, r = document) => r.querySelector(s);
export const E = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected' || k === 'innerHTML') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}

let toastTimer = 0;
export function toast(msg, ms = 3200) {
  let t = $('#toast');
  if (!t) { t = h('div', { id: 'toast', role: 'status' }); document.body.append(t); }
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

// Form controls. fields: { name, label, type: range|number|check|select|color|text|textarea|html, min, max, step, value, options, el }.
// Returns { el, vals, set(name, value) }; `onInput(vals, name)` fires on every change.
export function form(fields, onInput) {
  const vals = {}, ctl = {}, rows = [];
  const fire = (n) => onInput && onInput(vals, n);
  for (const f of fields) {
    if (f.type === 'html') { rows.push(f.el); continue; }
    vals[f.name] = f.value;
    let row;
    if (f.type === 'range') {
      const r = h('input', { type: 'range', min: f.min, max: f.max, step: f.step || 1, value: f.value, 'aria-label': f.label }), n = h('input', { type: 'number', min: f.min, max: f.max, step: f.step || 1, value: f.value, 'aria-label': f.label + ' value' });
      const upd = (v, src) => { v = Number(v); if (!Number.isFinite(v)) return; vals[f.name] = v; if (src !== r) r.value = v; if (src !== n) n.value = v; fire(f.name); };
      r.addEventListener('input', () => upd(r.value, r)); n.addEventListener('input', () => upd(n.value, n));
      ctl[f.name] = (v) => { vals[f.name] = v; r.value = v; n.value = v; };
      row = h('label', { class: 'fld rng' }, h('span', null, f.label), r, n);
    } else if (f.type === 'check') {
      const c = h('input', { type: 'checkbox', checked: !!f.value }); c.addEventListener('change', () => { vals[f.name] = c.checked; fire(f.name); });
      ctl[f.name] = (v) => { vals[f.name] = v; c.checked = v; };
      row = h('label', { class: 'fld chk' }, c, f.label);
    } else if (f.type === 'select') {
      const s = h('select', null, f.options.map((o) => h('option', { value: o[0], selected: String(o[0]) === String(f.value) }, o[1])));
      s.addEventListener('change', () => { vals[f.name] = isNaN(+s.value) || s.value === '' ? s.value : +s.value; fire(f.name); });
      ctl[f.name] = (v) => { vals[f.name] = v; s.value = v; };
      row = h('label', { class: 'fld' }, h('span', null, f.label), s);
    } else if (f.type === 'textarea') {
      const t = h('textarea', { rows: f.rows || 4, spellcheck: 'true' }, f.value ?? ''); t.addEventListener('input', () => { vals[f.name] = t.value; fire(f.name); });
      ctl[f.name] = (v) => { vals[f.name] = v; t.value = v; };
      row = h('label', { class: 'fld col' }, h('span', null, f.label), t);
    } else {
      const i = h('input', { type: f.type || 'text', value: f.value ?? '', min: f.min, max: f.max, step: f.step, autocomplete: 'off' });
      i.addEventListener('input', () => { vals[f.name] = f.type === 'number' ? Number(i.value) : i.value; fire(f.name); });
      ctl[f.name] = (v) => { vals[f.name] = v; i.value = v; };
      row = h('label', { class: 'fld' }, h('span', null, f.label), i);
    }
    rows.push(row);
  }
  return { el: h('div', { class: 'form' }, rows), vals, set: (n, v) => { if (ctl[n]) ctl[n](v); } };
}

// Modal dialog. `body` is an element. Resolves true on OK, false on cancel. onOk may return false to stay open.
export function modal({ title, body, ok = 'OK', cancel = 'Cancel', width = 380, onOk, onCancel, extra, noEnter }) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const close = (v) => { back.remove(); document.removeEventListener('keydown', key, true); if (prev && prev.focus) prev.focus(); resolve(v); };
    const okBtn = h('button', { class: 'btn primary', type: 'button', onclick: async () => { if (onOk && (await onOk()) === false) return; close(true); } }, ok);
    const cBtn = cancel ? h('button', { class: 'btn', type: 'button', onclick: () => { if (onCancel) onCancel(); close(false); } }, cancel) : null;
    const dlg = h('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, style: { width: width + 'px' } },
      h('h2', null, title), h('div', { class: 'dbody' }, body), h('div', { class: 'dfoot' }, extra || null, h('span', { class: 'grow' }), cBtn, okBtn));
    const back = h('div', { class: 'back' }, dlg);
    const key = (e) => {
      if (!back.isConnected) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (onCancel) onCancel(); close(false); }
      else if (e.key === 'Enter' && !noEnter && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') { e.preventDefault(); e.stopPropagation(); okBtn.click(); }
    };
    document.addEventListener('keydown', key, true);
    document.body.append(back);
    const first = dlg.querySelector('input,select,textarea'); (first || okBtn).focus();
    if (first && first.select && first.type !== 'range') first.select();
  });
}
