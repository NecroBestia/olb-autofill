// Lock de ejecución: evita que dos agentes/procesos manejen el mismo libro a la vez.
const fs = require('fs');
const path = require('path');
const os = require('os');
const config = require('./config');

const FILE = path.join(config.ROOT, 'cache', 'olb.lock');
let held = false;

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }
}

function readLock() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; }
}

function acquire(name = 'olb') {
  if (process.env.OLB_LOCK_HELD) return { held: false, inherited: true };
  fs.mkdirSync(path.dirname(FILE), { recursive: true });

  for (let i = 0; i < 2; i++) {
    try {
      const fd = fs.openSync(FILE, 'wx');
      fs.writeSync(fd, JSON.stringify({
        pid: process.pid, host: os.hostname(), name, at: new Date().toISOString()
      }) + '\n');
      fs.closeSync(fd);
      held = true;
      process.once('exit', release);
      return { held: true };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const info = readLock();
      if (info && info.pid && info.pid !== process.pid && info.host === os.hostname() && alive(info.pid)) {
        const err = new Error(
          `ya hay otra ejecución en curso (pid ${info.pid}, "${info.name}", desde ${info.at}).\n` +
          `Si estás seguro de que no corre, borra ${FILE}.`);
        err.exitCode = 3;
        throw err;
      }
      try { fs.unlinkSync(FILE); } catch { }
    }
  }

  const err = new Error('no se pudo adquirir ' + FILE);
  err.exitCode = 3;
  throw err;
}

function release() {
  if (!held) return;
  held = false;
  const info = readLock();
  if (info && info.pid === process.pid) {
    try { fs.unlinkSync(FILE); } catch { }
  }
}

module.exports = { FILE, acquire, release };
