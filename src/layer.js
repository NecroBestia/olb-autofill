// Primitivas de la sección enfocada (la capa que se dibuja encima del libro).
// Regla de oro: un campo es "vivo" solo si elementFromPoint en su centro lo devuelve a él.
// Si no, es la copia de la capa de atrás y escribir ahí no hace nada (fallo silencioso).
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

// el iframe se remonta al abrir/cerrar secciones; hay que reengancharlo
async function freshViewer(page, tries = 25) {
  for (let i = 0; i < tries; i++) {
    for (const f of page.frames()) {
      if (f.name() !== 'olb-viewer') continue;
      try {
        const ok = await f.evaluate(() => !!document.body && document.body.innerText.length > 0);
        if (ok) return f;
      } catch { }
    }
    await sleep(400);
  }
  throw new Error('visor no disponible (¿sesión caída?)');
}

async function frameOffset(page) {
  return page.evaluate(() => {
    const f = document.querySelector('iframe[name="olb-viewer"]');
    const r = f.getBoundingClientRect();
    return { x: r.x, y: r.y };
  });
}

const LIVE = `
  (t) => {
    const r = t.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const el = document.elementFromPoint(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2));
    return el === t;
  }
`;

async function inFocus(v) {
  return v.evaluate(() => !!document.querySelector('img.close-icon'));
}

// campos visibles de la capa activa, en orden de lectura
async function liveFields(v) {
  return v.evaluate(`(() => {
    const live = ${LIVE};
    const c = { SAQ: 0, MCQ: 0, WOQ: 0 };
    const out = [];
    document.querySelectorAll('textarea').forEach(t => {
      if (!live(t)) return;
      const kind = t.classList.contains('MCQ-box') ? 'MCQ' : t.classList.contains('WOQ-textarea') ? 'WOQ' : 'SAQ';
      const key = (kind === 'SAQ' ? 's' : kind === 'MCQ' ? 'm' : 'w') + c[kind]++;
      const r = t.getBoundingClientRect();
      out.push({
        key, kind, value: t.value, readonly: t.readOnly,
        chk: (String(t.className).match(/answer-check-on-(\\w+)/) || [])[1] || '',
        x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)
      });
    });
    out.sort((a, b) => a.y - b.y || a.x - b.x);
    return out;
  })()`);
}

// abre la sección que contiene el área n-ésima y espera a que aparezca la capa
async function openArea(page, v, n = 0) {
  const off = await frameOffset(page);
  const pt = await v.evaluate(`(() => {
    const areas = [...document.querySelectorAll('.exercise-area-border[role=tab]')]
      .filter(e => e.getBoundingClientRect().width > 40);
    const b = areas[${n}];
    if (!b) return null;
    const r = b.getBoundingClientRect();
    for (let fy = 0; fy <= 1; fy += 0.02) for (let fx = 0; fx <= 1; fx += 0.02) {
      const x = Math.round(r.x + r.width * fx), y = Math.round(r.y + r.height * fy);
      if (x < 5 || x > 1330 || y < 90) continue;
      if (document.elementFromPoint(x, y) === b) return { x, y, w: Math.round(r.width), h: Math.round(r.height) };
    }
    return null;
  })()`);
  if (!pt) {
    // respaldo: algunas áreas están tan cubiertas que el borde no tiene píxel libre.
    // Se pulsa el icono de la barra (el primero de la derecha) y se reintenta.
    const ic = await v.evaluate(() => {
      const i = [...document.querySelectorAll('img.icon')].map(e => ({ e, r: e.getBoundingClientRect() })).filter(o => o.r.width > 0 && o.r.y < 70).sort((a, b) => a.r.x - b.r.x)[0];
      if (!i) return null;
      return { x: Math.round(i.r.x + i.r.width / 2), y: Math.round(i.r.y + i.r.height / 2) };
    });
    if (ic) { await page.mouse.click(off.x + ic.x, off.y + ic.y); await sleep(2200); }
    const pt2 = await v.evaluate(`(() => {
      const areas = [...document.querySelectorAll('.exercise-area-border[role=tab]')]
        .filter(e => e.getBoundingClientRect().width > 40);
      const b = areas[${n}];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      for (let fy = 0; fy <= 1; fy += 0.01) for (let fx = 0; fx <= 1; fx += 0.01) {
        const x = Math.round(r.x + r.width * fx), y = Math.round(r.y + r.height * fy);
        if (x < 5 || x > 1330 || y < 90) continue;
        if (document.elementFromPoint(x, y) === b) return { x, y };
      }
      return null;
    })()`);
    if (!pt2) throw new Error('área ' + n + ': sin punto clickeable');
    await page.mouse.click(off.x + pt2.x, off.y + pt2.y);
    for (let i = 0; i < 20; i++) { await sleep(500); if (await inFocus(v)) return true; }
    return false;
  }
  await page.mouse.click(off.x + pt.x, off.y + pt.y);
  for (let i = 0; i < 20; i++) { await sleep(500); if (await inFocus(v)) return true; }
  return false;
}

async function closeFocus(page, v) {
  if (!(await inFocus(v))) return true;              // no hay sección abierta: no tocar nada
  const off = await frameOffset(page);
  const pt = await v.evaluate(() => {
    const bar = [...document.querySelectorAll('button,div')].some(e => /^See answers$/i.test((e.textContent || '').trim()));
    if (!bar) return null;
    const icons = [...document.querySelectorAll('img.close-icon')].map(e => ({ e, r: e.getBoundingClientRect() })).filter(o => o.r.width > 0 && o.r.y < 70);
    if (!icons.length) return null;
    const b = icons.sort((a, b) => b.r.x - a.r.x)[0];
    return { x: Math.round(b.r.x + b.r.width / 2), y: Math.round(b.r.y + b.r.height / 2) };
  });
  if (!pt) return false;
  await page.mouse.click(off.x + pt.x, off.y + pt.y);
  for (let i = 0; i < 16; i++) { await sleep(400); if (!(await inFocus(v))) return true; }
  return false;
}

// escribe un SAQ/WOQ vivo
async function setValue(v, key, value) {
  return v.evaluate(`(() => {
    const live = ${LIVE};
    const c = { SAQ: 0, MCQ: 0, WOQ: 0 };
    let target = null;
    for (const t of document.querySelectorAll('textarea')) {
      if (!live(t)) continue;
      const kind = t.classList.contains('MCQ-box') ? 'MCQ' : t.classList.contains('WOQ-textarea') ? 'WOQ' : 'SAQ';
      const k = (kind === 'SAQ' ? 's' : kind === 'MCQ' ? 'm' : 'w') + c[kind]++;
      if (k === '${key}') { target = t; break; }
    }
    if (!target) return 'no-field';
    if (target.readOnly) return 'readonly';
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    target.focus();
    setter.call(target, ${JSON.stringify(String(value))});
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    target.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    target.blur();
    return target.value === ${JSON.stringify(String(value))} ? 'ok' : 'mismatch';
  })()`);
}

// elige una opción de un MCQ. La casilla se resuelve DENTRO del área (idx) para que
// las claves m0..mN sean las del área y no las de toda la página.
async function pickOption(page, v, key, optionText, areaIdx) {
  const off = await frameOffset(page);
  const box = await v.evaluate(([k, idx]) => {
    let ar = null;
    if (idx !== undefined && idx !== null) {
      const areas = [...document.querySelectorAll('.exercise-area-border[role=tab]')].filter(e => e.getBoundingClientRect().width > 40);
      const b = areas[idx];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      ar = { x: r.x, y: r.y, w: r.width, h: r.height };
    }
    const c = { SAQ: 0, MCQ: 0, WOQ: 0 };
    for (const t of document.querySelectorAll('textarea')) {
      const r = t.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
      if (ar && !(cx >= ar.x && cx <= ar.x + ar.w && cy >= ar.y && cy <= ar.y + ar.h)) continue;
      const kind = t.classList.contains('MCQ-box') ? 'MCQ' : t.classList.contains('WOQ-textarea') ? 'WOQ' : 'SAQ';
      const kk = (kind === 'SAQ' ? 's' : kind === 'MCQ' ? 'm' : 'w') + c[kind]++;
      if (kk === k) return { x: Math.round(cx), y: Math.round(cy) };
    }
    return null;
  }, [key, areaIdx === undefined ? null : areaIdx]);
  if (!box) return 'no-field';
  await page.mouse.click(off.x + box.x, off.y + box.y);
  for (let i = 0; i < 12; i++) {
    await sleep(400);
    const opt = await v.evaluate(txt => {
      const l = [...document.querySelectorAll('li')].find(e => (e.textContent || '').trim() === txt);
      if (!l) return null;
      const r = l.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    }, String(optionText));
    if (opt) { await page.mouse.click(off.x + opt.x, off.y + opt.y); return 'ok'; }
  }
  return 'no-option';
}

async function submitSection(page, v) {
  const btn = await v.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').trim() === 'Submit' && !x.disabled && x.getBoundingClientRect().width > 0);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  if (!btn) return 'no-submit';
  const off = await frameOffset(page);
  await page.mouse.click(off.x + btn.x, off.y + btn.y);
  return 'clicked';
}

async function verdicts(v) {
  return v.evaluate(`(() => {
    const live = ${LIVE};
    const out = [];
    document.querySelectorAll('textarea').forEach(t => {
      if (!live(t)) return;
      out.push({ value: t.value, chk: (String(t.className).match(/answer-check-on-(\\w+)/) || [])[1] || '' });
    });
    return out;
  })()`);
}

module.exports = {
  freshViewer,
  connect, viewer, sleep, frameOffset, inFocus, liveFields, openArea, closeFocus,
  setValue, pickOption, submitSection, verdicts
};
