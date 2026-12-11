// Render de una imagen anotada para inspección visual.
// Por defecto usa el propio visor (sin depender de cache/pages).
const fs = require('fs');
const path = require('path');
const config = require('./config');

async function liveScreenshot(frame, img) {
  const handle = await frame.evaluateHandle(r => {
    const els = [...document.querySelectorAll('img')].filter(i => i.naturalWidth > 500 && i.src.includes('/img/'));
    const best = els.find(e => {
      const b = e.getBoundingClientRect();
      return Math.abs(b.x - r.x) < 3 && Math.abs(b.y - r.y) < 3 && Math.abs(b.width - r.w) < 3;
    }) || els[0];
    return best || null;
  }, img);
  const el = handle.asElement();
  if (!el) return null;
  let buf;
  try { buf = await el.screenshot({ type: 'png', scale: 'css' }); }
  catch { buf = await el.screenshot({ type: 'png' }); }
  await handle.dispose();
  return buf;
}

function fileFromCache(pageNo) {
  const dir = path.join(config.ROOT, 'cache', 'pages');
  for (const ext of ['jpg', 'jpeg', 'png']) {
    const f = path.join(dir, String(pageNo + 1).padStart(4, '0') + '.' + ext);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

async function render(ctx, pageNo, widgets, img, opts = {}) {
  if (!img) throw new Error('sin rect de imagen');
  const out = opts.out || path.join(config.ROOT, 'cache', `annot-${pageNo}.png`);
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const color = { SAQ: '#e00', MCQ: '#0a0', WOQ: '#00c' };
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  let dataUri = null;
  let width = img.w;
  let height = img.h;
  if (opts.frame) {
    try {
      const buf = await liveScreenshot(opts.frame, img);
      if (buf) dataUri = 'data:image/png;base64,' + buf.toString('base64');
    } catch { }
  }
  if (!dataUri) {
    const f = fileFromCache(pageNo);
    if (!f) throw new Error('no se pudo capturar la página (ni hay imagen en cache/pages)');
    dataUri = 'data:image/' + (f.endsWith('.png') ? 'png' : 'jpeg') + ';base64,' + fs.readFileSync(f).toString('base64');
    width = img.nw;
    height = img.nh;
  }

  // caja relativa a la imagen, en píxeles CSS
  const scale = width / img.w;
  const boxes = widgets.map(w => {
    const x = (w.x - img.x) * scale;
    const y = (w.y - img.y) * scale;
    const ww = Math.max(w.w * scale, 12);
    const hh = Math.max(w.h * scale, 12);
    const label = w.key + (w.value ? '=' + esc(String(w.value).slice(0, 34)) : '');
    return `<div class="b" style="left:${x.toFixed(0)}px;top:${y.toFixed(0)}px;width:${ww.toFixed(0)}px;height:${hh.toFixed(0)}px;border-color:${color[w.kind] || '#999'}"><span style="color:${color[w.kind] || '#999'}">${label}</span></div>`;
  }).join('');

  const html = `<html><head><meta charset="utf-8"></head><body style="margin:0;background:#fff">
<style>
  #wrap{position:relative;display:inline-block;line-height:0}
  #wrap img{display:block;width:${width}px}
  .b{position:absolute;border:2px solid;box-sizing:border-box;background:rgba(255,255,0,.16)}
  .b span{position:absolute;top:-2px;left:0;font:bold 14px monospace;background:#fff;padding:0 1px;white-space:nowrap;z-index:9}
</style>
<div id="wrap"><img src="${dataUri}">${boxes}</div></body></html>`;

  const p2 = await ctx.newPage();
  try {
    await p2.setViewportSize({ width: Math.ceil(width), height: Math.min(Math.ceil(height), 1600) });
    await p2.setContent(html, { waitUntil: 'load' });
    await p2.waitForTimeout(200);
    await p2.screenshot({ path: out, fullPage: true });
  } finally {
    await p2.close();
  }
  return out;
}

module.exports = { render };
