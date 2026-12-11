// Primitivas del modo enfocado: listar áreas, abrir, leer campos, escribir, submit, cerrar.
const pw = require('./pw');
const config = require('./config');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function connect() {
  const browser = await pw.chromium.connectOverCDP(config.load().cdpUrl, { timeout: 8000 });
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find(p => p.url().includes('oxfordlearnersbookshelf'));
  if (!page) throw new Error('no hay pestaña del libro');
  return { browser, ctx, page };
}
const viewer = page => page.frames().find(f => f.name() === 'olb-viewer') || null;

// rect del iframe en coordenadas de la página principal (para clics reales)
async function frameOffset(page) {
  return page.evaluate(() => {
    const f = document.querySelector('iframe[name="olb-viewer"]');
    if (!f) return { x: 0, y: 0 };
    const r = f.getBoundingClientRect();
    return { x: r.x, y: r.y };
  });
}

// áreas de ejercicio de la página actual (coordenadas dentro del iframe)
async function listAreas(v) {
  return v.evaluate(() => {
    const cont = document.querySelector('.single-page-container');
    const cr = cont ? cont.getBoundingClientRect() : { x: 0, y: 0, width: 1, height: 1 };
    const seen = new Map();
    document.querySelectorAll('[data-exercise-unique-id]').forEach(e => {
      const id = e.getAttribute('data-exercise-unique-id');
      const r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const prev = seen.get(id);
      // nos quedamos con el rectángulo mayor (el borde del área)
      if (!prev || r.width * r.height > prev.w * prev.h)
        seen.set(id, { exId: id, x: r.x, y: r.y, w: r.width, h: r.height, cls: String(e.className).slice(0, 40) });
    });
    return [...seen.values()].map(a => ({
      ...a,
      px: +((a.x - cr.x) / cr.width * 100).toFixed(2),
      py: +((a.y - cr.y) / cr.height * 100).toFixed(2)
    }));
  });
}

async function readFields(v) {
  return v.evaluate(() => {
    const c = { SAQ: 0, MCQ: 0, WOQ: 0 };
    const out = [];
    document.querySelectorAll('textarea').forEach(t => {
      const r = t.getBoundingClientRect();
      if (r.width <= 0) return;
      const kind = t.classList.contains('MCQ-box') ? 'MCQ' : t.classList.contains('WOQ-textarea') ? 'WOQ' : 'SAQ';
      const key = (kind === 'SAQ' ? 's' : kind === 'MCQ' ? 'm' : 'w') + c[kind]++;
      out.push({
        key, kind, value: t.value, readonly: t.readOnly,
        chk: (String(t.className).match(/textarea-answer-check-on-(\w+)/) || [])[1] || '',
        focused: String(t.className).includes('focus-tabbable'),
        x: Math.round(r.x), y: Math.round(r.y)
      });
    });
    // orden visual
    out.sort((a, b) => a.y - b.y || a.x - b.x);
    return out;
  });
}

async function clickFrame(page, v, x, y) {
  const off = await frameOffset(page);
  await page.mouse.click(off.x + x, off.y + y);
}

module.exports = { connect, viewer, sleep, listAreas, readFields, frameOffset, clickFrame };
