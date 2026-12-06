require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const app = express();
const PORT = process.env.PORT || 5000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '2826';

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) =>res.send('Server is running'));
// ==========================================
// 1. INITIALIZE RELATIONAL SQLITE DATABASE
// ==========================================
const db = new DatabaseSync(path.join(__dirname, 'rathna_database.sqlite'));
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS rathna_clients (
    client_id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    phone TEXT UNIQUE NOT NULL,
    email TEXT,
    location TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS rathna_staff (
    staff_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    department TEXT NOT NULL,
    role TEXT NOT NULL,
    phone TEXT NOT NULL,
    active INTEGER DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS rathna_inquiries (
    inquiry_id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    assigned_staff_id TEXT,
    department TEXT NOT NULL,
    service_type TEXT,
    plot_area TEXT,
    message TEXT NOT NULL,
    status TEXT DEFAULT 'New Message',
    is_read INTEGER DEFAULT 0,
    admin_notes TEXT DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (client_id) REFERENCES rathna_clients(client_id),
    FOREIGN KEY (assigned_staff_id) REFERENCES rathna_staff(staff_id)
  );
`);

// Seed default Survey & Architecture department leads if table is empty
const staffCount = db.prepare('SELECT COUNT(*) AS count FROM rathna_staff').get().count;
if (staffCount === 0) {
  const insertStaff = db.prepare(`
    INSERT INTO rathna_staff (staff_id, name, department, role, phone)
    VALUES (?, ?, ?, ?, ?)
  `);
  insertStaff.run('STF-SURV-01', 'Rathna Survey Lead', 'Land Survey', 'Chief Land Surveyor', process.env.SURVEY_PHONE || '7598691350');
  insertStaff.run('STF-ARCH-01', 'Rathna Principal Architect', 'Architecture', 'Principal Architect', process.env.ARCHITECTURE_PHONE || '7010191350');
}

// Helper: Admin Authentication Middleware
function requireAdmin(req, res, next) {
  const providedPassword = req.headers['x-admin-password'];
  if (!providedPassword || providedPassword !== ADMIN_PASSWORD) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Invalid Admin Password' });
  }
  next();
}

// ==========================================
// 2. PUBLIC API ROUTES (VISITORS FROM GOOGLE)
// ==========================================

// Submit a new visitor message or consultation request
app.post('/api/messages', (req, res) => {
  try {
    const { name, phone, email, location, department, service, plotArea, message } = req.body;

    if (!name || !phone || !message) {
      return res.status(400).json({ success: false, error: 'Name, mobile number, and message are required.' });
    }

    const cleanPhone = String(phone).replace(/\D/g, '').slice(-10);
    const dept = department && department.toLowerCase().includes('arch') ? 'Architecture' : 'Land Survey';

    // Step A: Find or create client in rathna_clients
    let client = db.prepare('SELECT * FROM rathna_clients WHERE phone = ?').get(cleanPhone);
    let clientId;

    if (client) {
      clientId = client.client_id;
      db.prepare(`
        UPDATE rathna_clients
        SET full_name = ?, email = COALESCE(NULLIF(?, ''), email), location = COALESCE(NULLIF(?, ''), location)
        WHERE client_id = ?
      `).run(name.trim(), email || '', location || '', clientId);
    } else {
      clientId = 'CLI-' + Math.floor(10000 + Math.random() * 90000);
      db.prepare(`
        INSERT INTO rathna_clients (client_id, full_name, phone, email, location)
        VALUES (?, ?, ?, ?, ?)
      `).run(clientId, name.trim(), cleanPhone, email || '', location || '');
    }

    // Step B: Auto-assign specialist from rathna_staff
    const assignedStaff = db.prepare('SELECT staff_id, name, phone FROM rathna_staff WHERE department = ? AND active = 1 LIMIT 1').get(dept);
    const assignedStaffId = assignedStaff ? assignedStaff.staff_id : null;

    // Step C: Insert joined inquiry record
    const inquiryId = 'RSA-2026-' + Math.floor(1000 + Math.random() * 9000);
    db.prepare(`
      INSERT INTO rathna_inquiries (
        inquiry_id, client_id, assigned_staff_id, department, service_type, plot_area, message
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      inquiryId,
      clientId,
      assignedStaffId,
      dept,
      service || 'General Consultation',
      plotArea || 'Not specified',
      message.trim()
    );

    res.status(201).json({
      success: true,
      inquiryId,
      clientId,
      department: dept,
      assignedSpecialist: assignedStaff || null,
      message: 'Message delivered to Rathna Survey & Architects Admin.'
    });
  } catch (err) {
    console.error('Error saving message:', err);
    res.status(500).json({ success: false, error: 'Server failed to save message.' });
  }
});

// Public Tracking Lookup by Inquiry ID (RSA-2026-XXXX) or Client Phone
app.get('/api/track/:query', (req, res) => {
  try {
    const q = req.params.query.trim();
    const cleanPhone = q.replace(/\D/g, '').slice(-10);

    const records = db.prepare(`
      SELECT
        i.inquiry_id,
        i.department,
        i.service_type,
        i.plot_area,
        i.status,
        i.created_at,
        c.client_id,
        c.full_name,
        c.location,
        s.name AS specialist_name,
        s.role AS specialist_role,
        s.phone AS specialist_phone
      FROM rathna_inquiries i
      INNER JOIN rathna_clients c ON i.client_id = c.client_id
      LEFT JOIN rathna_staff s ON i.assigned_staff_id = s.staff_id
      WHERE UPPER(i.inquiry_id) = UPPER(?) OR (LENGTH(?) >= 10 AND c.phone = ?)
      ORDER BY i.created_at DESC
    `).all(q, cleanPhone, cleanPhone);

    res.json({ success: true, records });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Lookup failed.' });
  }
});

// ==========================================
// 3. ADMIN API ROUTES (PASSWORD: 2026)
// ==========================================

// Verify Admin Login
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body;
  if (password === ADMIN_PASSWORD) {
    return res.json({ success: true, message: 'Admin Command Center unlocked.' });
  }
  return res.status(401).json({ success: false, error: 'Incorrect Admin password.' });
});

// Get Full Joined Dashboard Data (Inquiries + Clients + Staff)
app.get('/api/admin/dashboard', requireAdmin, (req, res) => {
  try {
    const inquiries = db.prepare(`
      SELECT
        i.*,
        c.full_name AS client_name,
        c.phone AS client_phone,
        c.email AS client_email,
        c.location AS client_location,
        s.name AS specialist_name,
        s.phone AS specialist_phone
      FROM rathna_inquiries i
      INNER JOIN rathna_clients c ON i.client_id = c.client_id
      LEFT JOIN rathna_staff s ON i.assigned_staff_id = s.staff_id
      ORDER BY i.created_at DESC
    `).all();

    const clients = db.prepare(`
      SELECT
        c.*,
        COUNT(i.inquiry_id) AS total_projects
      FROM rathna_clients c
      LEFT JOIN rathna_inquiries i ON c.client_id = i.client_id
      GROUP BY c.client_id
      ORDER BY c.created_at DESC
    `).all();

    const staff = db.prepare(`
      SELECT
        s.*,
        COUNT(i.inquiry_id) AS assigned_projects
      FROM rathna_staff s
      LEFT JOIN rathna_inquiries i ON s.staff_id = i.assigned_staff_id
      GROUP BY s.staff_id
    `).all();

    const unreadCount = inquiries.filter(row => row.is_read === 0).length;

    res.json({
      success: true,
      stats: {
        totalInquiries: inquiries.length,
        unreadMessages: unreadCount,
        totalClients: clients.length,
        surveyCount: inquiries.filter(r => r.department === 'Land Survey').length,
        architectureCount: inquiries.filter(r => r.department === 'Architecture').length
      },
      inquiries,
      clients,
      staff
    });
  } catch (err) {
    console.error('Admin dashboard error:', err);
    res.status(500).json({ success: false, error: 'Failed to load dashboard data.' });
  }
});

// Update Inquiry Status, Assigned Staff, Read State, or Admin Notes
app.patch('/api/admin/inquiries/:id', requireAdmin, (req, res) => {
  try {
    const { id } = req.params;
    const { status, assigned_staff_id, admin_notes, is_read } = req.body;

    const existing = db.prepare('SELECT * FROM rathna_inquiries WHERE inquiry_id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Inquiry not found.' });
    }

    db.prepare(`
      UPDATE rathna_inquiries
      SET
        status = ?,
        assigned_staff_id = ?,
        admin_notes = ?,
        is_read = ?
      WHERE inquiry_id = ?
    `).run(
      status ?? existing.status,
      assigned_staff_id ?? existing.assigned_staff_id,
      admin_notes ?? existing.admin_notes,
      typeof is_read === 'number' ? is_read : existing.is_read,
      id
    );

    res.json({ success: true, message: 'Inquiry updated in database.' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to update inquiry.' });
  }
});

// Add a New Staff Member / Specialist
app.post('/api/admin/staff', requireAdmin, (req, res) => {
  try {
    const { name, department, role, phone } = req.body;
    if (!name || !department || !phone) {
      return res.status(400).json({ success: false, error: 'Name, department, and phone are required.' });
    }
    const staffId = 'STF-' + Math.floor(1000 + Math.random() * 9000);
    db.prepare(`
      INSERT INTO rathna_staff (staff_id, name, department, role, phone)
      VALUES (?, ?, ?, ?, ?)
    `).run(staffId, name.trim(), department, role || 'Field Engineer', phone.trim());

    res.status(201).json({ success: true, staffId });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to add staff member.' });
  }
});

// Export All Joined Inquiries as CSV for Excel
app.get('/api/admin/export-csv', requireAdmin, (req, res) => {
  const rows = db.prepare(`
    SELECT
      i.inquiry_id, i.created_at, i.department, i.service_type, i.plot_area, i.status,
      c.client_id, c.full_name, c.phone, c.location,
      s.name AS specialist, i.message, i.admin_notes
    FROM rathna_inquiries i
    INNER JOIN rathna_clients c ON i.client_id = c.client_id
    LEFT JOIN rathna_staff s ON i.assigned_staff_id = s.staff_id
    ORDER BY i.created_at DESC
  `).all();

  const headers = ['Tracking ID', 'Date', 'Department', 'Service', 'Plot Area', 'Status', 'Client ID', 'Client Name', 'Phone', 'Location', 'Assigned Specialist', 'Message', 'Admin Notes'];
  const escapeCSV = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const csvLines = [
    headers.join(','),
    ...rows.map(r => [
      r.inquiry_id, r.created_at, r.department, r.service_type, r.plot_area, r.status,
      r.client_id, r.full_name, r.phone, r.location, r.specialist, r.message, r.admin_notes
    ].map(escapeCSV).join(','))
  ];

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="rathna-inquiries-2026.csv"');
  res.send(csvLines.join('\n'));
});

// Fallback route to serve the frontend website
app.get('/{*splat}', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Rathna Survey & Architects Server running on http://localhost:${PORT}`);
});