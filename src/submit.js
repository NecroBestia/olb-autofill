const SEL = 'textarea.SAQ-textarea, textarea.WOQ-textarea, textarea.MCQ-box';

// Mide en % respecto al contenedor de la página: estable ante zoom/scroll.
const MEASURE = `
  (sel) => {
    const cont = document.querySelector('.single-page-container') || document.body;
    const cr = cont.getBoundingClientRect();
    const pct = (el) => {
      const st = el.style || {};
      const r = el.getBoundingClientRect();
      const ok = r.width > 0 && cr.width > 0;
      const x = ok ? (r.x - cr.x) / cr.width * 100 : parseFloat(st.left) || 0;
      const y = ok ? (r.y - cr.y) / cr.height * 100 : parseFloat(st.top) || 0;
      const w = ok ? r.width / cr.width * 100 : parseFloat(st.width) || 0;
      const h = ok ? r.height / cr.height * 100 : parseFloat(st.height) || 0;
      return { x, y, w, h };
    };
    const tas = [...document.querySelectorAll(sel)].map((t, i) => ({
      i, ro: t.readOnly, val: (t.value || '').trim(), box: pct(t),
    }));
    const areas = [...document.querySelectorAll('.exercise-area-border')].map((b, bi) => {
      let c = b.nextElementSibling;
      if (!c || !String(c.className).includes('exercise-area-border-btn-container')) c = b.previousElementSibling;
      const btns = c ? [...c.querySelectorAll('button')].map(x => (x.textContent || '').trim()).filter(Boolean) : [];
      return {
        bi,
        exId: b.getAttribute('data-exercise-unique-id'),
        box: pct(b),
        btns,
        submitted: btns.includes('Submitted'),
      };
    });
    return { tas, areas };
  }
`;

async function measure(v) {
  const raw = await v.evaluate(sel => {
    const cont = document.querySelector('.single-page-container') || document.body;
    const cr = cont.getBoundingClientRect();
    const pct = el => {
      const st = el.style || {};
      const r = el.getBoundingClientRect();
      const ok = r.width > 0 && cr.width > 0;
      const x = ok ? (r.x - cr.x) / cr.width * 100 : parseFloat(st.left) || 0;
      const y = ok ? (r.y - cr.y) / cr.height * 100 : parseFloat(st.top) || 0;
      const w = ok ? r.width / cr.width * 100 : parseFloat(st.width) || 0;
      const h = ok ? r.height / cr.height * 100 : parseFloat(st.height) || 0;
      return { x, y, w, h };
    };
    const tas = [...document.querySelectorAll(sel)].map((t, i) => ({
      i, ro: t.readOnly, val: (t.value || '').trim(), box: pct(t),
    }));
    const areas = [...document.querySelectorAll('.exercise-area-border')].map((b, bi) => {
      let c = b.nextElementSibling;
      if (!c || !String(c.className).includes('exercise-area-border-btn-container')) c = b.previousElementSibling;
      const btns = c ? [...c.querySelectorAll('button')].map(x => (x.textContent || '').trim()).filter(Boolean) : [];
      return { bi, exId: b.getAttribute('data-exercise-unique-id'), box: pct(b), btns, submitted: btns.includes('Submitted') };
    });
    return { tas, areas };
  }, SEL);
  const inside = (t, a) => t.x >= a.x - 0.4 && t.x + t.w <= a.x + a.w + 0.4 && t.y >= a.y - 0.4 && t.y + t.h <= a.y + a.h + 0.4;
  const areas = raw.areas.map(a => {
    const f = raw.tas.filter(t => inside(t.box, a.box));
    return { ...a, n: f.length, filled: f.filter(t => t.val).length, ro: f.filter(t => t.ro).length, keys: f.map(t => t.i) };
  });
  return { areas, tas: raw.tas };
}

async function areasInfo(v) { return (await measure(v)).areas; }

async function submitArea(v, bi) {
  return v.evaluate(i => {
    const borders = [...document.querySelectorAll('.exercise-area-border')];
    const b = borders[i];
    if (!b) return null;
    let c = b.nextElementSibling;
    if (!c || !String(c.className).includes('exercise-area-border-btn-container')) c = b.previousElementSibling;
    const btn = c && [...c.querySelectorAll('button')].find(x => /^submit$/i.test((x.textContent || '').trim()));
    if (!btn) return null;
    btn.click();
    return 'Submit';
  }, bi);
}

async function submitPage(v) {
  const areas = await areasInfo(v);
  const eligible = areas.filter(a => a.n > 0 && a.filled === a.n && a.ro === 0 && !a.submitted);
  const done = [];
  for (const a of [...eligible].reverse()) {
    const r = await submitArea(v, a.bi);
    done.push({ bi: a.bi, n: a.n, clicked: r });
    await new Promise(res => setTimeout(res, 1500));
  }
  return { all: areas, done };
}

module.exports = { areasInfo, submitArea, submitPage, SEL };
