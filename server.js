'use strict';

const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const path = require('path');

const app = express();
const db = new Database(path.join(__dirname, 'lab_randomizer.db'));

// ─── Schema ───────────────────────────────────────────────────────────────────

db.exec(`
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    UNIQUE NOT NULL COLLATE NOCASE,
    password_hash TEXT    NOT NULL,
    role          TEXT    NOT NULL DEFAULT 'user',
    created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS configs (
    user_id      INTEGER PRIMARY KEY,
    rows         INTEGER NOT NULL DEFAULT 4,
    cols         INTEGER NOT NULL DEFAULT 6,
    start_corner TEXT    NOT NULL DEFAULT 'top-left',
    direction    TEXT    NOT NULL DEFAULT 'horizontal',
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS seating (
    user_id        INTEGER NOT NULL,
    table_number   INTEGER NOT NULL,
    student_number INTEGER NOT NULL,
    PRIMARY KEY (user_id, table_number),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS disabled_tables (
    user_id      INTEGER NOT NULL,
    table_number INTEGER NOT NULL,
    PRIMARY KEY (user_id, table_number),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS row_priorities (
    user_id   INTEGER NOT NULL,
    row_index INTEGER NOT NULL,
    priority  INTEGER NOT NULL DEFAULT 3,
    PRIMARY KEY (user_id, row_index),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS col_priorities (
    user_id   INTEGER NOT NULL,
    col_index INTEGER NOT NULL,
    priority  INTEGER NOT NULL DEFAULT 3,
    PRIMARY KEY (user_id, col_index),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

// Default admin account
if (!db.prepare("SELECT 1 FROM users WHERE role='admin'").get()) {
  db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?,?,?)")
    .run('admin', bcrypt.hashSync('admin123', 10), 'admin');
  console.log('[init] Default admin created — username: admin  password: admin123');
}

// ─── Middleware ───────────────────────────────────────────────────────────────

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: process.env.SESSION_SECRET || 'lab-rand-secret-key',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 86400000 } // 24 h
}));

const requireAuth = (req, res, next) =>
  req.session.uid ? next() : res.status(401).json({ error: 'Login required' });

const requireAdmin = (req, res, next) =>
  req.session.role === 'admin' ? next() : res.status(403).json({ error: 'Admin only' });

// ─── Auth ─────────────────────────────────────────────────────────────────────

app.get('/api/auth/me', (req, res) => {
  if (!req.session.uid) return res.status(401).json({ error: 'Not logged in' });
  res.json({ id: req.session.uid, username: req.session.username, role: req.session.role });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password)
    return res.status(400).json({ error: 'Username and password required' });

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !bcrypt.compareSync(password, user.password_hash))
    return res.status(401).json({ error: 'Invalid username or password' });

  req.session.uid      = user.id;
  req.session.username = user.username;
  req.session.role     = user.role;
  res.json({ id: user.id, username: user.username, role: user.role });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// Change own password
app.put('/api/auth/password', requireAuth, (req, res) => {
  const { current, next: newPass } = req.body || {};
  if (!current || !newPass)
    return res.status(400).json({ error: 'Both fields required' });
  if (newPass.length < 4)
    return res.status(400).json({ error: 'Password must be at least 4 characters' });

  const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.session.uid);
  if (!bcrypt.compareSync(current, user.password_hash))
    return res.status(400).json({ error: 'Current password is incorrect' });

  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .run(bcrypt.hashSync(newPass, 10), req.session.uid);
  res.json({ ok: true });
});

// ─── Config ───────────────────────────────────────────────────────────────────

function getOrCreateConfig(uid) {
  let c = db.prepare('SELECT * FROM configs WHERE user_id = ?').get(uid);
  if (!c) {
    db.prepare('INSERT INTO configs (user_id) VALUES (?)').run(uid);
    c = db.prepare('SELECT * FROM configs WHERE user_id = ?').get(uid);
  }
  return { rows: c.rows, cols: c.cols, startCorner: c.start_corner, direction: c.direction };
}

app.get('/api/config', requireAuth, (req, res) =>
  res.json(getOrCreateConfig(req.session.uid)));

app.post('/api/config', requireAuth, (req, res) => {
  const { rows, cols, startCorner, direction } = req.body;
  db.prepare(`
    INSERT INTO configs (user_id, rows, cols, start_corner, direction) VALUES (?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET
      rows=excluded.rows, cols=excluded.cols,
      start_corner=excluded.start_corner, direction=excluded.direction
  `).run(req.session.uid, rows, cols, startCorner, direction);
  res.json({ ok: true });
});

// ─── Seating ──────────────────────────────────────────────────────────────────

function seatingMap(uid) {
  const rows = db.prepare('SELECT table_number, student_number FROM seating WHERE user_id = ?').all(uid);
  return Object.fromEntries(rows.map(r => [r.table_number, r.student_number]));
}

app.get('/api/seating', requireAuth, (req, res) => res.json(seatingMap(req.session.uid)));

app.post('/api/seating', requireAuth, (req, res) => {
  const uid = req.session.uid;
  const entries = Object.entries(req.body).filter(([, v]) => v != null);
  db.transaction(() => {
    db.prepare('DELETE FROM seating WHERE user_id = ?').run(uid);
    const ins = db.prepare('INSERT INTO seating (user_id, table_number, student_number) VALUES (?,?,?)');
    entries.forEach(([k, v]) => ins.run(uid, parseInt(k), v));
  })();
  res.json({ ok: true });
});

// Randomize: assign shuffled 1-24 to enabled tables in priority order
app.post('/api/seating/randomize', requireAuth, (req, res) => {
  const uid = req.session.uid;
  const { table_order } = req.body; // table numbers sorted highest-priority first

  const disabledSet = new Set(
    db.prepare('SELECT table_number FROM disabled_tables WHERE user_id = ?').all(uid)
      .map(r => r.table_number)
  );
  const enabled = table_order.filter(t => !disabledSet.has(t));

  // Fisher-Yates shuffle of 1..24
  const pool = Array.from({ length: 24 }, (_, i) => i + 1);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const count = Math.min(enabled.length, 24);
  const result = {};
  db.transaction(() => {
    db.prepare('DELETE FROM seating WHERE user_id = ?').run(uid);
    const ins = db.prepare('INSERT INTO seating (user_id, table_number, student_number) VALUES (?,?,?)');
    for (let i = 0; i < count; i++) {
      ins.run(uid, enabled[i], pool[i]);
      result[enabled[i]] = pool[i];
    }
  })();
  res.json(result);
});

// Relocate: move student from one table to a random vacant enabled slot
app.post('/api/seating/relocate', requireAuth, (req, res) => {
  const uid = req.session.uid;
  const { from_table, all_tables } = req.body;

  const row = db.prepare('SELECT student_number FROM seating WHERE user_id = ? AND table_number = ?')
    .get(uid, from_table);
  if (!row) return res.status(400).json({ error: 'No student at that table' });

  const disabledSet = new Set(
    db.prepare('SELECT table_number FROM disabled_tables WHERE user_id = ?').all(uid).map(r => r.table_number)
  );
  const occupiedSet = new Set(
    db.prepare('SELECT table_number FROM seating WHERE user_id = ?').all(uid).map(r => r.table_number)
  );

  const vacant = all_tables.filter(t => t !== from_table && !disabledSet.has(t) && !occupiedSet.has(t));
  if (!vacant.length) return res.status(400).json({ error: 'No vacant tables available' });

  const to = vacant[Math.floor(Math.random() * vacant.length)];
  db.transaction(() => {
    db.prepare('DELETE FROM seating WHERE user_id = ? AND table_number = ?').run(uid, from_table);
    db.prepare('INSERT INTO seating (user_id, table_number, student_number) VALUES (?,?,?)').run(uid, to, row.student_number);
  })();
  res.json({ from: from_table, to, student: row.student_number });
});

// ─── Disabled tables ──────────────────────────────────────────────────────────

app.get('/api/disabled', requireAuth, (req, res) =>
  res.json(db.prepare('SELECT table_number FROM disabled_tables WHERE user_id = ?').all(req.session.uid).map(r => r.table_number))
);

app.post('/api/disabled/toggle', requireAuth, (req, res) => {
  const uid = req.session.uid;
  const { table_number } = req.body;
  const exists = db.prepare('SELECT 1 FROM disabled_tables WHERE user_id = ? AND table_number = ?').get(uid, table_number);

  if (exists) {
    db.prepare('DELETE FROM disabled_tables WHERE user_id = ? AND table_number = ?').run(uid, table_number);
    res.json({ disabled: false });
  } else {
    db.transaction(() => {
      // Remove any seated student before disabling
      db.prepare('DELETE FROM seating WHERE user_id = ? AND table_number = ?').run(uid, table_number);
      db.prepare('INSERT INTO disabled_tables (user_id, table_number) VALUES (?,?)').run(uid, table_number);
    })();
    res.json({ disabled: true });
  }
});

// ─── Priorities ───────────────────────────────────────────────────────────────

app.get('/api/priorities', requireAuth, (req, res) => {
  const uid = req.session.uid;
  const rowMap = {}, colMap = {};
  db.prepare('SELECT row_index, priority FROM row_priorities WHERE user_id = ?').all(uid)
    .forEach(r => { rowMap[r.row_index] = r.priority; });
  db.prepare('SELECT col_index, priority FROM col_priorities WHERE user_id = ?').all(uid)
    .forEach(r => { colMap[r.col_index] = r.priority; });
  res.json({ rows: rowMap, cols: colMap });
});

app.post('/api/priorities/row', requireAuth, (req, res) => {
  const { row_index, priority } = req.body;
  db.prepare(`INSERT INTO row_priorities (user_id, row_index, priority) VALUES (?,?,?)
    ON CONFLICT(user_id, row_index) DO UPDATE SET priority=excluded.priority`)
    .run(req.session.uid, row_index, priority);
  res.json({ ok: true });
});

app.post('/api/priorities/col', requireAuth, (req, res) => {
  const { col_index, priority } = req.body;
  db.prepare(`INSERT INTO col_priorities (user_id, col_index, priority) VALUES (?,?,?)
    ON CONFLICT(user_id, col_index) DO UPDATE SET priority=excluded.priority`)
    .run(req.session.uid, col_index, priority);
  res.json({ ok: true });
});

// ─── Admin – User Management ──────────────────────────────────────────────────

app.get('/api/admin/users', requireAuth, requireAdmin, (req, res) =>
  res.json(db.prepare('SELECT id, username, role, created_at FROM users ORDER BY id').all())
);

app.post('/api/admin/users', requireAuth, requireAdmin, (req, res) => {
  const { username, password, role } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  if (!['user', 'admin'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
  try {
    const r = db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?,?,?)')
      .run(username.trim(), bcrypt.hashSync(password, 10), role);
    res.json({ id: r.lastInsertRowid, username: username.trim(), role });
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(409).json({ error: 'Username already exists' });
    throw e;
  }
});

app.delete('/api/admin/users/:id', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id);
  if (id === req.session.uid) return res.status(400).json({ error: 'Cannot delete yourself' });
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.put('/api/admin/users/:id/password', requireAuth, requireAdmin, (req, res) => {
  const { password } = req.body || {};
  if (!password || password.length < 4)
    return res.status(400).json({ error: 'Password must be at least 4 characters' });
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .run(bcrypt.hashSync(password, 10), parseInt(req.params.id));
  res.json({ ok: true });
});

app.put('/api/admin/users/:id/role', requireAuth, requireAdmin, (req, res) => {
  const id = parseInt(req.params.id);
  const { role } = req.body || {};
  if (id === req.session.uid) return res.status(400).json({ error: 'Cannot change your own role' });
  if (!['user', 'admin'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  res.json({ ok: true });
});

// ─── Start ────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\nLab Randomizer v2 → http://localhost:${PORT}`);
  console.log('Default login: admin / admin123\n');
});
