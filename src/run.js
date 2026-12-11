// olb run: una sola pasada idempotente para agentes.
// auto -> (backfill opcional) -> resumen JSON.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const config = require('./config');
const lock = require('./lock');

const CACHE = path.join(config.ROOT, 'cache');
const AUTO = path.join(__dirname, 'auto.js');
const BACKFILL = path.join(__dirname, 'backfill.js');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function parseArgs(argv) {
  const opts = { json: false, dry: false, save: true, backfill: false, pages: '' };
  for (const a of argv) {
    if (a === '--json') opts.json = true;
    else if (a === '--dry') opts.dry = true;
    else if (a === '--no-save') opts.save = false;
    else if (a === '--with-backfill' || a === '--backfill') opts.backfill = true;
    else if (a.startsWith('--pages=')) opts.pages = a.split('=')[1];
    else if (!a.startsWith('--')) opts.pages = a;
  }
  return opts;
}

function spawn(script, args, env, quiet) {
  const r = spawnSync(process.execPath, [script, ...args], {
    stdio: quiet ? ['ignore', 2, 2] : 'inherit',
    env: { ...process.env, OLB_LOCK_HELD: '1', ...env }
  });
  return r.status == null ? 1 : r.status;
}

function fresh(report, since) {
  return report && report.started && report.started >= since ? report : null;
}

async function main(argv) {
  const opts = parseArgs(argv || process.argv.slice(2));
  if (!opts.pages) {
    console.error('uso: olb run [--dry] [--no-save] [--with-backfill] [--json] <páginas>');
    return 1;
  }

  const runStart = new Date().toISOString();
  lock.acquire('run');
  try {
    const autoArgs = [];
    if (opts.dry) autoArgs.push('--dry');
    if (!opts.save) autoArgs.push('--no-save');
    autoArgs.push(opts.pages);
    const autoCode = spawn(AUTO, autoArgs, {}, opts.json);

    let backfillCode = 0;
    if (opts.backfill && !opts.dry) {
      const bfArgs = ['--pages=' + opts.pages];
      backfillCode = spawn(BACKFILL, bfArgs, {}, opts.json);
    }

    const auto = fresh(readJson(path.join(CACHE, 'auto-report.json')), runStart);
    const bf = opts.backfill ? fresh(readJson(path.join(CACHE, 'backfill-report.json')), runStart) : null;

    const pages = auto ? auto.pages || [] : [];
    const summary = {
      ok: autoCode === 0 && backfillCode === 0,
      dry: opts.dry,
      pages: opts.pages,
      auto: auto ? {
        total: pages.length,
        ok: pages.filter(p => p.status === 'ok' || p.status === 'nothing-to-fill').length,
        wrong: pages.filter(p => p.status === 'wrong').length,
        errors: (auto.failures || []).length + pages.filter(p => p.status === 'failed').length
      } : null,
      backfill: bf ? { posted: bf.posted, failed: bf.failed } : null,
      exitCode: autoCode || backfillCode
    };

    if (opts.json) console.log(JSON.stringify(summary, null, 2));
    else console.log(`auto ${summary.auto ? `ok ${summary.auto.ok}/${summary.auto.total} · wrong ${summary.auto.wrong} · errores ${summary.auto.errors}` : 'sin reporte'}${summary.backfill ? ` · backfill ${summary.backfill.posted} ok / ${summary.backfill.failed} fail` : ''}`);
    return summary.exitCode;
  } finally {
    lock.release();
  }
}

module.exports = { main, parseArgs };
