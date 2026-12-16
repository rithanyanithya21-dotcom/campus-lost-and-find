const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) {
  console.warn('JWT_SECRET is unset; sessions will expire when the server restarts.');
}

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Initialize SQLite Database (creates foundit.db automatically)
const db = new sqlite3.Database(path.join(__dirname, 'foundit.db'), (err) => {
  if (err) console.error('Database error:', err.message);
  else console.log('Connected to SQLite database (foundit.db)');
});

const categories = ['Electronics', 'ID/Cards', 'Books', 'Keys', 'Accessories', 'Other'];
const zones = ['Library', 'Main Canteen', 'Lab Block', 'Hostel', 'Auditorium', 'Other Campus Area'];

function ensureColumns(table, columns, callback) {
  db.all(`PRAGMA table_info(${table})`, (err, existingColumns) => {
    if (err) return callback(err);
    const existing = new Set(existingColumns.map((column) => column.name));
    const missing = columns.filter(([name]) => !existing.has(name));
    const addNext = (index) => {
      if (index >= missing.length) return callback(null);
      const [name, definition] = missing[index];
      db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`, (alterError) => {
        if (alterError) return callback(alterError);
        addNext(index + 1);
      });
    };
    addNext(0);
  });
}

function seedDemoData(callback) {
  db.get('SELECT COUNT(*) AS count FROM users', async (err, row) => {
    if (err) return callback(err);
    if (row.count > 0) return callback(null);

    try {
      const hash = await bcrypt.hash('campus123', 10);
      db.run(
        'INSERT INTO users (name, identifier, password_hash) VALUES (?, ?, ?)',
        ['Aarav Sharma', '24cs102@college.edu', hash],
        function (insertError) {
          if (insertError) return callback(insertError);
          const demoUserId = this.lastID;
          const seedItems = [
            ['FOUND', 'Dell 65W USB-C Laptop Charger', 'Electronics', 'Library', 'Found plugged in near 2nd-floor quiet reading desk.', 'What colored cable tie is wrapped around the cord?', '4821', demoUserId, 'Aarav Sharma'],
            ['LOST', 'Navy Blue Milton Insulated Bottle', 'Accessories', 'Lab Block', 'Left outside Lab 304 after Data Structures class.', '', '9104', demoUserId, 'Aarav Sharma'],
            ['FOUND', 'Silver Keyring with Hostel Tag', 'Keys', 'Main Canteen', 'Found on corner table near coffee counter.', 'What room number or sticker is on the keychain?', '7350', demoUserId, 'Aarav Sharma'],
            ['LOST', 'Sony WH-CH520 Black Headphones', 'Electronics', 'Other Campus Area', 'Slipped out of backpack near Shuttle Stop 2.', '', '6219', demoUserId, 'Aarav Sharma']
          ];
          const statement = db.prepare(
            `INSERT INTO items
              (type, title, category, zone, description, secret_question, reunion_code, poster_id, poster_name, item_date)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, date('now'))`
          );
          seedItems.forEach((item) => statement.run(item));
          statement.finalize(callback);
        }
      );
    } catch (hashError) {
      callback(hashError);
    }
  });
}

function initializeDatabase(callback) {
  const schema = `
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      identifier TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT CHECK(type IN ('FOUND', 'LOST')) NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      zone TEXT NOT NULL,
      description TEXT NOT NULL,
      secret_question TEXT,
      secret_answer_hint TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN',
      reunion_code TEXT,
      poster_id INTEGER NOT NULL,
      poster_name TEXT NOT NULL,
      item_date TEXT,
      item_time TEXT,
      contact TEXT,
      safe_dropoff INTEGER NOT NULL DEFAULT 0,
      dropoff_location TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(poster_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL,
      claimant_id INTEGER NOT NULL,
      claimant_name TEXT NOT NULL,
      claimant_contact TEXT,
      answer_given TEXT NOT NULL,
      handover_spot TEXT DEFAULT 'Main Library Helpdesk',
      handover_location TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      verified INTEGER DEFAULT 1,
      reviewed_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(item_id) REFERENCES items(id),
      FOREIGN KEY(claimant_id) REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      claim_id INTEGER NOT NULL,
      sender_id INTEGER NOT NULL,
      sender_name TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(claim_id) REFERENCES claims(id)
    );
  `;

  db.exec(schema, (schemaError) => {
    if (schemaError) return callback(schemaError);
    ensureColumns('items', [
      ['item_date', 'TEXT'],
      ['item_time', 'TEXT'],
      ['contact', 'TEXT'],
      ['safe_dropoff', 'INTEGER NOT NULL DEFAULT 0'],
      ['dropoff_location', 'TEXT']
    ], (itemsError) => {
      if (itemsError) return callback(itemsError);
      ensureColumns('claims', [
        ['claimant_contact', 'TEXT'],
        ['handover_location', 'TEXT'],
        ['status', "TEXT NOT NULL DEFAULT 'PENDING'"],
        ['reviewed_at', 'DATETIME']
      ], (claimsError) => {
        if (claimsError) return callback(claimsError);
        db.run(
          `UPDATE items SET status = CASE status
             WHEN 'ACTIVE' THEN 'OPEN'
             WHEN 'REUNITED' THEN 'RESOLVED'
             ELSE status
           END
           WHERE status IN ('ACTIVE', 'REUNITED')`,
          (statusError) => {
            if (statusError) return callback(statusError);
            db.run(
              `UPDATE items SET zone = CASE zone
                 WHEN 'Main Library' THEN 'Library'
                 WHEN 'Cafeteria' THEN 'Main Canteen'
                 WHEN 'CS & Academic Blocks' THEN 'Lab Block'
                 WHEN 'Hostels' THEN 'Hostel'
                 WHEN 'Sports Ground' THEN 'Other Campus Area'
                 WHEN 'Bus Bay' THEN 'Other Campus Area'
                 ELSE zone
               END`,
              (zoneError) => {
                if (zoneError) return callback(zoneError);
                db.run(
                  `UPDATE items SET category = CASE category
                     WHEN 'Keys & ID Cards' THEN 'Keys'
                     WHEN 'Bottles & Bags' THEN 'Accessories'
                     WHEN 'Books & Stationery' THEN 'Books'
                     ELSE category
                   END`,
                  (categoryError) => {
                    if (categoryError) return callback(categoryError);
                    db.run(
                      `UPDATE items SET status = 'CLAIM_PENDING'
                       WHERE status = 'OPEN'
                         AND EXISTS (SELECT 1 FROM claims c WHERE c.item_id = items.id AND c.status = 'PENDING')`,
                      (pendingError) => {
                        if (pendingError) return callback(pendingError);
                        seedDemoData(callback);
                      }
                    );
                  }
                );
              }
            );
          }
        );
      });
    });
  });
}

// Middleware: Verify Campus JWT
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Campus login required.' });

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired campus session.' });
    req.user = user;
    next();
  });
}

// Validate Campus Email or Roll Number
function isValidCampusIdentifier(identifier) {
  const clean = identifier.trim().toLowerCase();
  const isCollegeEmail = /^[a-z0-9._%+-]+@([a-z0-9-]+\.)?(edu|ac\.in)$/.test(clean);
  const isRollNumber = /^[0-9]{2}[a-z]{2,4}[0-9]{2,4}$/.test(clean);
  return isCollegeEmail || isRollNumber;
}

// --- AUTH ROUTES ---
app.post('/api/auth/register', async (req, res) => {
  const { name, identifier, password } = req.body;
  if (!name || !identifier || !password) {
    return res.status(400).json({ error: 'All fields are required.' });
  }
  if (!isValidCampusIdentifier(identifier)) {
    return res.status(400).json({ error: 'Campus-only access: Use a .edu / .ac.in email or valid Roll Number (e.g., 24CS102).' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }

  const hash = await bcrypt.hash(password, 10);
  db.run(
    `INSERT INTO users (name, identifier, password_hash) VALUES (?, ?, ?)`,
    [name.trim(), identifier.trim().toLowerCase(), hash],
    function (err) {
      if (err) return res.status(400).json({ error: 'Campus ID or email already registered.' });
      const user = { id: this.lastID, name: name.trim(), identifier: identifier.trim().toLowerCase() };
      const token = jwt.sign(user, JWT_SECRET, { expiresIn: '24h' });
      res.json({ token, user });
    }
  );
});

app.post('/api/auth/login', (req, res) => {
  const { identifier, password } = req.body;
  if (!identifier || !password) return res.status(400).json({ error: 'Enter campus ID/email and password.' });

  db.get(`SELECT * FROM users WHERE identifier = ?`, [identifier.trim().toLowerCase()], async (err, row) => {
    if (!row) return res.status(401).json({ error: 'No campus account found with that ID/email.' });
    const match = await bcrypt.compare(password, row.password_hash);
    if (!match) return res.status(401).json({ error: 'Incorrect password.' });

    const user = { id: row.id, name: row.name, identifier: row.identifier };
    const token = jwt.sign(user, JWT_SECRET, { expiresIn: '24h' });
    res.json({ token, user });
  });
});

// --- ITEMS ROUTES ---
app.get('/api/stats', authenticateToken, (req, res) => {
  db.get(
    `SELECT
       SUM(CASE WHEN status IN ('OPEN', 'CLAIM_PENDING') THEN 1 ELSE 0 END) AS active,
       SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END) AS returned
     FROM items`,
    (err, row) => {
      if (err) return res.status(500).json({ error: 'Could not load campus item stats.' });
      res.json({ active: row.active || 0, returned: row.returned || 0 });
    }
  );
});

app.get('/api/items', authenticateToken, (req, res) => {
  const { search = '', type = 'ALL', category = 'ALL', status = 'ALL', zone = 'ALL' } = req.query;
  let query = `SELECT i.id, i.type, i.title, i.category, i.zone, i.description,
      i.status, i.poster_id, i.poster_name, i.item_date, i.item_time,
      i.safe_dropoff, i.dropoff_location, i.created_at,
      (SELECT COUNT(*) FROM claims c WHERE c.item_id = i.id AND c.status = 'PENDING') AS pending_claim_count
    FROM items i WHERE 1=1`;
  const params = [];

  if (type !== 'ALL') {
    query += ` AND i.type = ?`;
    params.push(type);
  }
  if (categories.includes(category)) {
    query += ` AND i.category = ?`;
    params.push(category);
  }
  if (['OPEN', 'CLAIM_PENDING', 'RESOLVED'].includes(status)) {
    query += ` AND i.status = ?`;
    params.push(status);
  }
  if (zone !== 'ALL') {
    query += ` AND i.zone = ?`;
    params.push(zone);
  }
  const searchText = typeof search === 'string' ? search.trim() : '';
  if (searchText) {
    query += ` AND (i.title LIKE ? OR i.description LIKE ? OR i.category LIKE ? OR i.zone LIKE ?)`;
    const term = `%${searchText}%`;
    params.push(term, term, term, term);
  }
  query += ` ORDER BY i.created_at DESC`;

  db.all(query, params, (err, rows) => {
    if (err) return res.status(500).json({ error: 'Failed to load campus items.' });
    res.json(rows);
  });
});

app.get('/api/items/:id([0-9]+)', authenticateToken, (req, res) => {
  db.get(
    `SELECT id, type, title, category, zone, description, secret_question, status,
       poster_id, poster_name, item_date, item_time, safe_dropoff, dropoff_location,
       created_at
     FROM items WHERE id = ?`,
    [req.params.id],
    (err, item) => {
      if (err) return res.status(500).json({ error: 'Could not load this item.' });
      if (!item) return res.status(404).json({ error: 'Item not found.' });
      res.json(item);
    }
  );
});

app.post('/api/items', authenticateToken, (req, res) => {
  const {
    type, title, category, zone, description, secret_question,
    item_date, item_time, contact, safe_dropoff, dropoff_location
  } = req.body;
  const requiredText = [title, zone, description, item_date, item_time, contact];
  if (!type || !category || requiredText.some((value) => typeof value !== 'string' || !value.trim())) {
    return res.status(400).json({ error: 'Please fill in all required item details.' });
  }
  if ((secret_question != null && typeof secret_question !== 'string')
      || (dropoff_location != null && typeof dropoff_location !== 'string')
      || (safe_dropoff != null && typeof safe_dropoff !== 'boolean')) {
    return res.status(400).json({ error: 'Some report fields have an invalid format.' });
  }
  if (!['FOUND', 'LOST'].includes(type) || !categories.includes(category) || !zones.includes(zone)) {
    return res.status(400).json({ error: 'Choose a valid report type, category, and campus zone.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.trim())) {
    return res.status(400).json({ error: 'Enter a valid contact email.' });
  }
  if (type === 'FOUND' && !(secret_question || '').trim()) {
    return res.status(400).json({ error: 'Found items require a secret ownership question.' });
  }
  if (safe_dropoff && !(dropoff_location || '').trim()) {
    return res.status(400).json({ error: 'Enter the exact Security / Reception desk location.' });
  }
  const reunionCode = Math.floor(1000 + Math.random() * 9000).toString();

  db.run(
    `INSERT INTO items
      (type, title, category, zone, description, secret_question, reunion_code,
       poster_id, poster_name, item_date, item_time, contact, safe_dropoff, dropoff_location, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`,
    [
      type, title.trim(), category, zone, description.trim(), (secret_question || '').trim(),
      reunionCode, req.user.id, req.user.name, item_date, item_time, contact.trim(),
      safe_dropoff ? 1 : 0, safe_dropoff ? dropoff_location.trim() : null
    ],
    function (err) {
      if (err) return res.status(500).json({ error: 'Could not save report.' });
      res.json({ id: this.lastID, reunion_code: reunionCode, message: 'Posted to campus feed!' });
    }
  );
});

app.get('/api/my/items', authenticateToken, (req, res) => {
  db.all(
    `SELECT i.id, i.type, i.title, i.category, i.zone, i.description, i.secret_question,
       i.status, i.item_date, i.item_time, i.contact, i.safe_dropoff, i.dropoff_location,
       i.created_at,
       (SELECT COUNT(*) FROM claims c WHERE c.item_id = i.id) AS claim_count,
       (SELECT COUNT(*) FROM claims c WHERE c.item_id = i.id AND c.status = 'PENDING') AS pending_claim_count
     FROM items i WHERE i.poster_id = ? ORDER BY i.created_at DESC`,
    [req.user.id],
    (err, rows) => {
      if (err) return res.status(500).json({ error: 'Could not load your campus posts.' });
      res.json(rows);
    }
  );
});

app.get('/api/my/claims', authenticateToken, (req, res) => {
  db.all(
    `SELECT c.id, c.item_id, c.claimant_name, c.answer_given, c.handover_spot,
       c.handover_location, c.status, c.created_at, i.title, i.type, i.category,
       i.zone, i.safe_dropoff, i.dropoff_location,
       CASE WHEN c.status = 'APPROVED' THEN i.contact ELSE NULL END AS poster_contact
     FROM claims c JOIN items i ON i.id = c.item_id
     WHERE c.claimant_id = ? ORDER BY c.created_at DESC`,
    [req.user.id],
    (err, rows) => {
      if (err) return res.status(500).json({ error: 'Could not load your claims.' });
      res.json(rows);
    }
  );
});

app.get('/api/items/:id/claims', authenticateToken, (req, res) => {
  db.get('SELECT poster_id FROM items WHERE id = ?', [req.params.id], (itemError, item) => {
    if (itemError) return res.status(500).json({ error: 'Could not load item claims.' });
    if (!item) return res.status(404).json({ error: 'Item not found.' });
    if (item.poster_id !== req.user.id) return res.status(403).json({ error: 'Only the poster can review claims.' });

    db.all(
      `SELECT id, claimant_name, answer_given, handover_spot, handover_location,
         status, created_at,
         CASE WHEN status = 'APPROVED' THEN claimant_contact ELSE NULL END AS claimant_contact
       FROM claims WHERE item_id = ? ORDER BY created_at DESC`,
      [req.params.id],
      (claimsError, claims) => {
        if (claimsError) return res.status(500).json({ error: 'Could not load item claims.' });
        res.json(claims);
      }
    );
  });
});

app.post('/api/claims/:id/decision', authenticateToken, (req, res) => {
  const action = req.body.action;
  if (!['APPROVE', 'REJECT'].includes(action)) {
    return res.status(400).json({ error: 'Choose whether to approve or reject this claim.' });
  }

  db.get(
    `SELECT c.id, c.item_id, c.status AS claim_status, i.poster_id, i.status AS item_status
     FROM claims c JOIN items i ON i.id = c.item_id WHERE c.id = ?`,
    [req.params.id],
    (lookupError, row) => {
      if (lookupError) return res.status(500).json({ error: 'Could not review this claim.' });
      if (!row) return res.status(404).json({ error: 'Claim not found.' });
      if (row.poster_id !== req.user.id) return res.status(403).json({ error: 'Only the item poster can decide this claim.' });
      if (row.claim_status !== 'PENDING' || row.item_status !== 'CLAIM_PENDING') {
        return res.status(409).json({ error: 'This claim has already been reviewed.' });
      }

      const nextClaimStatus = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      const nextItemStatus = action === 'APPROVE' ? 'RESOLVED' : 'OPEN';
      db.run('BEGIN IMMEDIATE', (beginError) => {
        if (beginError) return res.status(500).json({ error: 'Could not start claim review.' });
        db.run(
          `UPDATE claims SET status = ?, reviewed_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'PENDING'`,
          [nextClaimStatus, req.params.id],
          function (claimError) {
            if (claimError || this.changes !== 1) {
              return db.run('ROLLBACK', () => res.status(409).json({ error: 'This claim has already been reviewed.' }));
            }
            db.run(
              `UPDATE items SET status = ?
               WHERE id = ? AND status = 'CLAIM_PENDING'`,
              [nextItemStatus, row.item_id],
              function (itemError) {
                if (itemError || this.changes !== 1) {
                  return db.run('ROLLBACK', () => res.status(409).json({ error: 'The item status changed before review completed.' }));
                }
                db.run('COMMIT', (commitError) => {
                  if (commitError) return db.run('ROLLBACK', () => res.status(500).json({ error: 'Could not save claim decision.' }));
                  res.json({
                    status: nextClaimStatus,
                    item_status: nextItemStatus,
                    message: action === 'APPROVE'
                      ? 'Claim approved. Contact details are now available to both students.'
                      : 'Claim declined. The item is open for another claim.'
                  });
                });
              }
            );
          }
        );
      });
    }
  );
});

app.post('/api/items/:id/resolve', authenticateToken, (req, res) => {
  db.run(
    `UPDATE items SET status = 'RESOLVED'
     WHERE id = ? AND poster_id = ? AND status IN ('OPEN', 'CLAIM_PENDING')`,
    [req.params.id, req.user.id],
    function (err) {
      if (err) return res.status(500).json({ error: 'Could not resolve this item.' });
      if (this.changes === 0) return res.status(404).json({ error: 'Item not found or already resolved.' });
      db.run(
        `UPDATE claims SET status = 'REJECTED', reviewed_at = CURRENT_TIMESTAMP
         WHERE item_id = ? AND status = 'PENDING'`,
        [req.params.id],
        (claimError) => {
          if (claimError) return res.status(500).json({ error: 'Item resolved, but pending claims could not be closed.' });
          res.json({ message: 'Item marked as resolved.' });
        }
      );
    }
  );
});

// Smart Match Radar
app.get('/api/items/matches', authenticateToken, (req, res) => {
  db.all(
    `SELECT id, type, title, category, zone, description, status,
       poster_id, poster_name, item_date, item_time, safe_dropoff, dropoff_location, created_at
     FROM items WHERE status = 'OPEN'`,
    [],
    (err, items) => {
    if (err) return res.status(500).json({ error: 'Error computing matches.' });
    const found = items.filter((i) => i.type === 'FOUND');
    const lost = items.filter((i) => i.type === 'LOST');
    const matches = [];

    lost.forEach((l) => {
      found.forEach((f) => {
        let score = 0;
        if (l.category === f.category) score += 60;
        if (l.zone === f.zone) score += 40;
        const lWords = l.title.toLowerCase().split(/\s+/);
        const fText = (f.title + ' ' + f.description).toLowerCase();
        lWords.forEach((w) => {
          if (w.length > 3 && fText.includes(w)) score += 20;
        });
        if (score > 0) {
          matches.push({ score: Math.min(score, 98), lostItem: l, foundItem: f });
        }
      });
    });

    res.json(matches.sort((a, b) => b.score - a.score));
  });
});

// --- CLAIM, VERIFICATION & IN-APP CHAT ---
app.post('/api/items/:id/claim', authenticateToken, (req, res) => {
  const itemId = req.params.id;
  const { answer_given, claimant_contact, handover_spot, handover_location } = req.body;
  if (typeof answer_given !== 'string' || !answer_given.trim()) {
    return res.status(400).json({ error: 'Answer the ownership verification question before submitting.' });
  }
  if (typeof claimant_contact !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claimant_contact.trim())) {
    return res.status(400).json({ error: 'Enter a valid contact email.' });
  }
  if (handover_location != null && typeof handover_location !== 'string') {
    return res.status(400).json({ error: 'Enter a valid handover location.' });
  }
  if (handover_spot === 'Campus Security / Reception Desk' && !(handover_location || '').trim()) {
    return res.status(400).json({ error: 'Enter the exact Security / Reception desk location.' });
  }

  db.get(
    `SELECT id, type, title, category, zone, description, secret_question, status,
       poster_id, poster_name, safe_dropoff, dropoff_location
     FROM items WHERE id = ?`,
    [itemId],
    (err, item) => {
    if (err) return res.status(500).json({ error: 'Could not load this item.' });
    if (!item) return res.status(404).json({ error: 'Item not found.' });
    if (item.poster_id === req.user.id) return res.status(403).json({ error: 'You cannot claim your own post.' });
    if (item.status !== 'OPEN') return res.status(409).json({ error: 'This item is not open for claims.' });

    db.run(
      `UPDATE items SET status = 'CLAIM_PENDING' WHERE id = ? AND status = 'OPEN'`,
      [itemId],
      function (updateError) {
        if (updateError) return res.status(500).json({ error: 'Could not reserve this item for review.' });
        if (this.changes !== 1) return res.status(409).json({ error: 'Another student has already started a claim.' });

        db.run(
          `INSERT INTO claims
            (item_id, claimant_id, claimant_name, claimant_contact, answer_given,
             handover_spot, handover_location, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
          [
            itemId, req.user.id, req.user.name, claimant_contact.trim(), answer_given.trim(),
            handover_spot || 'Main Library Helpdesk', (handover_location || '').trim() || null
          ],
          function (insertError) {
            if (insertError) {
              db.run(`UPDATE items SET status = 'OPEN' WHERE id = ? AND status = 'CLAIM_PENDING'`, [itemId]);
              return res.status(500).json({ error: 'Could not create the claim.' });
            }
            const claimId = this.lastID;
            const introMsg = `Ownership details submitted for poster review. Suggested handover: ${handover_spot || 'Main Library Helpdesk'}${handover_location ? ` (${handover_location.trim()})` : ''}.`;
            db.run(
              `INSERT INTO messages (claim_id, sender_id, sender_name, body) VALUES (?, ?, ?, ?)`,
              [claimId, req.user.id, req.user.name, introMsg],
              (messageError) => {
                if (messageError) return res.status(500).json({ error: 'Claim was saved, but its message thread could not be created.' });
                res.status(201).json({
                  claim: { id: claimId, status: 'PENDING' },
                  item: { ...item, status: 'CLAIM_PENDING' }
                });
              }
            );
          }
        );
      }
    );
  });
});

app.get('/api/claims/:id/messages', authenticateToken, (req, res) => {
  db.get(
    `SELECT c.claimant_id, i.poster_id FROM claims c
     JOIN items i ON i.id = c.item_id WHERE c.id = ?`,
    [req.params.id],
    (lookupError, claim) => {
      if (lookupError) return res.status(500).json({ error: 'Could not load messages.' });
      if (!claim) return res.status(404).json({ error: 'Claim not found.' });
      if (claim.claimant_id !== req.user.id && claim.poster_id !== req.user.id) {
        return res.status(403).json({ error: 'You cannot access this claim thread.' });
      }
      db.all(`SELECT * FROM messages WHERE claim_id = ? ORDER BY created_at ASC`, [req.params.id], (err, rows) => {
        if (err) return res.status(500).json({ error: 'Could not load messages.' });
        res.json(rows);
      });
    }
  );
});

app.get('/api/claims/:id', authenticateToken, (req, res) => {
  db.get(
    `SELECT c.id, c.item_id, c.claimant_id, c.status, c.answer_given, c.handover_spot,
       c.handover_location, i.poster_id, i.title, i.contact AS poster_contact,
       c.claimant_contact
     FROM claims c JOIN items i ON i.id = c.item_id WHERE c.id = ?`,
    [req.params.id],
    (err, claim) => {
      if (err) return res.status(500).json({ error: 'Could not load claim details.' });
      if (!claim) return res.status(404).json({ error: 'Claim not found.' });
      if (claim.claimant_id !== req.user.id && claim.poster_id !== req.user.id) {
        return res.status(403).json({ error: 'You cannot access this claim.' });
      }
      const approved = claim.status === 'APPROVED';
      res.json({
        ...claim,
        poster_contact: approved ? claim.poster_contact : null,
        claimant_contact: approved ? claim.claimant_contact : null
      });
    }
  );
});

app.post('/api/claims/:id/messages', authenticateToken, (req, res) => {
  const { body } = req.body;
  if (!body || !body.trim()) return res.status(400).json({ error: 'Message cannot be empty.' });

  db.get(
    `SELECT c.claimant_id, i.poster_id FROM claims c
     JOIN items i ON i.id = c.item_id WHERE c.id = ?`,
    [req.params.id],
    (lookupError, claim) => {
      if (lookupError) return res.status(500).json({ error: 'Failed to send message.' });
      if (!claim) return res.status(404).json({ error: 'Claim not found.' });
      if (claim.claimant_id !== req.user.id && claim.poster_id !== req.user.id) {
        return res.status(403).json({ error: 'You cannot access this claim thread.' });
      }
      db.run(
        `INSERT INTO messages (claim_id, sender_id, sender_name, body) VALUES (?, ?, ?, ?)`,
        [req.params.id, req.user.id, req.user.name, body.trim()],
        function (err) {
          if (err) return res.status(500).json({ error: 'Failed to send message.' });
          res.json({ id: this.lastID, sender_name: req.user.name, body: body.trim() });
        }
      );
    }
  );
});

app.post('/api/items/:id/reunite', authenticateToken, (req, res) => {
  const { code } = req.body;
  db.get(`SELECT * FROM items WHERE id = ?`, [req.params.id], (err, item) => {
    if (err) return res.status(500).json({ error: 'Could not load item.' });
    if (!item) return res.status(404).json({ error: 'Item not found.' });
    if (item.poster_id !== req.user.id) return res.status(403).json({ error: 'Only the poster can resolve this item.' });
    if (item.reunion_code !== String(code).trim()) {
      return res.status(400).json({ error: 'Invalid 4-digit Reunion Code.' });
    }
    db.run(`UPDATE items SET status = 'RESOLVED' WHERE id = ?`, [req.params.id], (updateError) => {
      if (updateError) return res.status(500).json({ error: 'Could not resolve item.' });
      db.run(
        `UPDATE claims SET status = 'REJECTED', reviewed_at = CURRENT_TIMESTAMP
         WHERE item_id = ? AND status = 'PENDING'`,
        [req.params.id],
        (claimError) => {
          if (claimError) return res.status(500).json({ error: 'Item resolved, but claims could not be closed.' });
          res.json({ message: 'Item officially marked as resolved.' });
        }
      );
    });
  });
});

initializeDatabase((err) => {
  if (err) {
    console.error('Database initialization failed:', err.message);
    db.close();
    process.exitCode = 1;
    return;
  }
  app.listen(PORT, () => {
    console.log(`FoundIt Campus Full-Stack Server running at http://localhost:${PORT}`);
  });
});