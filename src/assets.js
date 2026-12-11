// Captura pasiva de subtítulos .vtt mientras el usuario navega/reproduce.
// No descarga nada del CDN por su cuenta: hereda las respuestas del propio reproductor.
const fs = require('fs');
const path = require('path');
const config = require('./config');

function safeName(url) {
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname.split('/').pop() || 'sub.vtt').replace(/[^\w.\-]+/g, '_');
  } catch {
    return 'sub-' + Date.now() + '.vtt';
  }
}

async function captureVtt(s, seconds = 300) {
  const dir = path.join(config.ROOT, 'cache', 'vtt');
  fs.mkdirSync(dir, { recursive: true });

  const seen = new Set();
  let saved = 0;
  let stop = false;

  const onResponse = async (res) => {
    const url = res.url();
    if (!/\.vtt(\?|$)/i.test(url)) return;
    const name = safeName(url);
    if (seen.has(name)) return;
    seen.add(name);
    try {
      const body = await res.text();
      if (!/WEBVTT/.test(body)) return;
      const file = path.join(dir, name);
      fs.writeFileSync(file, body);
      saved++;
      console.log(`[+] ${name}`);
    } catch (e) {
      console.log(`[!] ${name}: ${e.message}`);
    }
  };

  s.page.on('response', onResponse);
  process.once('SIGINT', () => { stop = true; });

  console.log(`capturando .vtt durante ${seconds}s.`);
  console.log('En el navegador: abre páginas con audio y pulsa play. Se guardan en cache/vtt.');
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline && !stop) {
    await new Promise(r => setTimeout(r, 500));
  }

  s.page.off('response', onResponse);
  console.log(`\n${saved} subtítulo(s) nuevos en ${dir}`);
  return saved;
}

module.exports = { captureVtt };
