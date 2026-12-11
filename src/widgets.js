const SEL = 'textarea.SAQ-textarea, textarea.MCQ-box, textarea.WOQ-textarea';

async function scan(v) {
  return await v.evaluate(sel => {
    const imgEl = [...document.querySelectorAll('img')].filter(i => i.naturalWidth > 500 && i.src.includes('/img/'))[0];
    const ir = imgEl ? imgEl.getBoundingClientRect() : null;
    const counters = { SAQ: 0, MCQ: 0, WOQ: 0 };
    const widgets = [];
    for (const t of document.querySelectorAll(sel)) {
      const r = t.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const kind = t.classList.contains('MCQ-box') ? 'MCQ' : t.classList.contains('WOQ-textarea') ? 'WOQ' : 'SAQ';
      const key = (kind === 'SAQ' ? 's' : kind === 'MCQ' ? 'm' : 'w') + counters[kind]++;
      widgets.push({ key, kind, x: r.x, y: r.y, w: r.width, h: r.height, value: t.value });
    }
    return { img: ir ? { x: ir.x, y: ir.y, w: ir.width, h: ir.height, nw: imgEl.naturalWidth, nh: imgEl.naturalHeight } : null, widgets };
  }, SEL);
}

async function waitStable(v, tries = 8, ms = 700) {
  const sleep = m => new Promise(r => setTimeout(r, m));
  let prev = -1, out = null;
  for (let i = 0; i < tries; i++) {
    out = await scan(v);
    if (out.widgets.length === prev && out.widgets.length > 0 && out.img) return out;
    prev = out.widgets.length;
    await sleep(ms);
  }
  return out;
}

async function setValues(v, map) {
  return await v.evaluate(([sel, m]) => {
    const counters = { SAQ: 0, MCQ: 0, WOQ: 0 };
    const fields = {};
    for (const t of document.querySelectorAll(sel)) {
      const r = t.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const kind = t.classList.contains('MCQ-box') ? 'MCQ' : t.classList.contains('WOQ-textarea') ? 'WOQ' : 'SAQ';
      fields[(kind === 'SAQ' ? 's' : kind === 'MCQ' ? 'm' : 'w') + counters[kind]++] = t;
    }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    const missing = [], readback = {};
    for (const [k, val] of Object.entries(m)) {
      const t = fields[k];
      if (!t) { missing.push(k); continue; }
      t.focus();
      setter.call(t, String(val));
      t.dispatchEvent(new Event('input', { bubbles: true }));
      t.dispatchEvent(new Event('change', { bubbles: true }));
      t.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
      t.blur();
      readback[k] = t.value;
    }
    return { total: Object.keys(fields).length, missing, readback };
  }, [SEL, map]);
}

module.exports = { SEL, scan, waitStable, setValues };
