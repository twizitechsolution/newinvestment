require('dotenv').config({ override: true });
if (String(process.env.DB_DRIVER || '').toLowerCase() === 'file') {
  module.exports = require('./db-file');
  return;
}
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { hashPassword } = require('./auth');

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: parseInt(process.env.MYSQL_PORT || '3306', 10),
  user: process.env.MYSQL_USER || 'root',
  password: process.env.MYSQL_PASSWORD || '',
  database: process.env.MYSQL_DATABASE || 'godrej_db',
  waitForConnections: true,
  connectionLimit: 15,
  queueLimit: 0,
  dateStrings: true,
  multipleStatements: true,
});

function wrapRunner(target) {
  return {
    async query(sql, params = []) {
      const [rows] = await target.query(sql, params);
      return rows;
    },
    async all(sql, params = []) {
      const [rows] = await target.query(sql, params);
      return rows;
    },
    async get(sql, params = []) {
      const [rows] = await target.query(sql, params);
      return rows[0] || null;
    },
    async run(sql, params = []) {
      const [result] = await target.query(sql, params);
      return {
        lastInsertRowid: result.insertId || 0,
        changes: result.affectedRows || 0,
      };
    },
  };
}

const db = {
  ...wrapRunner(pool),
  pool,
  async transaction(fn) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const tx = wrapRunner(conn);
      const result = await fn(tx);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  },
};

async function initSchema() {
  const schemaPath = path.join(__dirname, '..', 'database', 'mysql_schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  await pool.query(schemaSql);

  const dbName = process.env.MYSQL_DATABASE || 'nova-db';
  const userCommCol = await db.get(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users' AND COLUMN_NAME = 'commission_balance'`,
    [dbName]
  );
  if (!userCommCol) {
    await db.run('ALTER TABLE users ADD COLUMN commission_balance DOUBLE NOT NULL DEFAULT 0 AFTER balance');
    await db.run(
      `UPDATE users u
       SET u.commission_balance = LEAST(
         u.balance,
         COALESCE((SELECT SUM(t.amount) FROM transactions t WHERE t.user_id = u.id AND t.type = 'commission' AND t.direction = 'credit'), 0)
       )`
    );
  }

  const wdCommCol = await db.get(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'withdrawals' AND COLUMN_NAME = 'from_commission'`,
    [dbName]
  );
  if (!wdCommCol) {
    await db.run('ALTER TABLE withdrawals ADD COLUMN from_commission DOUBLE NOT NULL DEFAULT 0 AFTER net_amount');
  }

  const firstDepCol = await db.get(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users' AND COLUMN_NAME = 'first_deposit_counter'`,
    [dbName]
  );
  if (!firstDepCol) {
    await db.run('ALTER TABLE users ADD COLUMN first_deposit_counter INT NOT NULL DEFAULT 0 AFTER referred_by');
  }

  const gwbBalCol = await db.get(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users' AND COLUMN_NAME = 'gateway_b_recharge_balance'`,
    [dbName]
  );
  if (!gwbBalCol) {
    await db.run('ALTER TABLE users ADD COLUMN gateway_b_recharge_balance DOUBLE NOT NULL DEFAULT 0 AFTER total_recharge');
  }

  const upSrcCol = await db.get(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'user_plans' AND COLUMN_NAME = 'source_gateway'`,
    [dbName]
  );
  if (!upSrcCol) {
    await db.run("ALTER TABLE user_plans ADD COLUMN source_gateway VARCHAR(20) NOT NULL DEFAULT 'gateway_a' AFTER status");
  }

  const gwbAppACol = await db.get(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'gateway_b_config' AND COLUMN_NAME = 'approved_a_count'`,
    [dbName]
  );
  if (!gwbAppACol) {
    await db.run('ALTER TABLE gateway_b_config ADD COLUMN approved_a_count INT NOT NULL DEFAULT 0 AFTER order_counter');
  }

  const gwbAppBCol = await db.get(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'gateway_b_config' AND COLUMN_NAME = 'approved_b_count'`,
    [dbName]
  );
  if (!gwbAppBCol) {
    await db.run('ALTER TABLE gateway_b_config ADD COLUMN approved_b_count INT NOT NULL DEFAULT 0 AFTER approved_a_count');
  }

  const txSrcCol = await db.get(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'source_user_id'`,
    [dbName]
  );
  if (!txSrcCol) {
    await db.run('ALTER TABLE transactions ADD COLUMN source_user_id INT NULL AFTER user_id');
  }

  const skipCol = await db.get(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users' AND COLUMN_NAME = 'skip_auto_reassign_credits'`,
    [dbName]
  );
  if (!skipCol) {
    await db.run('ALTER TABLE users ADD COLUMN skip_auto_reassign_credits INT NOT NULL DEFAULT 0 AFTER first_deposit_counter');
  }

  const adminBackfill = await db.get("SELECT value FROM settings WHERE `key` = 'backfilled_admin_direct_withdraw'");
  if (!adminBackfill) {
    await db.run(
      `UPDATE users u
       SET u.commission_balance = LEAST(
         u.balance,
         u.commission_balance + COALESCE((SELECT SUM(t.amount) FROM transactions t WHERE t.user_id = u.id AND t.type = 'admin_adjust' AND t.direction = 'credit'), 0)
       )`
    );
    await db.run(
      "INSERT INTO settings (`key`, value) VALUES ('backfilled_admin_direct_withdraw', '1') ON DUPLICATE KEY UPDATE value = '1'"
    );
  }
}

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
    site_base_url: 'https://godrej-frgdtuht.site',
    master_upline_phone: '7013893166',
    auto_reassign_enabled: '1',
    auto_reassign_every_n: '5',
    upline_bonus_cap_enabled: '0',
    upline_bonus_cap_amount: '2000',
    announcement_text:
      'Welcome to Godrej! Enjoy daily returns, fast wallet withdrawals, and exclusive partner rewards across all Godrej Smart Home plans. Thank you for choosing Godrej.',
  };

  for (const [k, v] of Object.entries(defaultSettings)) {
    await db.run('INSERT IGNORE INTO settings (`key`, value) VALUES (?, ?)', [k, v]);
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
  } else {
    const godrejMap = {
      42: ['Godrej Smart Home Bundle (Featured)', '/img/godrej-p1.jpg'],
      32: ['Godrej Eon Double Door Refrigerator', '/img/godrej-p3.jpg'],
      33: ['Godrej 5-in-1 Inverter Split AC', '/img/godrej-p4.jpg'],
      34: ['Godrej Eon AI Front-Load Washer', '/img/godrej-p5.jpg'],
      35: ['Godrej Advantis Smart Door Lock', '/img/godrej-p6.jpg'],
      36: ['Godrej Qube Smart Mini Cooler', '/img/godrej-p7.jpg'],
      38: ['Godrej VIP Smart OLED Suite', '/img/godrej-p8.jpg'],
      39: ['Godrej VIP Goldilocks Smart Safe', '/img/godrej-p9.jpg'],
      40: ['Godrej VIP Executive Gift Edition', '/img/godrej-p2.jpg'],
    };
    const existingPlans = await db.all('SELECT id, title, image_url FROM plans');
    for (let idx = 0; idx < existingPlans.length; idx++) {
      const ep = existingPlans[idx];
      const t = String(ep.title || '');
      const img = String(ep.image_url || '');
      const needsUpdate = /nova|special plan|daily income|vip plan/i.test(t) || /nova-|17925|godrej-p\.jpg/i.test(img) || !img;
      if (!needsUpdate) continue;
      const mapped = godrejMap[ep.id];
      const newTitle = mapped ? mapped[0] : t.replace(/nova/gi, 'Godrej');
      const fallbackImg = `/img/godrej-p${(idx % 9) + 1}.jpg`;
      const newImg = mapped ? mapped[1] : (/nova-|17925|godrej-p\.jpg/i.test(img) || !img ? fallbackImg : img);
      await db.run('UPDATE plans SET title = ?, image_url = ? WHERE id = ?', [newTitle, newImg, ep.id]);
    }
  }

  await db.run("UPDATE plans SET title = 'Godrej Smart Home Bundle (Featured)' WHERE id = 42 AND title LIKE '%Recommended%'");
  await db.run(
    "UPDATE settings SET value = ? WHERE `key` = 'announcement_text' AND (value LIKE '%NOVA%' OR value LIKE '%nova%')",
    [defaultSettings.announcement_text]
  );
  await db.run("UPDATE settings SET value = 'Godrej Pay' WHERE `key` = 'upi_name' AND value LIKE '%NOVA%'");
  await db.run(
    "UPDATE settings SET value = 'Celebrate New Year with Exclusive Offers' WHERE `key` = 'popup_headline' AND value LIKE '%Diwali%'"
  );

  const codeRow = await db.get('SELECT COUNT(*) AS cnt FROM checkin_codes');
  if ((codeRow?.cnt || 0) === 0) {
    await db.run(
      'INSERT INTO checkin_codes (code, min_reward, max_reward, fixed_reward, is_active) VALUES (?, ?, ?, ?, 1)',
      ['GRITZO2026', 15, 500, null]
    );
  }

  await db.run(
    `INSERT IGNORE INTO gateway_b_config (id, enabled, split_pct, base_url, mch_id, payin_key, pay_type, order_counter)
     VALUES (1, 0, 20, '', '', '', '101', 0)`
  );
}

let initialized = false;
let mysqlUtcOffsetMin = 0;

async function initDb() {
  if (initialized) return;
  await initSchema();
  await seedData();
  const tzRow = await db.get('SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), NOW()) AS offset_min');
  mysqlUtcOffsetMin = Number(tzRow?.offset_min || 0);
  initialized = true;
}

function getMysqlUtcOffsetMinutes() {
  return mysqlUtcOffsetMin;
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
  pool,
  initDb,
  getMysqlUtcOffsetMinutes,
  getSetting,
  getAllSettings,
  getGatewayBConfig,
  incrementGatewayApprovedCount,
};
