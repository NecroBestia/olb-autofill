#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { connect, ensureOpen, sleep } = require('./cdp');
const { currentPage, gotoPage, pacing } = require('./nav');
const { scan, waitStable, setValues } = require('./widgets');
const { render } = require('./annotate');
const transcripts = require('./transcripts');
const { submitPage, areasInfo } = require('./submit');
const lock = require('./lock');

const CACHE = path.join(config.ROOT, 'cache');
const FIELDS = ['s', 'm', 'w'];

function parseRange(a) {
  if (a.includes('-')) {
    const [x, y] = a.split('-').map(Number);
    return Array.from({ length: y - x + 1 }, (_, i) => x + i);
  }
  return a.split(',').map(Number);
}

async function withViewer(fn, opts = {}) {
  const l = opts.lock === false ? { held: false } : lock.acquire('cli');
  try {
    const s = await connect();
    const v = await ensureOpen(s);
    return await fn(s, v);
  } finally {
    if (l.held) lock.release();
  }
}

const HELP = `olb — control del libro desde el navegador ya abierto

  olb init                    crea olb.config.json si no existe
  olb doctor [--json]        comprueba node, playwright, navegador, visor y cuenta
  olb status [--json]        página y estado del visor
  olb run [--json] [--dry] [--no-save] [--with-backfill] <páginas>
                              una pasada completa: auto -> backfill -> resumen
  olb page <n> [--no-annot]   escanea una página y guarda una imagen anotada
  olb fill <n> <json>         escribe campos: {"s0":"answer","m1":"option"}
  olb areas <n> [--json]      áreas de ejercicio y su estado
  olb submit <a-b>            envía áreas completas (modo página)
  olb save                    Save & close
  olb audit <a-b> [--json]    cuenta huecos llenos por página

  olb discover [--write]      busca los ids de cuenta en la sesión
  olb sniff [--write] [--seconds=N]
                              captura la próxima petición real del visor
  olb assets vtt [--seconds=N] captura subtítulos .vtt mientras reproduces
  olb vtt                     lista los .vtt ya guardados
  olb transcript <texto>      imprime un transcript guardado

  olb auto [args]             rellenado automático (ver src/auto.js)
  olb backfill [args]         envío por API de lo readonly (ver src/backfill.js)
`;

async function main() {
  const [cmd, ...args] = process.argv.slice(2);

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
    return;
  }

  if (cmd === 'init') {
    config.ensure();
    console.log('config: ' + config.FILE);
    return;
  }

  if (cmd === 'doctor') {
    const json = args.includes('--json');
    const r = await require('./doctor').run({ json });
    if (json) console.log(JSON.stringify({ ok: r.ok, checks: r.checks }, null, 2));
    process.exitCode = r.code;
    return;
  }

  if (cmd === 'vtt') {
    const all = transcripts.index();
    console.log(`${all.length} vtt · ${all.filter(f => f.hasCues).length} con cues · ${path.join(transcripts.DIR)}`);
    return;
  }

  if (cmd === 'transcript') {
    const r = transcripts.lookup(args[0]);
    if (!r) { console.log('sin transcript para ' + args[0]); process.exitCode = 1; return; }
    for (const x of r) console.log(`== ${x.file}\n${x.text}`);
    return;
  }

  if (cmd === 'discover') {
    await withViewer(async (s, v) => {
      process.exitCode = await require('./discover').discover({ viewer: v, page: s.page }, { write: args.includes('--write') });
    });
    return;
  }

  if (cmd === 'sniff') {
    const secArg = args.find(a => a.startsWith('--seconds='));
    await withViewer(async (s, v) => {
      process.exitCode = await require('./discover').sniff({ viewer: v, page: s.page }, {
        write: args.includes('--write'),
        seconds: secArg ? +secArg.split('=')[1] : 180
      });
    });
    return;
  }

  if (cmd === 'assets') {
    const what = args[0];
    if (what !== 'vtt') { console.log('uso: olb assets vtt [--seconds=N]'); process.exitCode = 1; return; }
    const secArg = args.find(a => a.startsWith('--seconds='));
    await withViewer(async (s) => {
      const n = await require('./assets').captureVtt(s, secArg ? +secArg.split('=')[1] : 300);
      if (!n) process.exitCode = 1;
    });
    return;
  }

  if (cmd === 'run') {
    process.exitCode = await require('./run').main(args);
    return;
  }

  if (cmd === 'status') {
    const json = args.includes('--json');
    await withViewer(async (s, v) => {
      const page = await currentPage(v);
      const cfg = config.load();
      if (json) console.log(JSON.stringify({ ok: true, page, bid: cfg.bid, cdpUrl: cfg.cdpUrl }));
      else console.log(`page ${page} · bid ${cfg.bid} · viewer ok`);
    }, { lock: false });
    return;
  }

  if (cmd === 'page') {
    const n = +args[0];
    await withViewer(async (s, v) => {
      await gotoPage(v, n);
      const { widgets: w, img } = await waitStable(v);
      const counts = { SAQ: 0, MCQ: 0, WOQ: 0 };
      w.forEach(x => counts[x.kind]++);
      let annot = null;
      if (!args.includes('--no-annot')) annot = await render(s.ctx, n, w, img, { frame: v });
      fs.mkdirSync(CACHE, { recursive: true });
      fs.writeFileSync(path.join(CACHE, `geo-${n}.json`), JSON.stringify({ page: n, widgets: w }, null, 1));
      console.log(`page ${n} · SAQ ${counts.SAQ} · MCQ ${counts.MCQ} · WOQ ${counts.WOQ} · filled ${w.filter(x => x.value).length}/${w.length}`);
      if (annot) console.log(annot);
      for (const x of w) if (x.value) console.log(`  ${x.key} = ${x.value}`);
    });
    return;
  }

  if (cmd === 'fill') {
    const n = +args[0];
    const map = JSON.parse(args[1]);
    await withViewer(async (s, v) => {
      await gotoPage(v, n);
      await waitStable(v);
      const r = await setValues(v, map);
      const bad = Object.entries(map).filter(([k, val]) => r.readback[k] !== String(val));
      console.log(`set ${Object.keys(r.readback).length}/${Object.keys(map).length} · total ${r.total}`);
      if (r.missing.length) console.log('MISSING: ' + r.missing.join(','));
      if (bad.length) { console.log('MISMATCH: ' + JSON.stringify(bad)); process.exitCode = 1; }
    });
    return;
  }

  if (cmd === 'submit') {
    const pages = parseRange(args[0]);
    await withViewer(async (s, v) => {
      for (const n of pages) {
        await gotoPage(v, n);
        await waitStable(v);
        const { all, done } = await submitPage(v);
        console.log(`${String(n).padStart(3)} areas ${all.length} · elegibles ${done.length} · ` +
          done.map(d => `a${d.bi}:${d.n}${d.clicked ? '✓' : '✗'}`).join(' ') +
          (all.some(a => a.ro > 0) ? ` · (con readonly: ${all.filter(a => a.ro > 0).length})` : ''));
        await pacing();
      }
    });
    return;
  }

  if (cmd === 'areas') {
    const n = +args[0];
    const json = args.includes('--json');
    await withViewer(async (s, v) => {
      await gotoPage(v, n);
      await waitStable(v);
      const a = await areasInfo(v);
      if (json) { console.log(JSON.stringify({ ok: true, page: n, areas: a }, null, 2)); return; }
      for (const x of a) console.log(`a${x.bi} campos ${x.n} llenos ${x.filled} readonly ${x.ro} ${x.submitted ? 'ENVIADA' : ''} [${x.btns.join(' / ')}]`);
    });
    return;
  }

  if (cmd === 'save') {
    await withViewer(async (s, v) => {
      await v.evaluate(() => {
        const el = [...document.querySelectorAll('*')].reverse().find(e => /^Save & close$/i.test((e.textContent || '').trim()));
        if (el) el.click();
      });
      await sleep(6000);
      const s2 = await connect();
      const v2 = await ensureOpen(s2);
      console.log(`saved · page ${await currentPage(v2)}`);
    });
    return;
  }

  if (cmd === 'audit') {
    const pages = parseRange(args[0]);
    const json = args.includes('--json');
    await withViewer(async (s, v) => {
      let tf = 0, tfi = 0;
      const rows = [];
      for (const n of pages) {
        await gotoPage(v, n);
        const { widgets: w } = await waitStable(v);
        const filled = w.filter(x => x.value).length;
        tf += w.length; tfi += filled;
        rows.push({ page: n, fields: w.length, filled });
        if (!json) console.log(`${String(n).padStart(3)} ${String(w.length).padStart(3)} ${String(filled).padStart(3)}${w.length === filled && w.length ? '  ok' : ''}`);
        await pacing();
      }
      if (json) console.log(JSON.stringify({ ok: true, pages: rows, total: { fields: tf, filled: tfi } }, null, 2));
      else console.log(`TOTAL ${tfi}/${tf}`);
    });
    return;
  }

  if (cmd === 'auto') {
    await require('./auto').main();
    return;
  }

  if (cmd === 'backfill') {
    await require('./backfill').main();
    return;
  }

  console.log('comando desconocido: ' + cmd + '\n');
  console.log(HELP);
  process.exitCode = 1;
}

main().then(() => process.exit(process.exitCode || 0))
  .catch(e => {
    const json = process.argv.includes('--json');
    if (json) console.log(JSON.stringify({ ok: false, error: e.message, exitCode: e.exitCode || 1 }, null, 2));
    else console.error('ERR', e.message);
    process.exit(e.exitCode || 1);
  });
