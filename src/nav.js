const { sleep } = require('./cdp');
const pacing = () => sleep(2500 + Math.random() * 2500);

async function currentPage(v) {
  return +(await v.evaluate(() => ((document.body.innerText.match(/(\d+) of \d+/) || [0, 0])[1])));
}

async function dismissModal(v) {
  await v.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(x => /^ok$/i.test((x.textContent || '').trim()));
    if (b) b.click();
  });
}

async function openToc(v) {
  await v.evaluate(() => {
    const el = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') || x.textContent || '').includes('Go to page'));
    if (el) el.click();
  });
  await sleep(700);
}

async function closeToc(v) {
  const open = await v.evaluate(() => [...document.querySelectorAll('.toc-list')].some(e => e.getBoundingClientRect().width > 0));
  if (open) { await openToc(v); await sleep(500); }
}

async function nextPage(v) {
  await v.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.querySelector('img[alt="Next page"]'));
    if (b) b.click();
    else {
      const bs = [...document.querySelectorAll('button')].map(x => ({ x, r: x.getBoundingClientRect() }))
        .filter(o => Math.round(o.r.width) === 55).sort((a, b) => a.r.x - b.r.x);
      bs[bs.length - 1]?.x.click();
    }
  });
}

async function prevPage(v) {
  await v.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.querySelector('img[alt="Prev page"]'));
    if (b) b.click();
    else {
      const bs = [...document.querySelectorAll('button')].map(x => ({ x, r: x.getBoundingClientRect() }))
        .filter(o => Math.round(o.r.width) === 55).sort((a, b) => a.r.x - b.r.x);
      bs[0]?.x.click();
    }
  });
}

async function tocPages(v) {
  return await v.evaluate(() => {
    const el = document.querySelector('.single-page-container') || document.body;
    const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    if (!fk) return null;
    let f = el[fk], store = null;
    while (f) {
      if (f.memoizedProps && f.memoizedProps.store && typeof f.memoizedProps.store.getState === 'function') { store = f.memoizedProps.store; break; }
      f = f.return;
    }
    if (!store) return null;
    const toc = store.getState().bookDataState.toc || [];
    // content page numbers are viewer page + 1
    return toc.map(t => ({ page: +t.Page - 1, title: t.Title, sub: t.SubTitle || '' }));
  });
}

async function gotoPage(v, n) {
  await dismissModal(v);
  let c = await currentPage(v);
  if (c === n) return n;
  if (c === n - 1) { await nextPage(v); await sleep(1300); if ((await currentPage(v)) === n) return n; }
  if (Math.abs((await currentPage(v)) - n) > 2) {
    const sections = await tocPages(v);
    await openToc(v);
    const target = await v.evaluate(([t, items]) => {
      const els = [...document.querySelectorAll('.toc-list')];
      if (!els.length) return null;
      if (items && items.length === els.length) {
        let best = -1;
        for (let i = 0; i < items.length; i++) if (items[i].page < t - 1 && items[i].page > best) best = i;
        const idx = best >= 0 ? best : 0;
        els[idx].click();
        return items[idx].page;
      }
      // fallback: parse the leading p.N digits (ambiguous for p.81A, but last resort)
      const parsed = els.map(e => { const m = (e.textContent || '').match(/^p\.(\d+)/); return { e, p: m ? +m[1] : null }; }).filter(o => o.p).sort((a, b) => b.p - a.p);
      const pick = parsed.find(o => o.p < t - 1) || parsed[parsed.length - 1];
      if (pick) { pick.e.click(); return pick.p; }
      return null;
    }, [n, sections]);
    await sleep(3000);
    await closeToc(v);
    if (target === null) return await currentPage(v);
  }
  for (let g = 0; g < 60; g++) {
    c = await currentPage(v);
    if (c === n) return n;
    c < n ? await nextPage(v) : await prevPage(v);
    await sleep(700);
  }
  return await currentPage(v);
}

module.exports = { currentPage, gotoPage, pacing, dismissModal, openToc, closeToc, nextPage, prevPage };
