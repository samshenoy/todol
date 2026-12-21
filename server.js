const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const nodemailer = require('nodemailer');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'CHANGE_THIS_SECRET_BEFORE_DEPLOYMENT';

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const calendarSettingsSchema = new mongoose.Schema({
  weekStart: { type: String, enum: ['sunday', 'monday'], default: 'sunday' },
  timeFormat: { type: String, enum: ['12h', '24h'], default: '12h' },
  defaultView: { type: String, enum: ['month', 'week'], default: 'month' },
  showCompleted: { type: Boolean, default: true },
  accent: { type: String, default: '#8665f6', maxlength: 20 }
}, { _id: false });

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  theme: { type: String, enum: ['light', 'dark'], default: 'dark' },
  calendarSettings: { type: calendarSettingsSchema, default: () => ({}) },
  calendarFeedToken: { type: String, index: true, sparse: true },
  resetTokenHash: String,
  resetTokenExpires: Date
}, { timestamps: true });

const listSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 50 },
  color: { type: String, default: '#8065f6' }
}, { timestamps: true });

const taskSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  listId: { type: mongoose.Schema.Types.ObjectId, ref: 'List', required: true },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  notes: { type: String, default: '', maxlength: 2000 },
  dueAt: { type: Date, default: null },
  priority: { type: String, enum: ['low', 'medium', 'high', 'urgent'], default: 'medium' },
  completed: { type: Boolean, default: false },
  notifiedAt: { type: Date, default: null }
}, { timestamps: true });

const User = mongoose.model('User', userSchema);
const List = mongoose.model('List', listSchema);
const Task = mongoose.model('Task', taskSchema);

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  try {
    req.user = jwt.verify(h.startsWith('Bearer ') ? h.slice(7) : '', JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Please log in again.' });
  }
}

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function hasConfiguredSmtp() {
  const host = (process.env.SMTP_HOST || '').trim();
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  if (!host || !user || !pass) return false;
  if (host === 'smtp.example.com' || user === 'your-smtp-user' || pass === 'your-smtp-password') return false;
  return true;
}

function publicCalendarSettings(cs) {
  const s = cs || {};
  return {
    weekStart: s.weekStart === 'monday' ? 'monday' : 'sunday',
    timeFormat: s.timeFormat === '24h' ? '24h' : '12h',
    defaultView: s.defaultView === 'week' ? 'week' : 'month',
    showCompleted: s.showCompleted !== false,
    accent: /^#[0-9a-fA-F]{6}$/.test(s.accent || '') ? s.accent : '#8665f6'
  };
}

function publicUser(u) {
  return {
    name: u.name,
    email: u.email,
    theme: u.theme,
    calendarSettings: publicCalendarSettings(u.calendarSettings)
  };
}

app.post('/api/auth/signup', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!name || !email || !/^\S+@\S+\.\S+$/.test(email) || password.length < 8) {
    return res.status(400).json({ error: 'Enter your name, a valid email and a password of at least 8 characters.' });
  }
  if (await User.findOne({ email })) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }
  const user = await User.create({ name, email, passwordHash: await bcrypt.hash(password, 12) });
  await List.insertMany(['Personal', 'Chores', 'College'].map(n => ({ userId: user._id, name: n })));
  const token = jwt.sign({ id: user._id.toString() }, JWT_SECRET, { expiresIn: '7d' });
  res.status(201).json({ token, user: publicUser(user) });
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const email = String(body.email || '').trim().toLowerCase();
  const user = await User.findOne({ email });
  if (!user || !(await bcrypt.compare(String(body.password || ''), user.passwordHash))) {
    return res.status(401).json({ error: 'Incorrect email or password.' });
  }
  const token = jwt.sign({ id: user._id.toString() }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: publicUser(user) });
}));

app.get('/api/auth/me', auth, asyncRoute(async (req, res) => {
  const u = await User.findById(req.user.id).select('name email theme calendarSettings');
  if (!u) return res.status(404).json({ error: 'Account not found.' });
  res.json(publicUser(u));
}));

app.post('/api/auth/forgot-password', asyncRoute(async (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  if (!email) {
    return res.status(400).json({ error: 'Enter your account email.' });
  }
  const user = await User.findOne({ email });
  if (!user) {
    return res.json({ message: 'If that email exists, reset instructions can be sent.' });
  }

  const token = crypto.randomBytes(24).toString('hex');
  user.resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
  user.resetTokenExpires = new Date(Date.now() + 30 * 60 * 1000);
  await user.save();

  let response = { message: 'If that email exists, reset instructions can be sent.' };
  if (hasConfiguredSmtp()) {
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST.trim(),
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user: process.env.SMTP_USER.trim(), pass: process.env.SMTP_PASS }
    });
    const link = (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '') + '/reset?email=' + encodeURIComponent(user.email) + '&token=' + token;
    const safeName = String(user.name || 'there').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    try {
      await transport.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: user.email,
        subject: 'Reset your Daylist password',
        text: [
          `Hi ${user.name || 'there'},`,
          '',
          'We received a request to reset your Daylist password. This code expires in 30 minutes.',
          '',
          `Reset token (copy into the Daylist app):`,
          token,
          '',
          `Or reset in your browser:`,
          link,
          '',
          'If you did not request this, you can safely ignore this email.'
        ].join('\n'),
        html: `
          <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#111024;color:#f3f1ff;border-radius:14px;">
            <h2 style="margin:0 0 8px;color:#b19cff;">Reset your Daylist password</h2>
            <p style="margin:0 0 16px;color:#c9c5e0;">Hi ${safeName}, we received a request to reset your password. This token expires in <strong>30 minutes</strong>.</p>
            <p style="margin:0 0 6px;font-size:12px;letter-spacing:1px;color:#9b97b7;">RESET TOKEN (COPY INTO DAYLIST)</p>
            <div style="padding:12px 14px;background:#1b1931;border:1px solid #302c4e;border-radius:10px;font-family:monospace;font-size:14px;word-break:break-all;color:#ffffff;">${token}</div>
            <p style="margin:18px 0 12px;color:#c9c5e0;">Or open this link if you use Daylist in a browser:</p>
            <a href="${link}" style="display:inline-block;padding:11px 18px;background:#8665f6;color:#ffffff;text-decoration:none;border-radius:9px;font-weight:bold;">Reset password</a>
            <p style="margin:20px 0 0;font-size:12px;color:#9b97b7;">If you did not request this, you can safely ignore this email.</p>
          </div>
        `
      });
    } catch (err) {
      console.error('Failed to send password reset email:', err.message);
      return res.status(502).json({ error: 'Could not send reset email. Check your SMTP settings.' });
    }
  } else if (process.env.NODE_ENV !== 'production' || process.env.DAYLIST_DESKTOP === '1') {
    response = { ...response, resetToken: token };
  }
  res.json(response);
}));

app.post('/api/auth/reset-password', asyncRoute(async (req, res) => {
  const { email, token, password } = req.body || {};
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const rawToken = String(token || '').trim();
  const newPassword = String(password || '');

  if (!normalizedEmail) {
    return res.status(400).json({ error: 'Account email is required.' });
  }
  if (!rawToken) {
    return res.status(400).json({ error: 'Reset token is required.' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  }

  const hash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const user = await User.findOne({
    email: normalizedEmail,
    resetTokenHash: hash,
    resetTokenExpires: { $gt: new Date() }
  });
  if (!user) {
    return res.status(400).json({ error: 'Reset token is invalid or expired.' });
  }

  user.passwordHash = await bcrypt.hash(newPassword, 12);
  user.resetTokenHash = undefined;
  user.resetTokenExpires = undefined;
  await user.save();
  res.json({ message: 'Password updated. Please log in.' });
}));

app.delete('/api/account', auth, asyncRoute(async (req, res) => {
  const { password } = req.body || {};
  if (!password) {
    return res.status(400).json({ error: 'Enter your password to confirm account deletion.' });
  }
  const user = await User.findById(req.user.id);
  if (!user || !(await bcrypt.compare(String(password), user.passwordHash))) {
    return res.status(401).json({ error: 'Password confirmation failed.' });
  }
  await Promise.all([
    Task.deleteMany({ userId: user._id }),
    List.deleteMany({ userId: user._id }),
    User.deleteOne({ _id: user._id })
  ]);
  res.json({ message: 'Account and associated data deleted.' });
}));

app.get('/api/settings', auth, asyncRoute(async (req, res) => {
  const u = await User.findById(req.user.id).select('theme calendarSettings');
  if (!u) return res.status(404).json({ error: 'Account not found.' });
  res.json({ theme: u.theme, calendarSettings: publicCalendarSettings(u.calendarSettings) });
}));

app.patch('/api/settings', auth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const updates = {};
  if (body.theme !== undefined) {
    if (!['light', 'dark'].includes(body.theme)) {
      return res.status(400).json({ error: 'Invalid theme.' });
    }
    updates.theme = body.theme;
  }
  if (body.calendarSettings !== undefined) {
    const cs = body.calendarSettings || {};
    if (cs.weekStart !== undefined) {
      if (!['sunday', 'monday'].includes(cs.weekStart)) {
        return res.status(400).json({ error: 'Invalid week start setting.' });
      }
      updates['calendarSettings.weekStart'] = cs.weekStart;
    }
    if (cs.timeFormat !== undefined) {
      if (!['12h', '24h'].includes(cs.timeFormat)) {
        return res.status(400).json({ error: 'Invalid time format setting.' });
      }
      updates['calendarSettings.timeFormat'] = cs.timeFormat;
    }
    if (cs.defaultView !== undefined) {
      if (!['month', 'week'].includes(cs.defaultView)) {
        return res.status(400).json({ error: 'Invalid default calendar view.' });
      }
      updates['calendarSettings.defaultView'] = cs.defaultView;
    }
    if (cs.showCompleted !== undefined) {
      updates['calendarSettings.showCompleted'] = Boolean(cs.showCompleted);
    }
    if (cs.accent !== undefined) {
      if (!/^#[0-9a-fA-F]{6}$/.test(String(cs.accent))) {
        return res.status(400).json({ error: 'Invalid calendar accent color.' });
      }
      updates['calendarSettings.accent'] = String(cs.accent);
    }
  }
  if (!Object.keys(updates).length) {
    return res.status(400).json({ error: 'No valid settings provided.' });
  }
  const u = await User.findByIdAndUpdate(req.user.id, { $set: updates }, { new: true }).select('theme calendarSettings');
  if (!u) return res.status(404).json({ error: 'Account not found.' });
  res.json({ theme: u.theme, calendarSettings: publicCalendarSettings(u.calendarSettings) });
}));

app.get('/api/lists', auth, asyncRoute(async (req, res) => {
  res.json(await List.find({ userId: req.user.id }).sort({ createdAt: 1 }));
}));

app.post('/api/lists', auth, asyncRoute(async (req, res) => {
  const name = String((req.body && req.body.name) || '').trim();
  if (!name) return res.status(400).json({ error: 'List name is required.' });
  res.status(201).json(await List.create({ userId: req.user.id, name, color: (req.body && req.body.color) || '#8065f6' }));
}));

app.patch('/api/lists/:id', auth, asyncRoute(async (req, res) => {
  const list = await List.findOneAndUpdate(
    { _id: req.params.id, userId: req.user.id },
    { name: String((req.body && req.body.name) || '').trim() },
    { new: true, runValidators: true }
  );
  if (!list) return res.status(404).json({ error: 'List not found.' });
  res.json(list);
}));

app.delete('/api/lists/:id', auth, asyncRoute(async (req, res) => {
  const list = await List.findOne({ _id: req.params.id, userId: req.user.id });
  if (!list) return res.status(404).json({ error: 'List not found.' });
  const count = await Task.countDocuments({ listId: list._id, userId: req.user.id });
  if (count) return res.status(400).json({ error: 'Move or delete tasks in this list before deleting it.' });
  await list.deleteOne();
  res.json({ message: 'List deleted.' });
}));

app.get('/api/tasks', auth, asyncRoute(async (req, res) => {
  const q = { userId: req.user.id };
  if (req.query.listId) q.listId = req.query.listId;
  if (req.query.priority) q.priority = req.query.priority;
  if (req.query.status === 'completed') q.completed = true;
  if (req.query.status === 'pending') q.completed = false;
  if (req.query.search) {
    q.title = { $regex: String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  }
  res.json(await Task.find(q).sort({ dueAt: 1, createdAt: -1 }));
}));

app.post('/api/tasks', auth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const title = String(body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Task title is required.' });
  const list = await List.findOne({ _id: body.listId, userId: req.user.id });
  if (!list) return res.status(400).json({ error: 'Choose a valid list.' });
  const task = await Task.create({
    userId: req.user.id,
    listId: list._id,
    title,
    notes: body.notes || '',
    dueAt: body.dueAt || null,
    priority: body.priority || 'medium'
  });
  res.status(201).json(task);
}));

app.patch('/api/tasks/:id', auth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const allowed = {};
  for (const k of ['title', 'notes', 'dueAt', 'priority', 'completed']) {
    if (body[k] !== undefined) allowed[k] = body[k];
  }
  if (body.listId) {
    const list = await List.findOne({ _id: body.listId, userId: req.user.id });
    if (!list) return res.status(400).json({ error: 'Invalid list.' });
    allowed.listId = list._id;
  }
  const task = await Task.findOneAndUpdate(
    { _id: req.params.id, userId: req.user.id },
    allowed,
    { new: true, runValidators: true }
  );
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  res.json(task);
}));

app.delete('/api/tasks/:id', auth, asyncRoute(async (req, res) => {
  const t = await Task.findOneAndDelete({ _id: req.params.id, userId: req.user.id });
  if (!t) return res.status(404).json({ error: 'Task not found.' });
  res.json({ message: 'Task deleted.' });
}));

function icsEscape(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function icsDate(dt) {
  return new Date(dt).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function buildIcs(taskDocs, listNameMap, calName = 'Daylist Tasks') {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Daylist//Task Reminders//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEscape(calName)}`
  ];
  const stamp = icsDate(new Date());
  for (const t of taskDocs) {
    if (!t.dueAt) continue;
    const start = new Date(t.dueAt);
    const end = new Date(start.getTime() + 30 * 60 * 1000);
    const listName = listNameMap.get(String(t.listId)) || 'Tasks';
    const descParts = [`List: ${listName}`, `Priority: ${t.priority || 'medium'}`];
    if (t.notes) descParts.push(t.notes);
    lines.push(
      'BEGIN:VEVENT',
      `UID:daylist-${t._id}@daylist.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsDate(start)}`,
      `DTEND:${icsDate(end)}`,
      `SUMMARY:${icsEscape(t.title)}`,
      `DESCRIPTION:${icsEscape(descParts.join('\n'))}`,
      'STATUS:CONFIRMED',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${icsEscape('Upcoming: ' + t.title)}`,
      'TRIGGER:-PT10M',
      'END:VALARM',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${icsEscape('Due now: ' + t.title)}`,
      'TRIGGER:PT0M',
      'END:VALARM',
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

function buildFeedUrl(req, feedToken) {
  const base = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  return `${base}/api/calendar.ics?token=${encodeURIComponent(feedToken)}`;
}

app.get('/api/calendar/feed-url', auth, asyncRoute(async (req, res) => {
  const u = await User.findById(req.user.id);
  if (!u) return res.status(404).json({ error: 'Account not found.' });
  if (!u.calendarFeedToken) {
    u.calendarFeedToken = crypto.randomBytes(24).toString('hex');
    await u.save();
  }
  res.json({ token: u.calendarFeedToken, feedUrl: buildFeedUrl(req, u.calendarFeedToken) });
}));

app.post('/api/calendar/feed-url/rotate', auth, asyncRoute(async (req, res) => {
  const u = await User.findById(req.user.id);
  if (!u) return res.status(404).json({ error: 'Account not found.' });
  u.calendarFeedToken = crypto.randomBytes(24).toString('hex');
  await u.save();
  res.json({ token: u.calendarFeedToken, feedUrl: buildFeedUrl(req, u.calendarFeedToken) });
}));

app.get('/api/calendar/export.ics', auth, asyncRoute(async (req, res) => {
  const [userLists, userTasks] = await Promise.all([
    List.find({ userId: req.user.id }).lean(),
    Task.find({ userId: req.user.id, completed: false, dueAt: { $ne: null } }).sort({ dueAt: 1 }).lean()
  ]);
  const listNameMap = new Map(userLists.map(l => [String(l._id), l.name]));
  const ics = buildIcs(userTasks, listNameMap);
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="daylist-tasks.ics"');
  res.send(ics);
}));

app.get('/api/calendar.ics', asyncRoute(async (req, res) => {
  const feedToken = String(req.query.token || '').trim();
  if (!feedToken) return res.status(401).json({ error: 'Missing calendar feed token.' });
  const u = await User.findOne({ calendarFeedToken: feedToken }).select('_id name');
  if (!u) return res.status(401).json({ error: 'Invalid calendar feed token.' });
  const [userLists, userTasks] = await Promise.all([
    List.find({ userId: u._id }).lean(),
    Task.find({ userId: u._id, completed: false, dueAt: { $ne: null } }).sort({ dueAt: 1 }).lean()
  ]);
  const listNameMap = new Map(userLists.map(l => [String(l._id), l.name]));
  const ics = buildIcs(userTasks, listNameMap, `${u.name}'s Daylist`);
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(ics);
}));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected' });
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.message || 'Server error.' });
});

if (require.main === module) {
  if (!process.env.MONGODB_URI) {
    console.error('Missing MONGODB_URI. Configure MongoDB Atlas in .env');
    process.exit(1);
  }
  mongoose.connect(process.env.MONGODB_URI)
    .then(() => app.listen(PORT, '0.0.0.0', () => console.log(`Daylist running on ${PORT}`)))
    .catch(e => {
      console.error('MongoDB connection failed:', e.message);
      process.exit(1);
    });
}

module.exports = { app, User, List, Task, hasConfiguredSmtp, buildIcs };
