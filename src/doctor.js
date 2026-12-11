// Diagnóstico del entorno completo. Un solo comando para saber qué falta.
// Salida humana o JSON (--json) con códigos de salida estables.
const path = require('path');
const fs = require('fs');
const cfgMod = require('./config');

const ANSI = { ok: '\x1b[32m✓\x1b[0m', fail: '\x1b[31m✗\x1b[0m', warn: '\x1b[33m!\x1b[0m' };

function major(version) {
  return parseInt(String(version).split('.')[0], 10);
}

async function readViewerState(page) {
  const frame = page.frames().find(f => f.name() === 'olb-viewer');
  if (!frame) return { error: 'no-iframe' };
  return frame.evaluate(() => {
    const el = document.querySelector('.single-page-container') || document.body;
    const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    if (!fk) return { error: 'no-react' };
    let f = el[fk], store = null;
    while (f) {
      const p = f.memoizedProps;
      if (p && p.store && typeof p.store.getState === 'function') { store = p.store; break; }
      f = f.return;
    }
    if (!store) return { error: 'no-store' };
    const st = store.getState();
    const info = st.bookDataState && st.bookDataState.pageInfo;
    if (!Array.isArray(info)) return { error: 'no-pageInfo' };
    const viewerPage = +((document.body.innerText.match(/(\d+) of \d+/) || [0, 0])[1]);
    const toc = (st.bookDataState && st.bookDataState.toc) || [];
    return {
      viewerPage,
      pages: info.length,
      chapters: toc.length,
      exercises: info.reduce((n, p) => n + (Array.isArray(p.Exercise) ? p.Exercise.length : 0), 0),
      bid: (window.viewerParams && (window.viewerParams.bid || window.viewerParams.bookId)) || null
    };
  });
}

async function run(opts = {}) {
  const checks = [];
  const add = (level, name, detail) => {
    checks.push({ name, level, detail: detail || '' });
    if (!opts.json) console.log(`${ANSI[level]} ${name}${detail ? '  ' + detail : ''}`);
  };
  let failed = 0;
  const cfg = cfgMod.ensure();

  add('ok', 'config', cfgMod.FILE);

  add(major(process.versions.node) >= 20 ? 'ok' : 'fail', 'node',
    process.versions.node + (major(process.versions.node) >= 20 ? '' : '  (se requiere >= 20)'));
  if (major(process.versions.node) < 20) failed++;

  let pw = null;
  try { const mod = require('./pw'); mod.load(); pw = mod; }
  catch (e) { add('fail', 'playwright-core', e.message.split('\n')[0]); failed++; }
  if (pw) add('ok', 'playwright-core', 'resuelto');

  let browser = null;
  if (pw) {
    try {
      browser = await pw.chromium.connectOverCDP(cfg.cdpUrl, { timeout: 5000 });
      add('ok', 'navegador', `${cfg.cdpUrl}  ${browser.version()}`);
    } catch {
      add('fail', 'navegador', `sin CDP en ${cfg.cdpUrl}  (abre Chrome con --remote-debugging-port=9222)`);
      failed++;
    }
  }

  if (browser) {
    const ctx = browser.contexts()[0];
    const page = ctx.pages().find(p => p.url().includes('oxfordlearnersbookshelf'));
    if (!page) {
      add('fail', 'pestaña', 'no hay ninguna pestaña de oxfordlearnersbookshelf.com');
      failed++;
    } else {
      add('ok', 'pestaña', page.url().slice(0, 80));

      const state = await readViewerState(page).catch(e => ({ error: e.message }));
      if (state.error) {
        add('fail', 'visor', state.error === 'no-iframe'
          ? 'no hay iframe olb-viewer (¿estás dentro del libro?)'
          : `no se pudo leer el estado (${state.error})`);
        failed++;
      } else {
        add('ok', 'visor', `página ${state.viewerPage} · ${state.pages} páginas · ${state.exercises} ejercicios`);
        if (state.bid && state.bid !== cfg.bid) {
          add('warn', 'bid', `${state.bid} (config: ${cfg.bid}); puede que el libro no sea la misma edición`);
        } else {
          add('ok', 'bid', state.bid || cfg.bid);
        }
      }

      const a = cfg.account;
      const missing = [];
      if (!a.userId) missing.push('userId');
      if (!a.organizationIds || !a.organizationIds.length) missing.push('organizationIds');
      if (!a.groupIds || !a.groupIds.length) missing.push('groupIds');
      if (!a.productId) missing.push('productId');
      if (missing.length) {
        add('warn', 'cuenta', 'faltan ' + missing.join(', ') + '  -> ejecuta "olb discover --write" o "olb sniff --write"');
      } else {
        add('ok', 'cuenta', 'ids configurados');
      }
    }
  }

  const tokenFile = path.join(cfgMod.ROOT, cfg.backfillTokenFile || 'cache/token.txt');
  add(fs.existsSync(tokenFile) ? 'ok' : 'warn', 'token backfill',
    fs.existsSync(tokenFile) ? tokenFile : 'aún no hay (se obtiene solo al primer backfill)');

  const ok = failed === 0;
  if (!opts.json) {
    console.log('');
    console.log(ok ? 'Todo listo. Prueba: olb status' : `${failed} comprobación(es) fallida(s). Revisa el README.`);
  }
  return { ok, code: ok ? 0 : 1, checks, failed };
}

module.exports = { run };
