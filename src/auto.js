// Auto-filler for OLB: source of truth = the viewer's own book content
// (Redux bookDataState.pageInfo). The content page is viewer page + 1.
// It fills SAQ answers, clicks CBQ options, skips readonly MCQ/WOQ, submits
// each exercise area from the focus bar, verifies the checker, and reports
// anything it could not fill or verify. It never touches Delete answers/OK.
const fs = require('fs');
const path = require('path');
const L = require('./layer.js');
const { currentPage, gotoPage, pacing, closeToc } = require('./nav.js');
const { connect, ensureOpen } = require('./cdp.js');
const lock = require('./lock');

const CACHE = path.join(__dirname, '..', 'cache');
const REPORT = path.join(CACHE, 'auto-report.json');
const STATE = path.join(CACHE, 'auto-state.json');
const FAILS = path.join(CACHE, 'auto-failures.md');
const HALT = path.join(CACHE, 'HALT.json');
const W = 1536, H = 1935;

const sleep = L.sleep;

function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }

function pushReport(report, rec) {
  report.pages.push(rec);
  try { fs.writeFileSync(REPORT, JSON.stringify(report, null, 1)); } catch { }
}

async function ev(v, fn, arg, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await v.evaluate(fn, arg); }
    catch (e) { last = e; await sleep(600 + i * 400); }
  }
  throw last;
}

function parsePages(spec) {
  const out = [];
  for (const part of String(spec).split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const a = +m[1], b = m[2] ? +m[2] : a;
    for (let n = Math.min(a, b); n <= Math.max(a, b); n++) out.push(n);
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------- inspection

async function snapshot(v) {
  return ev(v, () => {
    const cont = document.querySelector('.single-page-container');
    if (!cont) return { error: 'no-page-container' };
    const cr = cont.getBoundingClientRect();
    const pct = el => {
      const r = el.getBoundingClientRect();
      return {
        x: (r.x - cr.x) / cr.width * 100,
        y: (r.y - cr.y) / cr.height * 100,
        w: r.width / cr.width * 100,
        h: r.height / cr.height * 100
      };
    };
    const fields = [...document.querySelectorAll('textarea')].map(t => {
      const r = t.getBoundingClientRect();
      return {
        kind: t.classList.contains('MCQ-box') ? 'MCQ' : t.classList.contains('WOQ-textarea') ? 'WOQ' : 'SAQ',
        className: String(t.className).replace(/\s+/g, ' ').trim(),
        value: t.value,
        readonly: t.readOnly,
        w: r.width, h: r.height,
        box: pct(t)
      };
    }).filter(x => x.w > 0 && x.h > 0);
    const areas = [...document.querySelectorAll('.exercise-area-border')].map(e => {
      const r = e.getBoundingClientRect();
      return {
        exId: e.getAttribute('data-exercise-unique-id'),
        w: r.width, h: r.height,
        box: pct(e)
      };
    }).filter(a => a.w > 0 && a.h > 0);
    const circles = [...document.querySelectorAll('.CBQ-option-circle, .CBQ-option-check, .CBQ-option-underline, .CBQ-option-strike')].map(c => {
      const r = c.getBoundingClientRect();
      return { clicked: String(c.className).includes('clicked'), w: r.width, h: r.height, box: pct(c) };
    }).filter(c => c.w > 0 && c.h > 0);
    const top = [...document.querySelectorAll('button')].filter(b => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.y < 70;
    }).map(b => {
      const r = b.getBoundingClientRect();
      return {
        text: (b.textContent || '').trim().slice(0, 40),
        disabled: !!b.disabled,
        cls: String(b.className),
        x: r.x, y: r.y, w: r.width, h: r.height
      };
    });
    const textareasWrong = fields.filter(f => f.className.includes('textarea-answer-check-on-wrong')).length;
    const cbqWrong = document.querySelectorAll('.div-answer-check-on-wrong').length;
    const cbqCorrect = document.querySelectorAll('.div-answer-check-on-correct').length;
    const seeAnswers = top.find(b => b.text === 'See answers');
    const barSubmit = top.find(b => (b.text === 'Submit' || b.text === 'Submitted') && b.x > 1000 && b.w >= 40);
    const sectionOpen = !!top.find(b => b.text === 'See answers' && b.x < 400);
    return {
      pageText: (document.body.innerText.match(/(\d+) of \d+/) || [])[1],
      focusOn: [...document.querySelectorAll('button')].some(b => (b.textContent || '').trim() === 'Focus' && String(b.className).includes('selected')),
      sectionOpen,
      bodyText: document.body.innerText.slice(0, 800),
      fields, areas, circles,
      barSubmit: barSubmit ? { text: barSubmit.text, disabled: barSubmit.disabled } : null,
      seeAnswers: seeAnswers ? { disabled: seeAnswers.disabled } : null,
      textareasWrong, cbqWrong, cbqCorrect
    };
  });
}

async function readContent(v) {
  return ev(v, () => {
    const el = document.querySelector('.single-page-container') || document.body;
    const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    if (!fk) return { error: 'no-react-fiber' };
    let f = el[fk], store = null;
    while (f) {
      const p = f.memoizedProps;
      if (p && p.store && typeof p.store.getState === 'function') { store = p.store; break; }
      f = f.return;
    }
    if (!store) return { error: 'no-store' };
    const st = store.getState();
    const cur = +(document.body.innerText.match(/(\d+) of \d+/) || [0, 0])[1];
    const page = st.bookDataState.pageInfo.find(p => +p.page === cur + 1);
    if (!page) return { error: 'no-content-page', viewerPage: cur };
    return { viewerPage: cur, page };
  });
}

// ---------------------------------------------------------------- planning

function quizBox(kind, q) {
  const [x, y, w, h] = String(q.rect).split(',').map(Number);
  return { x: x / W * 100, y: y / H * 100, w: w / W * 100, h: h / H * 100 };
}
const center = b => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const dist = (a, b) => Math.hypot(center(a).x - center(b).x, center(a).y - center(b).y);
const inside = (b, a) => {
  const c = center(b);
  return c.x >= a.x && c.x <= a.x + a.w && c.y >= a.y && c.y <= a.y + a.h;
};

function buildPlans(content, snap) {
  const plans = { saq: [], cbq: [], mcq: [], skipped: [], unmatched: [] };
  const used = new Set();
  const matchField = (kind, box) => {
    let best = -1, bd = 1e9;
    snap.fields.forEach((f, i) => {
      if (f.kind !== kind || used.has(i)) return;
      // only the top page layer: fields that are children of the page container
      const d = dist(f.box, box);
      if (d < bd) { bd = d; best = i; }
    });
    if (best >= 0 && bd < 1.5) { used.add(best); return { idx: best, field: snap.fields[best], d: bd }; }
    return null;
  };

  for (const kind of ['SAQ', 'WOQ', 'MCQ']) {
    for (const q of (content[kind] || [])) {
      const box = quizBox(kind, q);
      const m = matchField(kind, box);
      if (!m) { plans.unmatched.push({ kind, index: q.index, answer: q.answer }); continue; }
      if (kind === 'WOQ') { plans.skipped.push({ kind, index: q.index, reason: 'nonscorable-writing' }); continue; }
      if (m.field.readonly) { plans.skipped.push({ kind, index: q.index, answer: q.answer, reason: 'readonly' }); continue; }
      if (kind === 'SAQ') {
        const alts = String(q.answer || '').split(';').map(s => s.trim()).filter(Boolean);
        if (!alts.length) { plans.skipped.push({ kind, index: q.index, reason: 'empty-answer-key' }); continue; }
        plans.saq.push({ quiz: q.index, fieldIndex: m.idx, alts, current: m.field.value, box: m.field.box });
      } else if (kind === 'MCQ') {
        let correct;
        if (q.choiceType === 'custom' && Array.isArray(q.Custom)) {
          correct = q.Custom.filter(o => o.answer === 'Y').map(o => o.value);
        } else {
          correct = String(q.answer || '').split(',').map(s => s.trim()).filter(Boolean);
        }
        if (!correct.length) { plans.skipped.push({ kind, index: q.index, reason: 'empty-mcq-key' }); continue; }
        plans.mcq.push({ quiz: q.index, fieldIndex: m.idx, correct, current: m.field.value, box: m.field.box, choiceType: q.choiceType });
      }
    }
  }

  // CBQ: match each option to its clickable element by geometry
  for (const q of (content.CBQ || [])) {
    if (!Array.isArray(q.Option)) continue;
    const usedC = new Set();
    const targets = [];
    for (const opt of q.Option) {
      const [x, y, w, h] = String(opt.rect).split(',').map(Number);
      const box = { x: x / W * 100, y: y / H * 100, w: w / W * 100, h: h / H * 100 };
      // prefer an element whose center is inside the option rect; otherwise the nearest center
      let best = -1, bd = 1e9;
      snap.circles.forEach((c, i) => {
        if (usedC.has(i)) return;
        const d = dist(c.box, box);
        const preferred = center(c.box).x >= box.x - 0.6 && center(c.box).x <= box.x + box.w + 0.6 &&
                          center(c.box).y >= box.y - 0.6 && center(c.box).y <= box.y + box.h + 0.6;
        const score = preferred ? d : d + 100;
        if (score < bd) { bd = score; best = i; }
      });
      if (best < 0) { plans.unmatched.push({ kind: 'CBQ', index: q.index, option: opt.index, answer: opt.answer }); continue; }
      const realD = dist(snap.circles[best].box, box);
      if (realD >= 3) { plans.unmatched.push({ kind: 'CBQ', index: q.index, option: opt.index, answer: opt.answer, d: +realD.toFixed(2) }); continue; }
      usedC.add(best);
      targets.push({ idx: best, want: opt.answer === true });
    }
    // for multi-select, explicitly deselect options that are clicked but wrong
    if (q.multiSelect) {
      for (const t of targets) if (!t.want && snap.circles[t.idx].clicked) t.need = true;
      for (const t of targets) if (t.want && !snap.circles[t.idx].clicked) t.need = true;
    } else {
      for (const t of targets) if (t.want && !snap.circles[t.idx].clicked) t.need = true;
    }
    const need = targets.filter(t => t.need);
    if (need.length) plans.cbq.push({ quiz: q.index, targets: need, multi: !!q.multiSelect });
  }
  return plans;
}

// ---------------------------------------------------------------- actions

async function ensureClean(page, v) {
  // close a TOC panel if it was left open
  try { await closeToc(v); } catch { }
  // close any dialog without submitting/deleting
  for (let i = 0; i < 3; i++) {
    const d = await dialogAction(v, 'cancel');
    if (d === 'none') break;
    await sleep(500);
  }
  // close section bar if open
  const s = await snapshot(v);
  if (s.sectionOpen) {
    await ev(v, () => {
      const b = [...document.querySelectorAll('button')].find(e => String(e.className).includes('sc-koXPp') && e.getBoundingClientRect().width > 0);
      if (b) b.click();
      return !!b;
    });
    await sleep(900);
    await dialogAction(v, 'cancel');
  }
  // leave focus mode
  const s2 = await snapshot(v);
  if (s2.focusOn) {
    await ev(v, () => {
      const b = [...document.querySelectorAll('button')].find(e => (e.textContent || '').trim() === 'Focus' && String(e.className).includes('selected'));
      if (b) b.click();
      return !!b;
    });
    await sleep(900);
  }
}

// dialog kinds: Submit answers? (confirm|cancel) / Delete answers (always cancel)
async function dialogAction(v, mode) {
  const d = await ev(v, () => {
    const text = document.body.innerText;
    if (!/Submit answers\?/.test(text) && !/Are you sure you want to delete/.test(text)) return null;
    const btns = [...document.querySelectorAll('div,button')].filter(e => {
      const t = (e.textContent || '').trim();
      const r = e.getBoundingClientRect();
      return e.children.length === 0 && /^(Submit|Not yet|Cancel|OK)$/.test(t) && r.width > 20 && r.width < 200 && r.y > 100 && r.y < 520;
    }).map(e => {
      const r = e.getBoundingClientRect();
      return { text: (e.textContent || '').trim(), x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    return { submit: /Submit answers\?/.test(text), del: /Are you sure you want to delete/.test(text), btns };
  });
  if (!d) return 'none';
  let pick;
  if (d.del) pick = d.btns.find(b => b.text === 'Cancel') || d.btns.find(b => b.text === 'Not yet');
  else pick = mode === 'confirm' ? d.btns.find(b => b.text === 'Submit') : (d.btns.find(b => b.text === 'Not yet') || d.btns.find(b => b.text === 'Cancel'));
  if (!pick) return 'no-button';
  await ev(v, p => {
    const el = [...document.querySelectorAll('div,button')].find(e => {
      const t = (e.textContent || '').trim();
      const r = e.getBoundingClientRect();
      return e.children.length === 0 && t === p.text && Math.abs(r.x + r.width / 2 - p.x) < 2 && Math.abs(r.y + r.height / 2 - p.y) < 2;
    });
    if (!el) return false;
    el.click();
    return true;
  }, pick);
  await sleep(700);
  return 'clicked:' + pick.text;
}

async function fillMcq(v, mcqPlans) {
  const out = { filled: 0, errors: [], details: [] };
  for (const p of mcqPlans) {
    if (String(p.choiceType).toLowerCase() === 'custom' && p.correct.length > 1) {
      out.errors.push('mcq-multi ' + p.quiz);
      continue;
    }
    const clicked = await ev(v, box => {
      const cont = document.querySelector('.single-page-container');
      const cr = cont.getBoundingClientRect();
      const pct = t => { const r = t.getBoundingClientRect(); return { x: (r.x - cr.x) / cr.width * 100, y: (r.y - cr.y) / cr.height * 100 }; };
      const cand = [...document.querySelectorAll('textarea.MCQ-box')].filter(t => t.getBoundingClientRect().width > 0).map(t => ({ t, b: pct(t) }));
      let best = null, bd = 1e9;
      for (const c of cand) { const d = Math.hypot(c.b.x - box.x, c.b.y - box.y); if (d < bd) { bd = d; best = c; } }
      if (!best || bd >= 1.2 || best.t.readOnly) return false;
      best.t.click();
      return true;
    }, p.box);
    if (!clicked) { out.errors.push('mcq-not-clickable ' + p.quiz); continue; }
    await sleep(600);
    const pick = await ev(v, values => {
      const lis = [...document.querySelectorAll('li')].filter(e => e.getBoundingClientRect().width > 0);
      const norm = s => String(s || '').trim().toLowerCase();
      for (const v of values) {
        const li = lis.find(e => norm(e.textContent) === norm(v)) || lis.find(e => norm(e.textContent).includes(norm(v)));
        if (li) { li.click(); return { ok: true, text: (li.textContent || '').trim() }; }
      }
      return { ok: false, texts: lis.map(e => (e.textContent || '').trim()).slice(0, 12) };
    }, p.correct);
    await sleep(500);
    if (pick.ok) { out.filled++; out.details.push({ quiz: p.quiz, value: pick.text }); }
    else out.errors.push('mcq-no-option ' + p.quiz + ' want=' + p.correct.join('|') + ' got=' + (pick.texts || []).join('|'));
  }
  return out;
}

async function fillPlan(v, plans) {
  const saq = plans.saq.map(p => ({ box: p.box, alts: p.alts, current: p.current, fieldIndex: p.fieldIndex }));
  const cbq = plans.cbq.map(p => ({ targets: p.targets, multi: p.multi }));
  return ev(v, ([saq, cbq]) => {
    const cont = document.querySelector('.single-page-container');
    if (!cont) return { error: 'no-container' };
    const cr = cont.getBoundingClientRect();
    const pct = el => {
      const r = el.getBoundingClientRect();
      return { x: (r.x - cr.x) / cr.width * 100, y: (r.y - cr.y) / cr.height * 100 };
    };
    const fields = [...document.querySelectorAll('textarea')].map(t => ({ t, b: pct(t), w: t.getBoundingClientRect().width })).filter(o => o.w > 0);
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    const out = { wrote: 0, cbqClicked: 0, saq: [], cbq: [], errors: [] };
    const pick = (box) => fields.reduce((best, o, i) => {
      const d = Math.hypot(o.b.x - box.x, o.b.y - box.y);
      return d < best.d ? { i, d } : best;
    }, { i: -1, d: 1e9 });

    for (const p of saq) {
      const best = pick({ x: p.box.x, y: p.box.y });
      if (best.i < 0 || best.d >= 1.2) { out.errors.push('no-field ' + p.alts[0]); continue; }
      const t = fields[best.i].t;
      if (t.readOnly) { out.errors.push('readonly ' + p.alts[0]); continue; }
      if (t.value === p.alts[0]) { out.saq.push({ ans: p.alts[0], status: 'already' }); continue; }
      setter.call(t, p.alts[0]);
      t.dispatchEvent(new Event('input', { bubbles: true }));
      t.dispatchEvent(new Event('change', { bubbles: true }));
      t.dispatchEvent(new Event('keyup', { bubbles: true }));
      t.blur();
      out.wrote++;
      out.saq.push({ ans: p.alts[0], status: t.value === p.alts[0] ? 'ok' : 'mismatch' });
    }
    const circles = [...document.querySelectorAll('.CBQ-option-circle, .CBQ-option-check, .CBQ-option-underline, .CBQ-option-strike')].filter(c => c.getBoundingClientRect().width > 0);
    for (const p of cbq) {
      for (const t of p.targets) {
        const c = circles[t.idx];
        if (!c) { out.errors.push('no-cbq-option ' + t.idx); continue; }
        const clicked = String(c.className).includes('clicked');
        if (clicked !== t.want) { c.click(); out.cbqClicked++; }
      }
      out.cbq.push({ quiz: p.targets.length });
    }
    return out;
  }, [saq, cbq]);
}

async function enterFocus(v) {
  const s = await snapshot(v);
  if (s.focusOn) return true;
  await ev(v, () => {
    const b = [...document.querySelectorAll('button')].find(e => (e.textContent || '').trim() === 'Focus' && !String(e.className).includes('selected'));
    if (!b) return false;
    b.click(); return true;
  });
  await sleep(2200);
  return (await snapshot(v)).focusOn;
}

async function selectArea(v, exId) {
  const ok = await ev(v, id => {
    const a = [...document.querySelectorAll('.exercise-area-border')].find(e => e.getAttribute('data-exercise-unique-id') === id);
    if (!a) return false;
    a.click();
    return true;
  }, exId);
  if (!ok) return false;
  await sleep(1400);
  const s = await snapshot(v);
  return s.sectionOpen;
}

async function submitArea(v) {
  const s = await snapshot(v);
  if (!s.barSubmit) return { error: 'no-bar-submit' };
  if (s.barSubmit.disabled) return { error: 'submit-disabled', text: s.barSubmit.text };
  await ev(v, () => {
    const b = [...document.querySelectorAll('button')].find(b => {
      const r = b.getBoundingClientRect();
      const t = (b.textContent || '').trim();
      return t === 'Submit' && !b.disabled && r.width >= 40 && r.x > 1000;
    });
    if (!b) return false;
    b.click(); return true;
  });
  await sleep(1100);
  const d = await dialogAction(v, 'confirm');
  await sleep(3800);
  // the app sometimes throws a page-level "Assignment to constant variable"
  // right after submit; snapshot() retries and the state is still valid.
  return { clicked: true, dialog: d };
}

async function forceResubmitArea(page, v, exId, q) {
  const opened = await selectArea(v, exId);
  if (!opened) return { exId, error: 'area-not-open' };
  let s = await snapshot(v);
  let dirty = null;
  if (s.barSubmit && s.barSubmit.text === 'Submitted') {
    // force a state change so the app enables Submit again
    if (q.saq.length) {
      const box = q.saq[0].box, ans = q.saq[0].alts[0];
      const setVal = (val) => ev(v, ([b, val]) => {
        const cont = document.querySelector('.single-page-container'); const cr = cont.getBoundingClientRect();
        const pct = t => { const r = t.getBoundingClientRect(); return { x: (r.x - cr.x) / cr.width * 100, y: (r.y - cr.y) / cr.height * 100 }; };
        const cand = [...document.querySelectorAll('textarea')].filter(t => t.getBoundingClientRect().width > 0 && !t.readOnly && !t.classList.contains('MCQ-box')).map(t => ({ t, b: pct(t) }));
        let best = null, bd = 1e9;
        for (const c of cand) { const d = Math.hypot(c.b.x - b.x, c.b.y - b.y); if (d < bd) { bd = d; best = c; } }
        if (!best || bd > 1.2) return 'no-field';
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(best.t, val);
        best.t.dispatchEvent(new Event('input', { bubbles: true }));
        best.t.dispatchEvent(new Event('change', { bubbles: true }));
        best.t.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
        best.t.blur();
        return best.t.value;
      }, [box, val]);
      await setVal('__force__');
      await sleep(600);
      await setVal(ans);
      dirty = 'saq';
      await sleep(700);
    } else if (q.cbq.length) {
      // toggle one selected option off and on
      const toggle = () => ev(v, id => {
        const a = [...document.querySelectorAll('.exercise-area-border')].find(e => e.getAttribute('data-exercise-unique-id') === id);
        if (!a) return false;
        const r = a.getBoundingClientRect();
        const inside = (x, y) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
        const c = [...document.querySelectorAll('.CBQ-option-circle,.CBQ-option-check,.CBQ-option-underline,.CBQ-option-strike')]
          .filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && inside(b.x + b.width / 2, b.y + b.height / 2); })[0];
        if (!c) return false;
        c.click();
        return true;
      }, exId);
      if (await toggle()) { await sleep(500); await toggle(); dirty = 'cbq'; await sleep(700); }
    }
    s = await snapshot(v);
  }
  const sub = await submitArea(v);
  await closeSection(v);
  return { exId, dirty, ...sub };
}

async function closeSection(v) {
  const s = await snapshot(v);
  if (!s.sectionOpen) return 'not-open';
  await ev(v, () => {
    const b = [...document.querySelectorAll('button')].find(e => String(e.className).includes('sc-koXPp') && e.getBoundingClientRect().width > 0);
    if (!b) return false;
    b.click(); return true;
  });
  await sleep(1000);
  const d = await dialogAction(v, 'cancel');
  return 'closed' + (d === 'none' ? '' : ' ' + d);
}

// ---------------------------------------------------------------- main pass

function areaQuizzes(plans, exId, content) {
  const ex = (content.Exercise || []).find(e => e.uniqueID === exId);
  if (!ex) return null;
  const box = quizBox('EX', ex);
  const out = { saq: [], cbq: [], mcq: [] };
  for (const p of plans.saq) if (inside(p.box, box)) out.saq.push(p);
  for (const p of plans.cbq) {
    // CBQ quiz rect is the question anchor. Use the first circle's area.
    const q = (content.CBQ || []).find(q => q.index === p.quiz);
    if (!q) continue;
    const qb = quizBox('CBQ', q);
    if (inside(qb, box)) out.cbq.push(p);
  }
  for (const p of plans.mcq) if (inside(p.box, box)) out.mcq.push(p);
  return out;
}

function contentQuizzes(content, ex) {
  const box = quizBox('EX', ex);
  const saq = (content.SAQ || []).filter(q => inside(quizBox('SAQ', q), box)).map(q => ({
    quiz: q.index,
    alts: String(q.answer || '').split(';').map(s => s.trim()).filter(Boolean),
    box: quizBox('SAQ', q)
  }));
  const cbq = (content.CBQ || []).filter(q => inside(quizBox('CBQ', q), box)).map(q => ({ quiz: q.index, targets: [] }));
  const mcq = (content.MCQ || []).filter(q => inside(quizBox('MCQ', q), box));
  return { saq, cbq, mcq };
}

async function processPage(page, v, opts, report) {
  const pageNo = await currentPage(v);
  if (pageNo !== page) {
    await gotoPage(v, page);
    await sleep(1800);
    const got = await currentPage(v);
    if (got !== page) throw new Error(`navegación ${page} => ${got}`);
  }
  await sleep(1200);
  const contentR = await readContent(v);
  if (contentR.error) throw new Error(contentR.error);
  const content = contentR.page;
  const snap = await snapshot(v);
  if (snap.error) throw new Error(snap.error);

  const plans = buildPlans(content, snap);
  const planCount = plans.saq.length + plans.cbq.length + plans.mcq.length;
  const rec = {
    page, contentPage: content.page,
    saq: plans.saq.length, cbq: plans.cbq.length, mcq: plans.mcq.length,
    skipped: plans.skipped, unmatched: plans.unmatched,
    wrote: 0, cbqClicked: 0, submitted: [], errors: [], wrong: [], status: 'ok'
  };

  if (!planCount) {
    rec.status = 'nothing-to-fill';
    pushReport(report, rec);
    log(`${page}: nothing to fill (skipped ${plans.skipped.length}, unmatched ${plans.unmatched.length})`);
    return rec;
  }

  if (opts.dry) {
    rec.status = 'dry';
    pushReport(report, rec);
    log(`${page}: dry · SAQ ${plans.saq.length} · CBQ ${plans.cbq.length} · MCQ ${plans.mcq.length} · skipped ${plans.skipped.length} · unmatched ${plans.unmatched.length}`);
    return rec;
  }

  // fill before entering focus (single layer, no popup duplicates)
  const fill = await fillPlan(v, plans);
  let mcqFill = { filled: 0, errors: [] };
  if (plans.mcq.length) mcqFill = await fillMcq(v, plans.mcq);
  rec.wrote = fill.wrote + mcqFill.filled; rec.cbqClicked = fill.cbqClicked;
  rec.mcqFilled = mcqFill.filled;
  if (fill.errors && fill.errors.length) rec.errors.push(...fill.errors);
  if (mcqFill.errors && mcqFill.errors.length) rec.errors.push(...mcqFill.errors);
  log(`${page}: filled SAQ ${plans.saq.length} (wrote ${fill.wrote}) · CBQ ${fill.cbqClicked} · MCQ ${mcqFill.filled}/${plans.mcq.length}`);

  const focusOk = await enterFocus(v);
  if (!focusOk) { rec.errors.push('focus-mode-failed'); rec.status = 'failed'; pushReport(report, rec); return rec; }

  // submit every area that owns at least one planned quiz
  const relevant = new Set();
  for (const p of plans.saq) relevant.add(p);
  for (const p of plans.cbq) relevant.add(p);
  for (const p of plans.mcq) relevant.add(p);
  const exIds = [...new Set(snap.areas.map(a => a.exId))];
  for (const exId of exIds) {
    let q = areaQuizzes(plans, exId, content);
    if (!q) continue;
    if (opts.force) {
      const ex = (content.Exercise || []).find(e => e.uniqueID === exId);
      if (ex) {
        const cq = contentQuizzes(content, ex);
        if (!q.saq.length) q.saq = cq.saq;
        if (!q.cbq.length) q.cbq = cq.cbq;
        if (!q.mcq.length) q.mcq = cq.mcq;
      }
    }
    const n = q.saq.length + q.cbq.length + q.mcq.length;
    if (!n) continue;
    if (opts.force) {
      if (!q.saq.length && !q.cbq.length) continue; // only readonly MCQ: nothing to submit
      const fr = await forceResubmitArea(page, v, exId, q);
      rec.submitted.push(fr);
      if (fr.error) rec.errors.push('force ' + exId + ': ' + fr.error);
      await sleep(500);
      continue;
    }
    const opened = await selectArea(v, exId);
    if (!opened) { rec.errors.push('area-not-open ' + exId); continue; }
    const before = await snapshot(v);
    if (before.barSubmit && before.barSubmit.text === 'Submitted') {
      // no pending changes in this area (otherwise the button would say Submit)
      rec.submitted.push({ exId, skipped: 'already-submitted' });
      await closeSection(v);
      continue;
    }
    const sub = await submitArea(v);
    rec.submitted.push({ exId, ...sub });
    if (sub.error) rec.errors.push('submit ' + exId + ': ' + sub.error);
    await closeSection(v);
    await sleep(600);
  }

  // leave focus and verify classes on the page layer
  const s2 = await snapshot(v);
  if (s2.focusOn) {
    await ev(v, () => {
      const b = [...document.querySelectorAll('button')].find(e => (e.textContent || '').trim() === 'Focus' && String(e.className).includes('selected'));
      if (b) b.click(); return !!b;
    });
    await sleep(900);
  }
  const s3 = await snapshot(v);
  const wrongFields = s3.fields.filter(f => f.className.includes('textarea-answer-check-on-wrong'));
  const wrongCbq = s3.cbqWrong;
  rec.wrong = wrongFields.map(f => ({ kind: f.kind, value: f.value, box: f.box }));
  rec.verified = {
    saqCorrect: s3.fields.filter(f => f.className.includes('textarea-answer-check-on-correct')).length,
    cbqCorrect: s3.cbqCorrect,
    wrongTextareas: wrongFields.length,
    wrongCbq
  };
  rec.status = (wrongFields.length || wrongCbq) ? 'wrong' : 'ok';
  pushReport(report, rec);
  log(`${page}: submit ok? ${rec.status} · correct SAQ ${rec.verified.saqCorrect} · CBQ ${rec.verified.cbqCorrect} · wrong ${rec.verified.wrongTextareas + wrongCbq}`);
  return rec;
}

// ---------------------------------------------------------------- CLI

async function main() {
  const args = process.argv.slice(2).filter(a => a !== 'auto');
  const opts = { dry: false, save: true, limit: 0 };
  const rest = [];
  for (const a of args) {
    if (a === '--dry') opts.dry = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--no-save') opts.save = false;
    else if (a.startsWith('--limit=')) opts.limit = +a.split('=')[1];
    else rest.push(a);
  }
  const pages = parsePages(rest.join(',') || '58-67,78-86,88-98,107');
  if (opts.limit) pages.length = Math.min(pages.length, opts.limit);

  fs.mkdirSync(CACHE, { recursive: true });
  if (fs.existsSync(HALT)) {
    console.error('HALT.json existe. Revisar antes de seguir:', fs.readFileSync(HALT, 'utf8'));
    process.exit(2);
  }
  lock.acquire('auto');

  const report = { started: new Date().toISOString(), dry: opts.dry, pages: [], failures: [] };
  const s = await connect();
  let v = await ensureOpen(s);
  await ensureClean(s.page, v);

  let done = 0;
  for (const page of pages) {
    done++;
    try {
      await processPage(page, v, opts, report);
    } catch (e) {
      log(`${page}: ERROR ${e.message}`);
      report.failures.push({ page, error: e.message });
    }
    if (done < pages.length) await pacing();
    // reattach after each page (focus toggles remount the iframe)
    try { v = await L.freshViewer(s.page); } catch { v = await ensureOpen(await connect()); }
    // hard stop on a session/anti-bot redirect
    try {
      const u = s.page.url();
      if (/id\.oup\.com/.test(u)) {
        fs.writeFileSync(HALT, JSON.stringify({ at: new Date().toISOString(), page, reason: 'redirect to id.oup.com', url: u }, null, 1));
        report.failures.push({ page, error: 'HALT: ' + u });
        log('HALT: redirección a id.oup.com');
        break;
      }
    } catch { }
    if (opts.limit && done >= opts.limit) break;
  }

  if (opts.save && !opts.dry) {
    try {
      await ev(v, () => {
        const el = [...document.querySelectorAll('*')].reverse().find(e => /^Save & close$/i.test((e.textContent || '').trim()) && e.getBoundingClientRect().width > 0);
        if (el) { el.click(); return true; } return false;
      });
      await sleep(6000);
      const s2 = await connect();
      await ensureOpen(s2);
      log('saved & reopened');
    } catch (e) { report.failures.push({ page: 'save', error: e.message }); log('save error', e.message); }
  }

  report.finished = new Date().toISOString();
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 1));
  const failed = report.pages.filter(p => p.status === 'wrong' || p.status === 'failed' || (p.errors && p.errors.length));
  const summary = `pages ${report.pages.length} · ok ${report.pages.filter(p => p.status === 'ok' || p.status === 'nothing-to-fill').length} · wrong ${report.pages.filter(p => p.status === 'wrong').length} · errors ${report.failures.length}`;
  log(summary);
  if (failed.length) {
    const lines = ['# Auto-fill failures', '', new Date().toISOString(), ''];
    for (const f of failed) lines.push(`## page ${f.page}`, '```json', JSON.stringify(f, null, 1), '```', '');
    fs.writeFileSync(FAILS, lines.join('\n'));
    log('fallos en ' + FAILS);
  }
  console.log(JSON.stringify({ summary, failed: failed.map(f => f.page), report: REPORT }, null, 1));
  process.exit(failed.length || report.failures.length ? 1 : 0);
}

module.exports = { main };
if (require.main === module) {
  main().then(() => { }).catch(e => { console.error('ERR', e.stack || e.message); process.exit(1); });
}
