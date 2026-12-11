// Backfill scorable exercises through the viewer's own /learning-record/v1/answer
// endpoint, using the correct answers from bookDataState.pageInfo. This is the
// same POST the app performs on Submit; it exists because the web viewer keeps
// several MCQ-only exercises read-only (no UI path to submit them).
//
// Usage:
//   node src/backfill.js --dry [--pages=18-27,38-48,...]
//   node src/backfill.js [--pace=1500] [--pages=...]
const fs = require('fs');
const path = require('path');
const L = require('./layer.js');
const { connect, ensureOpen } = require('./cdp.js');

const CACHE = path.join(__dirname, '..', 'cache');
const REPORT = path.join(CACHE, 'backfill-report.json');
const HALT = path.join(CACHE, 'HALT.json');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const cfgMod = require('./config');
const lock = require('./lock');

function account() {
  const a = cfgMod.load().account;
  const missing = [];
  if (!a.userId) missing.push('userId');
  if (!a.organizationIds || !a.organizationIds.length) missing.push('organizationIds');
  if (!a.groupIds || !a.groupIds.length) missing.push('groupIds');
  if (!a.productId) missing.push('productId');
  if (missing.length) {
    const err = new Error('faltan ids de cuenta: ' + missing.join(', ') +
      '\nEjecuta "olb discover --write" o "olb sniff --write" (pulsa Submit en un ejercicio).');
    err.exitCode = 4;
    throw err;
  }
  return {
    userId: a.userId,
    organizationIds: a.organizationIds,
    groupIds: a.groupIds,
    productId: a.productId
  };
}

// Viewer pages in scope (book chapters 2,4,5,6,8,9 + their Revise/PE pages).
const DEFAULT_VIEWER = [
  [18, 27], [38, 47], [48, 56], [58, 67], [78, 87], [88, 98], [106, 107]
];

function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }

function parseRanges(spec) {
  if (!spec) return DEFAULT_VIEWER;
  const out = [];
  for (const part of String(spec).split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const a = +m[1], b = m[2] ? +m[2] : a;
    out.push([Math.min(a, b), Math.max(a, b)]);
  }
  return out;
}

const center = r => { const p = String(r).split(',').map(Number); return { x: p[0] + p[2] / 2, y: p[1] + p[3] / 2 }; };
const inRect = (q, ex) => {
  const c = center(q.rect);
  const [x, y, w, h] = String(ex.rect).split(',').map(Number);
  return c.x >= x && c.x <= x + w && c.y >= y && c.y <= y + h;
};

function buildExercise(p, ex) {
  const answers = [];
  const missing = [];
  for (const q of (p.SAQ || [])) {
    if (q.scorable === false) continue;
    if (!inRect(q, ex)) continue;
    const a = String(q.answer || '').split(';').map(s => s.trim()).filter(Boolean)[0];
    if (!a) { missing.push({ type: 'SAQ', index: q.index }); continue; }
    answers.push({ quiz_id: q.index, type: 'SAQ', page: p.page, answer: a, checked: true });
  }
  for (const q of (p.MCQ || [])) {
    if (q.scorable === false) continue;
    if (!inRect(q, ex)) continue;
    let correct;
    if (q.choiceType === 'custom' && Array.isArray(q.Custom)) {
      correct = q.Custom.filter(o => o.answer === 'Y').map(o => o.value);
    } else {
      correct = String(q.answer || '').split(',').map(s => s.trim()).filter(Boolean);
    }
    if (!correct.length) { missing.push({ type: 'MCQ', index: q.index }); continue; }
    answers.push({ quiz_id: q.index, type: 'MCQ', page: p.page, answer: correct.join(','), checked: true });
  }
  for (const q of (p.CBQ || [])) {
    if (q.scorable === false) continue;
    if (!inRect(q, ex)) continue;
    const correct = (q.Option || []).filter(o => o.answer === true).map(o => o.index);
    if (!correct.length) { missing.push({ type: 'CBQ', index: q.index }); continue; }
    answers.push({ quiz_id: q.index, type: 'CBQ', page: p.page, answer: correct.join(','), checked: true });
  }
  // WOQ is non-scorable; ignored.
  return { answers, missing };
}

async function readPageInfo(v) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      return await v.evaluate(() => {
        const el = document.querySelector('.single-page-container') || document.body;
        const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
        if (!fk) return { error: 'no-fiber' };
        let f = el[fk], store = null;
        while (f) {
          if (f.memoizedProps && f.memoizedProps.store && typeof f.memoizedProps.store.getState === 'function') { store = f.memoizedProps.store; break; }
          f = f.return;
        }
        if (!store) return { error: 'no-store' };
        return { pageInfo: store.getState().bookDataState.pageInfo };
      });
    } catch (e) { last = e; await sleep(700); }
  }
  throw last;
}

async function getToken(page, v) {
  let id = null;
  try {
    id = await v.evaluate(() => (window.viewerParams && window.viewerParams.cesIdToken) || null);
  } catch { }
  if (!id) {
    id = await page.evaluate(() => {
      let creds = null;
      try { creds = JSON.parse(localStorage.getItem('oidcCredentials')); } catch { }
      return creds && (creds.id_token || creds.idToken);
    });
  }
  if (!id) throw new Error('no oidc id_token');
  return await page.evaluate(async (idToken) => {
    const r = await fetch('https://api.oxfordlearnersbookshelf.com/auth/v1/token/issue', {
      headers: { 'X-User-Token': idToken, 'X-Token-Provider': 'ces' }
    });
    const j = await r.json();
    if (!j.accessToken) throw new Error('no accessToken: ' + JSON.stringify(j).slice(0, 200));
    return j.accessToken;
  }, id);
}

async function main() {
  const args = process.argv.slice(2).filter(a => a !== 'backfill');
  const opts = { dry: false, pace: 1500, pages: null };
  for (const a of args) {
    if (a === '--dry') opts.dry = true;
    else if (a.startsWith('--pace=')) opts.pace = +a.split('=')[1];
    else if (a.startsWith('--pages=')) opts.pages = a.split('=')[1];
    else if (a.startsWith('--token=')) opts.token = a.slice('--token='.length);
    else if (a.startsWith('--token-file=')) opts.tokenFile = a.slice('--token-file='.length);
    else if (/^\d/.test(a)) opts.pages = a;
  }
  const ranges = parseRanges(opts.pages);
  const viewerPages = new Set();
  for (const [a, b] of ranges) for (let n = a; n <= b; n++) viewerPages.add(n);
  const contentPages = new Set([...viewerPages].map(n => n + 1));

  fs.mkdirSync(CACHE, { recursive: true });
  if (fs.existsSync(HALT)) {
    console.error('HALT.json existe:', fs.readFileSync(HALT, 'utf8'));
    process.exit(2);
  }
  lock.acquire('backfill');

  const s = await connect();
  const v = await ensureOpen(s);
  const info = await readPageInfo(v);
  if (info.error) throw new Error(info.error);
  const pageInfo = info.pageInfo;

  const jobs = [];
  const skipped = [];
  const byExercise = new Map();
  for (const p of pageInfo) {
    if (!contentPages.has(+p.page)) continue;
    if (!Array.isArray(p.Exercise)) continue;
    for (const ex of p.Exercise) {
      const { answers, missing } = buildExercise(p, ex);
      if (!answers.length) { skipped.push({ contentPage: p.page, exercise: ex.index, reason: 'no-scorable-answers', missing }); continue; }
      if (missing.length) { skipped.push({ contentPage: p.page, exercise: ex.index, reason: 'incomplete-answer-key', missing }); continue; }
      const key = ex.uniqueID;
      let job = byExercise.get(key);
      if (!job) {
        job = { contentPage: +p.page, viewerPage: +p.page - 1, exercise: ex.index, exerciseId: ex.uniqueID, answers: [], byQuiz: new Set() };
        byExercise.set(key, job);
        jobs.push(job);
      }
      for (const a of answers) {
        if (job.byQuiz.has(a.quiz_id)) continue;
        job.byQuiz.add(a.quiz_id);
        job.answers.push(a);
      }
    }
  }
  for (const j of jobs) delete j.byQuiz;

  const report = { started: new Date().toISOString(), dry: opts.dry, jobs: [], skipped, posted: 0, failed: 0 };
  log(`jobs ${jobs.length} · skipped ${skipped.length} · pages ${contentPages.size}`);
  if (opts.dry) {
    for (const j of jobs) console.log(`p${j.viewerPage} · ${j.exercise} · ${j.answers.map(a => a.type).join('+')} · ${j.exerciseId}`);
    report.finished = new Date().toISOString();
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 1));
    await s.browser.close();
    return;
  }

  let token = opts.token;
  if (!token && !opts.tokenFile) {
    const f = path.join(cfgMod.ROOT, cfgMod.load().backfillTokenFile || 'cache/token.txt');
    if (fs.existsSync(f)) opts.tokenFile = f;
  }
  if (!token && opts.tokenFile) token = fs.readFileSync(opts.tokenFile, 'utf8').trim();
  if (!token) token = await getToken(s.page, v);
  const acc = account();
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    const payload = [{
      userId: acc.userId,
      organizationIds: acc.organizationIds,
      groupIds: acc.groupIds,
      productId: acc.productId,
      exerciseId: j.exerciseId,
      timestamp: Math.floor(Date.now() / 1000),
      score: j.answers.length,
      revealed: false,
      answers: j.answers
    }];
    let res = { status: 0, body: '' };
    try {
      res = await v.evaluate(async ([token, payload]) => {
        const r = await fetch('https://api.oxfordlearnersbookshelf.com/learning-record/v1/answer', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-mw-access-token': token },
          body: JSON.stringify(payload)
        });
        let body = ''; try { body = await r.text(); } catch { }
        return { status: r.status, body: body.slice(0, 300) };
      }, [token, payload]);
    } catch (e) {
      res = { status: -1, body: e.message };
    }
    const ok = res.status === 201 || res.status === 200;
    report.jobs.push({ ...j, status: res.status, body: res.body, ok });
    if (ok) report.posted++; else report.failed++;
    log(`${i + 1}/${jobs.length} p${j.viewerPage} ${j.exercise} · ${res.status}${ok ? '' : ' · ' + res.body}`);
    if (i % 5 === 0) { try { fs.writeFileSync(REPORT, JSON.stringify(report, null, 1)); } catch { } }
    if (res.status === 401 || res.status === 403 || res.status === 429) {
      fs.writeFileSync(HALT, JSON.stringify({ at: new Date().toISOString(), status: res.status, job: j, body: res.body }, null, 1));
      log('HALT');
      break;
    }
    if (i < jobs.length - 1) await sleep(opts.pace);
  }
  report.finished = new Date().toISOString();
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 1));
  log(`posted ${report.posted} · failed ${report.failed} · report ${REPORT}`);
  await s.browser.close();
  process.exit(report.failed ? 1 : 0);
}

module.exports = { main };
if (require.main === module) {
  main().then(() => { }).catch(e => { console.error('ERR', e.stack || e.message); process.exit(1); });
}
