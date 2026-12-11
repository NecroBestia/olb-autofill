// Validates the My Progress CSV: no exercise/unit may show a percentage > 100.
// Usage: node src/check-progress.js [ruta.csv]
// Exit 0 if the CSV is clean; 1 if any Score/Completion is over 100%.
const fs = require('fs');
const path = require('path');

const file = process.argv[2] || path.join(__dirname, '..', 'cache', 'progress.csv');
if (!fs.existsSync(file)) {
  console.error('No existe el CSV:', file);
  process.exit(2);
}

const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim());
const hi = lines.findIndex(l => /^Unit,Lesson,Activity,Completion,Score\s*$/.test(l.trim()));
if (hi < 0) {
  console.error('Cabecera Unit,Lesson,Activity,Completion,Score no encontrada');
  process.exit(2);
}

const pct = s => {
  const t = String(s || '').trim();
  return t.endsWith('%') ? parseFloat(t) : null;
};

const rows = [];
for (const line of lines.slice(hi + 1)) {
  const [unit, lesson, activity, completion, score] = line.split(',');
  rows.push({ unit, lesson, activity, completion, score });
}

const violations = [];
for (const r of rows) {
  const c = pct(r.completion);
  const s = pct(r.score);
  if (c !== null && c > 100) violations.push({ ...r, field: 'Completion', value: c });
  if (s !== null && s > 100) violations.push({ ...r, field: 'Score', value: s });
}

const total = rows.find(r => r.unit === 'Total');
const units = rows.filter(r => !r.lesson && !r.activity && r.unit !== 'Total');
const activities = rows.filter(r => r.lesson && r.activity);
const below = activities.filter(r => pct(r.score) !== null && pct(r.score) < 100);

console.log(`CSV: ${file}`);
console.log(`Total: ${total ? (total.completion || '').trim() + ' / ' + (total.score || '').trim() : 'n/a'}`);
console.log(`Unidades: ${units.length} · actividades: ${activities.length}`);
console.log(`Violaciones >100%: ${violations.length}`);

if (violations.length) {
  for (const v of violations) {
    console.log(`  ${v.unit} · ${v.lesson || '(unidad)'} · ${v.activity || '(lección)'} · ${v.field}=${v.value}%`);
  }
  process.exit(1);
}

if (below.length) {
  console.log(`Actividades con score <100% (no violan la regla): ${below.length}`);
  for (const b of below) {
    console.log(`  ${b.unit} · ${b.lesson} · ${b.activity} · ${String(b.score).trim()}`);
  }
}
console.log('OK: ningún ejercicio supera el 100%.');
