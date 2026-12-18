require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const dbFilePath = path.resolve(
  process.env.SQLITE_FILE || path.join(__dirname, '..', 'database', 'nova.sqlite')
);
fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });

const sqlite = new DatabaseSync(dbFilePath);
sqlite.exec('PRAGMA journal_mode = WAL;');
sqlite.exec('PRAGMA foreign_keys = ON;');

function translateSql(sql) {
  let out = sql;

  // Strip MySQL row locking
  out = out.replace(/\bFOR\s+UPDATE\b/gi, '');

  // INSERT IGNORE -> INSERT OR IGNORE
  out = out.replace(/\bINSERT\s+IGNORE\s+INTO\b/gi, 'INSERT OR IGNORE INTO');

  // CAST(... AS CHAR) -> CAST(... AS TEXT)
  out = out.replace(/\bCAST\s*\(([^)]+?)\s+AS\s+CHAR\)/gi, 'CAST($1 AS TEXT)');

  // UTC_TIMESTAMP() / NOW() -> datetime('now')
  out = out.replace(/\bUTC_TIMESTAMP\s*\(\s*\)/gi, "datetime('now')");
  out = out.replace(/\bNOW\s*\(\s*\)/gi, "datetime('now')");

  // DATE_SUB(expr, INTERVAL N MINUTE) -> datetime(expr, '-N minutes')
  out = out.replace(
    /\bDATE_SUB\s*\(\s*([^,]+?)\s*,\s*INTERVAL\s+(\d+)\s+MINUTE\s*\)/gi,
    "datetime($1, '-$2 minutes')"
  );

  // DATE_ADD(expr, INTERVAL ? MINUTE) -> datetime(expr, printf('%+d minutes', ?))
  out = out.replace(
    /\bDATE_ADD\s*\(\s*([^,]+?)\s*,\s*INTERVAL\s+\?\s+MINUTE\s*\)/gi,
    "datetime($1, printf('%+d minutes', ?))"
  );

  // TIMESTAMPDIFF(SECOND|MINUTE, a, b)
  out = out.replace(
    /\bTIMESTAMPDIFF\s*\(\s*SECOND\s*,\s*([^,]+?)\s*,\s*([^)]+?)\s*\)/gi,
    'CAST((julianday($2) - julianday($1)) * 86400 AS INTEGER)'
  );
  out = out.replace(
    /\bTIMESTAMPDIFF\s*\(\s*MINUTE\s*,\s*([^,]+?)\s*,\s*([^)]+?)\s*\)/gi,
    'CAST((julianday($2) - julianday($1)) * 1440 AS INTEGER)'
  );

  // GREATEST / LEAST -> MAX / MIN (scalar multi-arg in SQLite)
  out = out.replace(/\bGREATEST\s*\(/gi, 'MAX(');
  out = out.replace(/\bLEAST\s*\(/gi, 'MIN(');

  // ON DUPLICATE KEY UPDATE for settings & gateway_b_config
  if (/ON\s+DUPLICATE\s+KEY\s+UPDATE/i.test(out)) {
    if (/\bINTO\s+settings\b/i.test(out)) {
      out = out.replace(
        /ON\s+DUPLICATE\s+KEY\s+UPDATE\s+([\s\S]+)$/i,
        (_, updateClause) =>
          'ON CONFLICT("key") DO UPDATE SET ' + updateClause.replace(/VALUES\(([^)]+)\)/gi, 'excluded.$1')
      );
    } else if (/\bINTO\s+gateway_b_config\b/i.test(out)) {
      out = out.replace(
        /ON\s+DUPLICATE\s+KEY\s+UPDATE\s+([\s\S]+)$/i,
        (_, updateClause) =>
          'ON CONFLICT(id) DO UPDATE SET ' + updateClause.replace(/VALUES\(([^)]+)\)/gi, 'excluded.$1')
      );
    }
  }

  return out;
}

function normalizeParams(params = []) {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

function wrapRunner(conn) {
  return {
    async query(sql, params = []) {
      const stmt = conn.prepare(translateSql(sql));
      return stmt.all(...normalizeParams(params));
    },
    async all(sql, params = []) {
      const stmt = conn.prepare(translateSql(sql));
      return stmt.all(...normalizeParams(params));
    },
    async get(sql, params = []) {
      const stmt = conn.prepare(translateSql(sql));
      return stmt.get(...normalizeParams(params)) || null;
    },
    async run(sql, params = []) {
      const stmt = conn.prepare(translateSql(sql));
      const info = stmt.run(...normalizeParams(params));
      return {
        lastInsertRowid: Number(info.lastInsertRowid || 0),
        changes: Number(info.changes || 0),
      };
    },
  };
}

const runner = wrapRunner(sqlite);

const db = {
  ...runner,
  pool: null,
  async transaction(fn) {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const result = await fn(runner);
      sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        sqlite.exec('ROLLBACK');
      } catch {}
      throw err;
    }
  },
};

const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  plain_password TEXT NOT NULL DEFAULT '',
  referral_code TEXT NOT NULL UNIQUE,
  referred_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  first_deposit_counter INTEGER NOT NULL DEFAULT 0,
  skip_auto_reassign_credits INTEGER NOT NULL DEFAULT 0,
  vip_level TEXT NOT NULL DEFAULT 'VIP0',
  balance REAL NOT NULL DEFAULT 0,
  commission_balance REAL NOT NULL DEFAULT 0,
  total_recharge REAL NOT NULL DEFAULT 0,
  gateway_b_recharge_balance REAL NOT NULL DEFAULT 0,
  total_withdraw REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  source_gateway TEXT NOT NULL DEFAULT 'gateway_a',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  principal_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  price REAL NOT NULL,
  daily_income REAL NOT NULL,
  cycle_days INTEGER NOT NULL,
  total_income REAL NOT NULL,
  is_vip TEXT NOT NULL DEFAULT 'no',
  image_url TEXT NOT NULL,
  badge TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  plan_title TEXT NOT NULL,
  amount REAL NOT NULL,
  daily_income REAL NOT NULL,
  cycle_days INTEGER NOT NULL,
  days_credited INTEGER NOT NULL DEFAULT 0,
  total_credited REAL NOT NULL DEFAULT 0,
  last_credited_date TEXT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  source_gateway TEXT NOT NULL DEFAULT 'gateway_a',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  gateway TEXT NOT NULL DEFAULT 'watchpay',
  mch_order_no TEXT NULL UNIQUE,
  gateway_order_no TEXT NULL,
  utr_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  fee REAL NOT NULL,
  net_amount REAL NOT NULL,
  from_commission REAL NOT NULL DEFAULT 0,
  realname TEXT NOT NULL,
  bank_account TEXT NOT NULL,
  ifsc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bank_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  realname TEXT NOT NULL,
  bank_account TEXT NOT NULL,
  ifsc TEXT NOT NULL,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_user_id INTEGER NULL,
  type TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'all',
  direction TEXT NOT NULL,
  amount REAL NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS checkin_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  min_reward REAL NOT NULL DEFAULT 15,
  max_reward REAL NOT NULL DEFAULT 500,
  fixed_reward REAL NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_used TEXT NOT NULL,
  reward REAL NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS mission_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier_target INTEGER NOT NULL,
  reward REAL NOT NULL,
  claim_date TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, tier_target, claim_date)
);

CREATE TABLE IF NOT EXISTS gateway_b_config (
  id INTEGER PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  split_pct INTEGER NOT NULL DEFAULT 20,
  base_url TEXT NOT NULL DEFAULT '',
  mch_id TEXT NOT NULL DEFAULT '',
  payin_key TEXT NOT NULL DEFAULT '',
  pay_type TEXT NOT NULL DEFAULT '101',
  order_counter INTEGER NOT NULL DEFAULT 0,
  approved_a_count INTEGER NOT NULL DEFAULT 0,
  approved_b_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gateway_b_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  mch_order_no TEXT NOT NULL UNIQUE,
  gateway_order_no TEXT NULL,
  utr_ref TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS settings (
  "key" TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reassignment_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  old_referred_by INTEGER NULL,
  new_referred_by INTEGER NULL,
  deposit_amount REAL NOT NULL DEFAULT 0,
  deposit_id INTEGER NULL,
  source_gateway TEXT NOT NULL DEFAULT 'gateway_a',
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`;

async function seedData() {
  const defaultSettings = {
    min_withdrawal: '150',
    max_withdrawal: '50000',
    withdrawal_fee_pct: '10',
    withdrawal_start_hour: '7',
    withdrawal_end_hour: '18',
    require_plan_for_withdraw: '1',
    min_investment: '295',
    comm_l1_pct: '50',
    comm_l2_pct: '3',
    comm_l3_pct: '2',
    telegram_channel: 'https://t.me/+PFpsBOui5eg2ZTQ0',
    telegram_support: 'https://t.me/gritzo000_milk',
    upi_id: '9234502187@mbkns',
    upi_name: 'Godrej Pay',
    upi_qr_image: '',
    watchpay_enabled: '1',
    watchpay_base_url: 'https://interface.sskking.com',
    watchpay_mch_id: '222887002',
    watchpay_payin_key: '8979d78b437948f18c14628ff1ad5f41',
    watchpay_pay_type: '101',
    site_base_url: '',
    master_upline_phone: '7013893166',
    auto_reassign_enabled: '1',
    auto_reassign_every_n: '5',
    upline_bonus_cap_enabled: '0',
    upline_bonus_cap_amount: '2000',
    announcement_text:
      'Welcome to Godrej! Enjoy daily returns, fast wallet withdrawals, and exclusive partner rewards across all Godrej Smart Home plans. Thank you for choosing Godrej.',
  };

  for (const [k, v] of Object.entries(defaultSettings)) {
    await db.run('INSERT OR IGNORE INTO settings (`key`, value) VALUES (?, ?)', [k, v]);
  }

  const adminRow = await db.get('SELECT COUNT(*) AS cnt FROM admins');
  if ((adminRow?.cnt || 0) === 0) {
    await db.run('INSERT INTO admins (username, password_hash) VALUES (?, ?)', [
      'admin',
      hashPassword('GdrjAdm#2026!xQ9'),
    ]);
  }

  const existingUser = await db.get('SELECT id FROM users WHERE phone = ?', ['7013893166']);
  if (!existingUser) {
    await db.run(
      `INSERT INTO users (id, name, phone, password_hash, plain_password, referral_code, vip_level, balance, total_recharge, total_withdraw)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [1060, 'Godrej Member', '7013893166', hashPassword('123456'), '123456', 'LEYTUP', 'VIP0', 0, 0, 0]
    );
  }

  const planRow = await db.get('SELECT COUNT(*) AS cnt FROM plans');
  if ((planRow?.cnt || 0) === 0) {
    const plans = [
      { id: 42, title: 'Godrej Smart Home Bundle (Featured)', price: 800, daily_income: 5600, cycle_days: 5, total_income: 28000, is_vip: 'no', image_url: '/img/godrej-p1.jpg', badge: 'Recommended', sort_order: 1 },
      { id: 32, title: 'Godrej Eon Double Door Refrigerator', price: 295, daily_income: 277, cycle_days: 55, total_income: 15235, is_vip: 'no', image_url: '/img/godrej-p3.jpg', badge: '', sort_order: 2 },
      { id: 33, title: 'Godrej 5-in-1 Inverter Split AC', price: 580, daily_income: 1420, cycle_days: 30, total_income: 42600, is_vip: 'no', image_url: '/img/godrej-p4.jpg', badge: '', sort_order: 3 },
      { id: 34, title: 'Godrej Eon AI Front-Load Washer', price: 1100, daily_income: 3000, cycle_days: 30, total_income: 90000, is_vip: 'no', image_url: '/img/godrej-p5.jpg', badge: '', sort_order: 4 },
      { id: 35, title: 'Godrej Advantis Smart Door Lock', price: 3000, daily_income: 18000, cycle_days: 15, total_income: 270000, is_vip: 'no', image_url: '/img/godrej-p6.jpg', badge: '', sort_order: 5 },
      { id: 36, title: 'Godrej Qube Smart Mini Cooler', price: 4700, daily_income: 23740, cycle_days: 15, total_income: 356100, is_vip: 'no', image_url: '/img/godrej-p7.jpg', badge: '', sort_order: 6 },
      { id: 38, title: 'Godrej VIP Smart OLED Suite', price: 600, daily_income: 2200, cycle_days: 4, total_income: 8800, is_vip: 'yes', image_url: '/img/godrej-p8.jpg', badge: 'VIP', sort_order: 1 },
      { id: 39, title: 'Godrej VIP Goldilocks Smart Safe', price: 1400, daily_income: 7500, cycle_days: 2, total_income: 15000, is_vip: 'yes', image_url: '/img/godrej-p9.jpg', badge: 'VIP', sort_order: 2 },
      { id: 40, title: 'Godrej VIP Executive Gift Edition', price: 1800, daily_income: 19999, cycle_days: 1, total_income: 20000, is_vip: 'yes', image_url: '/img/godrej-p2.jpg', badge: 'VIP', sort_order: 3 },
    ];

    for (const p of plans) {
      await db.run(
        `INSERT INTO plans (id, title, price, daily_income, cycle_days, total_income, is_vip, image_url, badge, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [p.id, p.title, p.price, p.daily_income, p.cycle_days, p.total_income, p.is_vip, p.image_url, p.badge, p.sort_order]
      );
    }
  }

  await db.run(
    "UPDATE settings SET value = ? WHERE `key` = 'announcement_text' AND (value LIKE '%NOVA%' OR value LIKE '%nova%')",
    [defaultSettings.announcement_text]
  );
  await db.run("UPDATE plans SET title = 'Godrej Smart Home Bundle (Featured)' WHERE id = 42 AND title LIKE '%Recommended%'");

  const codeRow = await db.get('SELECT COUNT(*) AS cnt FROM checkin_codes');
  if ((codeRow?.cnt || 0) === 0) {
    await db.run(
      'INSERT INTO checkin_codes (code, min_reward, max_reward, fixed_reward, is_active) VALUES (?, ?, ?, ?, 1)',
      ['GRITZO2026', 15, 500, null]
    );
  }

  await db.run(
    `INSERT OR IGNORE INTO gateway_b_config (id, enabled, split_pct, base_url, mch_id, payin_key, pay_type, order_counter)
     VALUES (1, 0, 20, '', '', '', '101', 0)`
  );
}

let initialized = false;

async function initDb() {
  if (initialized) return;
  sqlite.exec(SQLITE_SCHEMA);
  try {
    sqlite.exec("ALTER TABLE transactions ADD COLUMN category TEXT NOT NULL DEFAULT 'all'");
  } catch {
    // Column already exists
  }
  await seedData();
  initialized = true;
}

function getMysqlUtcOffsetMinutes() {
  return 0;
}

async function getSetting(key, fallback = '') {
  const row = await db.get('SELECT value FROM settings WHERE `key` = ?', [key]);
  return row ? row.value : fallback;
}

async function getAllSettings() {
  const rows = await db.all('SELECT `key`, value FROM settings');
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

async function getGatewayBConfig() {
  const row = await db.get('SELECT * FROM gateway_b_config WHERE id = 1');
  return (
    row || {
      id: 1,
      enabled: 0,
      split_pct: 20,
      base_url: '',
      mch_id: '',
      payin_key: '',
      pay_type: '101',
      order_counter: 0,
      approved_a_count: 0,
      approved_b_count: 0,
    }
  );
}

async function incrementGatewayApprovedCount(executor, isGatewayB) {
  const col = isGatewayB ? 'approved_b_count' : 'approved_a_count';
  await executor.run(`UPDATE gateway_b_config SET ${col} = ${col} + 1 WHERE id = 1 AND enabled = 1`);
}

module.exports = {
  db,
  pool: null,
  initDb,
  getMysqlUtcOffsetMinutes,
  getSetting,
  getAllSettings,
  getGatewayBConfig,
  incrementGatewayApprovedCount,
};
