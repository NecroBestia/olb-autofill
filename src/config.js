// Configuración portable. El archivo olb.config.json es local y no se comparte.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'olb.config.json');

const DEFAULTS = {
  cdpUrl: 'http://127.0.0.1:9222',
  bid: 'OUPISBE',
  account: {
    userId: '',
    organizationIds: [],
    groupIds: [],
    productId: ''
  },
  backfillTokenFile: 'cache/token.txt'
};

function merge(base, over) {
  if (!over || typeof over !== 'object') return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(base[k] || {}, v) : v;
  }
  return out;
}

function load() {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { }
  const cfg = merge(DEFAULTS, file);
  if (process.env.OLB_CDP_URL) cfg.cdpUrl = process.env.OLB_CDP_URL;
  if (process.env.OLB_BID) cfg.bid = process.env.OLB_BID;
  if (process.env.OLB_USER_ID) cfg.account.userId = process.env.OLB_USER_ID;
  if (process.env.OLB_ORG_IDS) cfg.account.organizationIds = process.env.OLB_ORG_IDS.split(',').map(s => s.trim()).filter(Boolean);
  if (process.env.OLB_GROUP_IDS) cfg.account.groupIds = process.env.OLB_GROUP_IDS.split(',').map(s => s.trim()).filter(Boolean);
  if (process.env.OLB_PRODUCT_ID) cfg.account.productId = process.env.OLB_PRODUCT_ID;
  return cfg;
}

function save(cfg) {
  fs.writeFileSync(FILE, JSON.stringify(cfg, null, 2) + '\n');
}

function ensure() {
  if (!fs.existsSync(FILE)) save(DEFAULTS);
  return load();
}

module.exports = { ROOT, FILE, DEFAULTS, load, save, ensure };
