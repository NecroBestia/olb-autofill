// Descubre los ids de cuenta desde la propia sesión del visor.
// Estrategia 1: buscar en viewerParams / localStorage / sessionStorage / store de React.
// Estrategia 2 (sniff): capturar la próxima petición real del visor y leer sus ids.
const fs = require('fs');
const path = require('path');
const cfgMod = require('./config');
const { connect, ensureOpen, sleep } = require('./cdp');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /(user|org|group|product|tenant|school|account|learner|member)/i;

function flat(v, out, prefix, depth) {
  if (depth > 6 || v == null) return;
  if (typeof v === 'string') {
    if (UUID.test(v)) out.push({ path: prefix, value: v });
    return;
  }
  if (typeof v !== 'object') return;
  if (Array.isArray(v)) {
    v.forEach((x, i) => flat(x, out, `${prefix}[${i}]`, depth + 1));
    return;
  }
  for (const [k, x] of Object.entries(v)) flat(x, out, prefix ? `${prefix}.${k}` : k, depth + 1);
}

function collect(v) {
  return v.evaluate(() => {
    const out = [];
    const seen = new Set();
    const push = (path, value) => {
      const k = path + '=' + value;
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ path, value });
    };
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const walk = (val, path, depth) => {
      if (depth > 6 || val == null) return;
      if (typeof val === 'string') { if (UUID.test(val)) push(path, val); return; }
      if (typeof val !== 'object') return;
      if (Array.isArray(val)) { val.forEach((x, i) => walk(x, path + '[' + i + ']', depth + 1)); return; }
      for (const k of Object.keys(val)) walk(val[k], path ? path + '.' + k : k, depth + 1);
    };

    try { walk(window.viewerParams || {}, 'viewerParams', 0); } catch { }

    for (const store of [localStorage, sessionStorage]) {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        const raw = store.getItem(k);
        if (!raw) continue;
        if (UUID.test(raw)) { push(k, raw); continue; }
        if (/^[\[{]/.test(raw) && raw.length < 200000) {
          try { walk(JSON.parse(raw), k, 0); } catch { }
        }
      }
    }

    // store de React (mismo camino que usa el relleno)
    try {
      const el = document.querySelector('.single-page-container') || document.body;
      const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      let f = fk ? el[fk] : null, st = null;
      while (f) {
        const p = f.memoizedProps;
        if (p && p.store && typeof p.store.getState === 'function') { st = p.store.getState(); break; }
        f = f.return;
      }
      if (st) walk(st, 'store', 0);
    } catch { }

    return out;
  });
}

function score(path) {
  const p = path.toLowerCase();
  let s = 0;
  if (/user.*id|userid/.test(p)) s += 5;
  if (/organization|org.*id|orgid/.test(p)) s += 4;
  if (/group.*id|groupid/.test(p)) s += 4;
  if (/product.*id|productid/.test(p)) s += 3;
  if (/tenant|school/.test(p)) s -= 1;
  return s;
}

function classify(hits) {
  const by = { user: [], org: [], group: [], product: [] };
  for (const h of hits) {
    const p = h.path.toLowerCase();
    if (/organization|org/.test(p)) by.org.push(h);
    else if (/group/.test(p)) by.group.push(h);
    else if (/product/.test(p)) by.product.push(h);
    else if (/user|learner|member|account/.test(p)) by.user.push(h);
  }
  const uniq = arr => [...new Set(arr.map(x => x.value))];
  return {
    userId: uniq(by.user)[0] || '',
    organizationIds: uniq(by.org),
    groupIds: uniq(by.group),
    productId: uniq(by.product)[0] || ''
  };
}

async function discover(ctx, opts = {}) {
  const v = ctx.viewer;
  const hits = await collect(v);
  hits.sort((a, b) => score(b.path) - score(a.path) || a.path.localeCompare(b.path));

  console.log(`candidatos: ${hits.length}`);
  for (const h of hits.slice(0, 40)) console.log(`  ${h.path} = ${h.value}`);

  const found = classify(hits);
  console.log('');
  console.log('propuesta:');
  console.log('  userId:          ' + (found.userId || '(no encontrado)'));
  console.log('  organizationIds: ' + (found.organizationIds.join(', ') || '(no encontrado)'));
  console.log('  groupIds:        ' + (found.groupIds.join(', ') || '(no encontrado)'));
  console.log('  productId:       ' + (found.productId || '(no encontrado)'));

  const complete = found.userId && found.organizationIds.length && found.groupIds.length && found.productId;
  if (opts.write && complete) {
    const cfg = cfgMod.load();
    cfg.account = { ...cfg.account, ...found };
    cfgMod.save(cfg);
    console.log(`\nescrito en ${cfgMod.FILE}`);
  } else if (opts.write) {
    console.log('\nincompleto: no se escribió nada. Usa "olb sniff --write" y pulsa Submit en un ejercicio.');
    return 1;
  }
  return complete ? 0 : 1;
}

function extractIds(text, bucket) {
  let json;
  try { json = JSON.parse(text); } catch { return; }
  const out = [];
  flat(json, out, '', 0);
  for (const h of out) {
    const p = h.path.toLowerCase();
    if (/user(id)?$/.test(p) || /userid/.test(p)) bucket.userId = bucket.userId || h.value;
    if (/organizationids?$/.test(p) || /orgid/.test(p)) bucket.organizationIds.push(h.value);
    if (/groupids?$/.test(p) || /groupid/.test(p)) bucket.groupIds.push(h.value);
    if (/productid$/.test(p)) bucket.productId = bucket.productId || h.value;
  }
}

async function sniff(ctx, opts = {}) {
  const v = ctx.viewer;
  await v.evaluate(() => {
    if (window.__olbSniff) return;
    window.__olbSniff = [];
    const interesting = u => /learning-record|activity-data|auth\/v1\/token/i.test(u);
    const add = rec => { try { window.__olbSniff.push(rec); } catch { } };

    const of = window.fetch;
    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const res = await of.apply(this, arguments);
      if (interesting(url)) {
        let body = null;
        try { body = init && init.body ? String(init.body).slice(0, 20000) : null; } catch { }
        let headers = null;
        try { headers = init && init.headers ? JSON.parse(JSON.stringify(init.headers)) : null; } catch { }
        let response = null;
        if (/auth\/v1\/token/i.test(url)) {
          try { response = await res.clone().text(); } catch { }
        }
        add({ kind: 'fetch', url, method: (init && init.method) || 'GET', status: res.status, body, headers, response, at: Date.now() });
      }
      return res;
    };

    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__olb = { method, url: String(url) };
      return open.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      this.addEventListener('load', () => {
        if (this.__olb && interesting(this.__olb.url)) {
          add({
            kind: 'xhr', url: this.__olb.url, method: this.__olb.method, status: this.status,
            body: typeof body === 'string' ? body.slice(0, 20000) : null,
            headers: null, response: null, at: Date.now()
          });
        }
      });
      return send.apply(this, arguments);
    };
  });

  const seconds = opts.seconds || 180;
  console.log(`escuchando ${seconds}s. En el navegador, entra al libro y pulsa Submit en cualquier ejercicio.`);
  console.log('(o guarda con Save & close para capturar también activity-data)');

  const seen = new Set();
  const bucket = { userId: '', organizationIds: [], groupIds: [], productId: '', token: '' };
  const deadline = Date.now() + seconds * 1000;
  let stop = false;
  process.once('SIGINT', () => { stop = true; });

  while (Date.now() < deadline && !stop) {
    await sleep(1000);
    let recs;
    try { recs = await v.evaluate(() => window.__olbSniff || []); } catch { continue; }
    for (const r of recs) {
      const key = r.at + r.url;
      if (seen.has(key)) continue;
      seen.add(key);
      console.log(`\n[${r.kind}] ${r.method} ${r.url} -> ${r.status}`);
      if (r.body) {
        console.log('  body: ' + r.body.slice(0, 400));
        extractIds(r.body, bucket);
        try {
          const h = typeof r.headers === 'object' ? (r.headers['x-mw-access-token'] || r.headers['X-Mw-Access-Token']) : null;
          if (h) bucket.token = h;
        } catch { }
      }
      if (r.response) {
        try {
          const j = JSON.parse(r.response);
          if (j.accessToken) { bucket.token = j.accessToken; console.log('  accessToken capturado'); }
        } catch { }
      }
    }
  }

  if (bucket.organizationIds.length) bucket.organizationIds = [...new Set(bucket.organizationIds)];
  if (bucket.groupIds.length) bucket.groupIds = [...new Set(bucket.groupIds)];

  const complete = bucket.userId && bucket.organizationIds.length && bucket.groupIds.length && bucket.productId;
  console.log('');
  console.log('capturado: ' + JSON.stringify({
    userId: bucket.userId || null,
    organizationIds: bucket.organizationIds,
    groupIds: bucket.groupIds,
    productId: bucket.productId || null,
    token: bucket.token ? '(sí)' : null
  }));

  if (opts.write && complete) {
    const cfg = cfgMod.load();
    cfg.account = {
      userId: bucket.userId,
      organizationIds: bucket.organizationIds,
      groupIds: bucket.groupIds,
      productId: bucket.productId
    };
    cfgMod.save(cfg);
    if (bucket.token) {
      const file = path.join(cfgMod.ROOT, cfg.backfillTokenFile || 'cache/token.txt');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bucket.token + '\n');
      console.log('token -> ' + file);
    }
    console.log('escrito en ' + cfgMod.FILE);
  } else if (opts.write) {
    console.log('captura incompleta: no se escribió nada.');
    return 1;
  }
  return complete ? 0 : 1;
}

module.exports = { discover, sniff, classify };
