// Resuelve playwright-core en cualquier máquina, sin rutas absolutas.
// Orden: OLB_PLAYWRIGHT (ruta al index.js) -> dependencia del proyecto/global.
let cached = null;

function load() {
  if (cached) return cached;
  const tries = [];
  if (process.env.OLB_PLAYWRIGHT) tries.push(process.env.OLB_PLAYWRIGHT);
  tries.push('playwright-core');

  const errs = [];
  for (const t of tries) {
    try { cached = require(t); return cached; }
    catch (e) { errs.push(`  ${t}: ${e.code || e.message}`); }
  }
  throw new Error(
    'No se encontró playwright-core.\n' +
    'Ejecuta "npm install" en la carpeta del proyecto o define OLB_PLAYWRIGHT con la ruta a su index.js.\n' +
    errs.join('\n')
  );
}

try {
  module.exports = { chromium: load().chromium };
} catch {
  // Permite que "olb doctor" informe el problema en vez de morir al importar.
  Object.defineProperty(module.exports, 'chromium', { get: load });
}
module.exports.load = load;
