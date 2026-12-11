const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, '..', 'cache', 'vtt');

function index() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter(f => f.endsWith('.vtt')).map(f => ({
    file: f,
    bytes: fs.statSync(path.join(DIR, f)).size,
    hasCues: fs.readFileSync(path.join(DIR, f), 'utf8').includes('-->')
  }));
}

function clean(text) {
  return text.split(/\r?\n/).filter(l => l && !l.includes('-->') && !/^WEBVTT/.test(l))
    .join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function lookup(needle) {
  const files = index().filter(f => f.file.toLowerCase().includes(String(needle).toLowerCase()));
  if (!files.length) return null;
  return files.map(f => ({ file: f.file, text: clean(fs.readFileSync(path.join(DIR, f.file), 'utf8')) }));
}

module.exports = { index, lookup, clean, DIR };
