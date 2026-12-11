// Motor de relleno de un área: abre la sección, escribe, envía, lee veredictos y reintenta.
const L = require('./layer.js');

async function liveKeyInfo(v, areaIdx) {
  return v.evaluate((idx) => {
    // el área es un rectángulo superpuesto: se agrupa por geometría, no por DOM
    let box = null;
    if (idx !== undefined && idx !== null) {
      const areas = [...document.querySelectorAll('.exercise-area-border[role=tab]')].filter(e => e.getBoundingClientRect().width > 40);
      const b = areas[idx];
      if (!b) return [];
      const r = b.getBoundingClientRect();
      box = { x: r.x, y: r.y, w: r.width, h: r.height };
    }
    const c = { SAQ: 0, MCQ: 0, WOQ: 0 };
    const out = [];
    document.querySelectorAll('textarea').forEach(t => {
      const r = t.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
      if (box && !(cx >= box.x && cx <= box.x + box.w && cy >= box.y && cy <= box.y + box.h)) return;
      const kind = t.classList.contains('MCQ-box') ? 'MCQ' : t.classList.contains('WOQ-textarea') ? 'WOQ' : 'SAQ';
      const key = (kind === 'SAQ' ? 's' : kind === 'MCQ' ? 'm' : 'w') + c[kind]++;
      out.push({ key, kind, value: t.value, readonly: t.readOnly, chk: (String(t.className).match(/answer-check-on-(\w+)/) || [])[1] || '', x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
    });
    return out;
  }, areaIdx === undefined ? null : areaIdx);
}

const writeSAQ = (v, key, value, areaIdx) => v.evaluate(([k, val, idx]) => {
  let ar = null;
  if (idx !== undefined && idx !== null) {
    const areas = [...document.querySelectorAll('.exercise-area-border[role=tab]')].filter(e => e.getBoundingClientRect().width > 40);
    const b = areas[idx];
    if (!b) return 'no-area';
    const r = b.getBoundingClientRect();
    ar = { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  const c = { SAQ: 0, MCQ: 0, WOQ: 0 }; let t = null;
  for (const el of document.querySelectorAll('textarea')) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    if (ar && !(cx >= ar.x && cx <= ar.x + ar.w && cy >= ar.y && cy <= ar.y + ar.h)) continue;
    const kd = el.classList.contains('MCQ-box') ? 'MCQ' : el.classList.contains('WOQ-textarea') ? 'WOQ' : 'SAQ';
    const kk = (kd === 'SAQ' ? 's' : kd === 'MCQ' ? 'm' : 'w') + c[kd]++;
    if (kk === k) { t = el; break; }
  }
  if (!t) return 'no-field';
  const st = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  t.focus(); st.call(t, val);
  t.dispatchEvent(new Event('input', { bubbles: true }));
  t.dispatchEvent(new Event('change', { bubbles: true }));
  t.blur();
  return t.value;
}, [key, value, areaIdx === undefined ? null : areaIdx]);

async function anySubmit(v) {
  return v.evaluate(() => {
    const bs = [...document.querySelectorAll('button')].filter(b => (b.textContent || '').trim() === 'Submit' && !b.disabled);
    if (!bs.length) return 0;
    bs.forEach(b => b.click());
    return bs.length;
  });
}

async function fillArea(page, idx, map, opts = {}) {
  let v = await L.freshViewer(page);
  if (await L.inFocus(v)) { await L.closeFocus(page, v); await L.sleep(900); v = await L.freshViewer(page); }
  const opened = await L.openArea(page, v, idx);
  if (!opened) return { idx, error: 'no-abre' };

  // esperar a que la capa enfocada pinte campos
  let fields = [];
  for (let i = 0; i < 20; i++) {
    await L.sleep(700);
    try { v = await L.freshViewer(page); fields = await liveKeyInfo(v, idx); } catch { fields = []; }
    if (fields.length) break;
  }
  if (!fields.length) { try { await L.closeFocus(page, v); } catch { } return { idx, error: 'sin-campos' }; }
  const present = new Set(fields.map(f => f.key));
  const applied = [];
  for (const [k, val] of Object.entries(map)) {
    if (!present.has(k)) continue;
    const f = fields.find(x => x.key === k);
    if (f.kind === 'MCQ') { const r = await L.pickOption(page, v, k, val, idx); applied.push([k, r]); }
    else { const r = await writeSAQ(v, k, val, idx); applied.push([k, r]); }
    await L.sleep(150);
  }
  await L.sleep(700);
  let submits = await anySubmit(v);
  await L.sleep(3000);
  v = await L.freshViewer(page);
  let ver = await liveKeyInfo(v, idx);
  let wrong = ver.filter(f => f.chk === 'wrong');

  // reintento con variantes
  for (const f of wrong) {
    const alt = (opts.alternates || {})[f.key];
    if (!alt) continue;
    const cand = alt.find(a => a !== f.value);
    if (cand === undefined) continue;
    if (f.kind === 'MCQ') await L.pickOption(page, v, f.key, cand, idx); else await writeSAQ(v, f.key, cand, idx);
    await L.sleep(400);
  }
  if (wrong.length) { await L.sleep(500); if (await anySubmit(v)) { await L.sleep(3000); v = await L.freshViewer(page); ver = await liveKeyInfo(v, idx); } }

  const ok = ver.filter(f => f.chk === 'correct').length;
  await L.closeFocus(page, v);
  return { idx, opened, submits, total: ver.length, correct: ok, wrong: ver.filter(f => f.chk === 'wrong').map(f => f.key + '=' + f.value), unknown: ver.filter(f => !f.chk).map(f => f.key) };
}

module.exports = { fillArea, liveKeyInfo, writeSAQ, anySubmit };
