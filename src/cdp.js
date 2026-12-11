const pw = require('./pw');
const cfg = require('./config');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function connect(url) {
  const cdpUrl = url || cfg.load().cdpUrl;
  let browser;
  try {
    browser = await pw.chromium.connectOverCDP(cdpUrl, { timeout: 8000 });
  } catch (e) {
    const err = new Error(`no se pudo conectar a ${cdpUrl}\n` +
      'Abre Chrome/Edge con --remote-debugging-port=9222 (ver README) e inténtalo de nuevo.');
    err.cause = e;
    throw err;
  }
  const ctx = browser.contexts()[0];
  const pages = ctx.pages();
  const page = pages.find(p => p.url().includes('oxfordlearnersbookshelf')) || pages[0];
  if (!page) throw new Error('no hay pestaña de Bookshelf');
  return { browser, ctx, page };
}

function viewer(page) {
  return page.frames().find(f => f.name() === 'olb-viewer') || null;
}

async function ensureOpen(s) {
  const { page, ctx } = s || await connect();
  let v = viewer(page);
  for (let i = 0; i < 3 && !v; i++) {
    await page.evaluate(() => { document.querySelector('#bookData-OUPISBE')?.click(); });
    for (let j = 0; j < 15 && !v; j++) { await sleep(800); v = viewer(page); }
  }
  if (!v) throw new Error('el visor no abre (¿sesión caída? ¿estás dentro del libro en el navegador?)');
  return v;
}

module.exports = { connect, viewer, ensureOpen, sleep };
