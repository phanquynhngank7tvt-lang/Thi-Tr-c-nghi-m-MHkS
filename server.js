'use strict';
const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const { Redis } = require('@upstash/redis');

const app = express();
const port = process.env.PORT || 10000;
if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
  console.error('Missing UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN');
  process.exit(1);
}
const redis = Redis.fromEnv();
const DB_KEY = 'thi-trac-nghiem:database:v2';
const sessions = new Map();
const attempts = new Map();
const SESSION_TTL = 8 * 60 * 60 * 1000;

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '28mb', strict: true }));
app.use(express.static(path.join(__dirname, 'public'), { etag: true, maxAge: '1h' }));

function emptyDb() {
  return { questions: [], exams: [], candidates: [], results: [], materials: [], appeals: [], audit: [], settings: {} };
}
async function readDb() {
  const value = await redis.get(DB_KEY);
  return value || emptyDb();
}
function sanitizeDb(input) {
  const db = input && typeof input === 'object' ? input : {};
  const settings = { ...(db.settings || {}) };
  delete settings.teacherCode; delete settings.geminiKey; delete settings.apiKey;
  return {
    questions: Array.isArray(db.questions) ? db.questions : [],
    exams: Array.isArray(db.exams) ? db.exams : [],
    candidates: Array.isArray(db.candidates) ? db.candidates : [],
    results: Array.isArray(db.results) ? db.results : [],
    materials: Array.isArray(db.materials) ? db.materials : [],
    appeals: Array.isArray(db.appeals) ? db.appeals : [],
    audit: Array.isArray(db.audit) ? db.audit : [],
    settings
  };
}
async function writeDb(input) {
  const safe = sanitizeDb(input);
  // Hợp nhất kết quả hiện có để một lần lưu quản trị không vô tình xóa bài vừa nộp từ thiết bị khác.
  const old = await redis.get(DB_KEY);
  if (old && Array.isArray(old.results)) {
    const byId = new Map(old.results.map(r => [String(r.id), r]));
    for (const r of safe.results) byId.set(String(r.id), r);
    safe.results = [...byId.values()];
  }
  await redis.set(DB_KEY, safe);
  return safe;
}
function norm(v) { return String(v ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi-VN'); }
function gradeKnownAnswers(db, result) {
  const questions = new Map((db.questions || []).map(q => [String(q.id), q]));
  for (const d of result.details || []) {
    const q = questions.get(String(d.questionId || '')); if (!q) continue;
    if (q.type === 'true_false_multi') {
      const master = new Map((q.statements || []).map(st => [String(st.key).toLowerCase(), String(st.correct || '').toLowerCase()]));
      for (const st of d.statements || []) { const answerKey = master.get(String(st.key).toLowerCase()); if (answerKey === 'true' || answerKey === 'false') { st.correct = answerKey; st.graded = true; st.isCorrect = String(st.answer) === answerKey; } else { st.correct = null; st.graded = false; st.isCorrect = false; st.aiSuggestedCorrect = null; st.aiConfidence = 'low'; } }
      d.graded = (d.statements || []).every(st => st.correct === 'true' || st.correct === 'false');
      d.isCorrect = d.graded && (d.statements || []).every(st => st.answer === st.correct);
    } else if (q.type === 'short_answer' || q.type === 'essay') {
      const expected = String(q.correctText || '').trim();
      if (q.type === 'short_answer' && expected) { d.correct = expected; d.correctLabel = expected; d.graded = norm(d.answer) === norm(expected); d.isCorrect = d.graded; }
      else if (q.type === 'essay') { d.graded = false; d.isCorrect = false; }
    } else if (q.correct) {
      const expected = String(q.correct).trim(); d.correct = expected; d.graded = true; d.isCorrect = String(d.answer || '') === expected;
      if (q.type === 'true_false') d.correctLabel = expected === 'true' ? 'Đúng' : 'Sai';
      else { const opt = (d.displayOptions || []).find(o => String(o.key) === expected); d.correctLabel = opt ? `${opt.label || expected}. ${opt.value || ''}` : `${expected}. ${(q.options || {})[expected] || ''}`; }
    } else if (q.type !== 'short_answer' && q.type !== 'essay' && q.type !== 'true_false_multi') {
      // Không tin điểm do trình duyệt tự gửi nếu ngân hàng không có đáp án chuẩn.
      d.graded = false; d.isCorrect = false; d.correct = null; d.correctLabel = 'Chưa xác định – giáo viên cần xác nhận'; d.aiSuggestedCorrect = null;
    }
  }
  let total = 0, graded = 0, score = 0;
  for (const d of result.details || []) {
    if (d.type === 'true_false_multi') { for (const st of d.statements || []) { total++; if (st.correct === 'true' || st.correct === 'false') { graded++; if (st.answer === st.correct) score++; } } }
    else { total++; if (d.graded) { graded++; if (d.isCorrect) score++; } }
  }
  result.total = total; result.graded = graded; result.ungraded = Math.max(0, total - graded); result.score = score; result.score10 = total ? score / total * 10 : 0;
  return result;
}
function createSession(role, data = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { role, ...data, expiresAt: Date.now() + SESSION_TTL });
  return token;
}
function auth(req, role) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const session = sessions.get(token);
  if (!session || session.expiresAt < Date.now() || (role && session.role !== role)) {
    if (token) sessions.delete(token);
    return null;
  }
  session.expiresAt = Date.now() + SESSION_TTL;
  return session;
}
function rateLimit(req, key, max = 30, windowMs = 60000) {
  const id = `${req.ip}:${key}`;
  const now = Date.now();
  const item = attempts.get(id);
  if (!item || item.until < now) { attempts.set(id, { count: 1, until: now + windowMs }); return true; }
  item.count++;
  return item.count <= max;
}
function publicQuestion(q) {
  const copy = { ...q };
  for (const key of ['correct', 'correctText', 'rubric', 'answerKey', 'solution', 'teacherNote']) delete copy[key];
  if (Array.isArray(copy.statements)) copy.statements = copy.statements.map(st => {
    const clean = { ...st }; delete clean.correct; delete clean.answer; return clean;
  });
  return copy;
}
function publicDb(db) {
  return {
    questions: (db.questions || []).map(publicQuestion),
    exams: db.exams || [],
    candidates: [], results: [], materials: db.materials || [],
    appeals: [], audit: [],
    settings: { geminiModel: db.settings?.geminiModel || 'gemini-helium' }
  };
}

async function aiGradeUnknown(db, result) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return result;
  const questions = new Map((db.questions || []).map(q => [String(q.id), q]));
  const pending = [];
  (result.details || []).forEach((d, index) => {
    const q = questions.get(String(d.questionId || '')); if (!q) return;
    if (q.type === 'true_false_multi') {
      if ((d.statements || []).some(st => !['true','false'].includes(String(st.correct)))) pending.push({ index, q, d });
    } else if (['multiple','true_false'].includes(q.type) && !q.correct) pending.push({ index, q, d });
  });
  if (!pending.length) return result;
  const payload = pending.map(({ index, q }) => ({ index, type: q.type === 'true_false_multi' ? 'true_false_multi' : q.type === 'true_false' ? 'true_false' : 'multiple_choice', question: q.text, options: q.options || {}, statements: (q.statements || []).map(st => ({ key: st.key, text: st.text })) }));
  const prompt = `Bạn là giáo viên bộ môn. Hãy xác định đáp án chuẩn độc lập từ câu hỏi và dữ kiện. Không suy đoán nếu thiếu căn cứ. Với trắc nghiệm trả về A/B/C/D; đúng sai trả về true/false; đúng sai nhiều ý trả về từng ý. Chỉ dùng confidence=high khi chắc chắn, nếu không trả UNKNOWN và low. Giải thích ngắn bằng tiếng Việt. Dữ liệu: ${JSON.stringify(payload)}`;
  const schema = { type: 'object', properties: { results: { type: 'array', items: { type: 'object', properties: { index: { type: 'integer' }, correct: { type: 'string', enum: ['A','B','C','D','true','false','UNKNOWN'] }, statements: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, correct: { type: 'string', enum: ['true','false','UNKNOWN'] }, confidence: { type: 'string', enum: ['high','medium','low'] } }, required: ['key','correct','confidence'] } }, confidence: { type: 'string', enum: ['high','medium','low'] }, explanation: { type: 'string' } }, required: ['index','correct','statements','confidence','explanation'] } } }, required: ['results'] };
  try {
    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ model: 'gemini-helium', input: prompt, store: false, generation_config: { thinking_level: 'medium' }, response_format: { type: 'text', mime_type: 'application/json', schema } }) });
    const data = await response.json().catch(() => ({})); if (!response.ok) return result;
    let raw = data.output_text || '';
    if (!raw && Array.isArray(data.steps)) raw = data.steps.map(x => x.content?.map?.(p => p.text || '').join('') || x.text || '').join('\n');
    const a = raw.indexOf('{'), b = raw.lastIndexOf('}'); if (a < 0 || b <= a) return result;
    const parsed = JSON.parse(raw.slice(a, b + 1));
    const suggestions = new Map((parsed.results || []).map(x => [Number(x.index), x]));
    for (const { index, q, d } of pending) {
      const suggestion = suggestions.get(index); if (!suggestion) continue;
      const confidence = String(suggestion.confidence || 'low').toLowerCase();
      if (q.type === 'true_false_multi') {
        const byKey = new Map((suggestion.statements || []).map(st => [String(st.key).toLowerCase(), st]));
        for (const st of d.statements || []) {
          if (st.correct === 'true' || st.correct === 'false') continue;
          const pick = byKey.get(String(st.key).toLowerCase());
          if (confidence === 'high' && pick?.confidence === 'high' && ['true','false'].includes(String(pick.correct))) { st.correct = pick.correct; st.graded = true; st.isCorrect = String(st.answer) === pick.correct; st.aiConfidence = 'high'; st.gradedBy = 'Gemini (máy chủ)'; }
        }
        d.graded = (d.statements || []).every(st => st.correct === 'true' || st.correct === 'false');
        d.isCorrect = d.graded && (d.statements || []).every(st => st.answer === st.correct);
      } else {
        const correct = String(suggestion.correct || '').toUpperCase();
        const valid = q.type === 'true_false' ? ['TRUE','FALSE'].includes(correct) : ['A','B','C','D'].includes(correct) && q.options?.[correct];
        if (confidence === 'high' && valid) {
          d.correct = correct.toLowerCase() === 'true' ? 'true' : correct.toLowerCase() === 'false' ? 'false' : correct;
          d.graded = true; d.isCorrect = String(d.answer || '') === d.correct; d.aiConfidence = 'high'; d.gradedBy = 'Gemini (máy chủ)';
          if (q.type === 'true_false') d.correctLabel = d.correct === 'true' ? 'Đúng' : 'Sai';
          else { const opt = (d.displayOptions || []).find(o => String(o.key) === d.correct); d.correctLabel = opt ? `${opt.label || d.correct}. ${opt.value || ''}` : d.correct; }
        }
      }
      if (suggestion.explanation) d.explanation = String(suggestion.explanation).slice(0, 2000);
    }
    let total = 0, graded = 0, score = 0;
    for (const d of result.details || []) { if (d.type === 'true_false_multi') { for (const st of d.statements || []) { total++; if (st.correct === 'true' || st.correct === 'false') { graded++; if (st.answer === st.correct) score++; } } } else { total++; if (d.graded) { graded++; if (d.isCorrect) score++; } } }
    result.total = total; result.graded = graded; result.ungraded = Math.max(0,total-graded); result.score = score; result.score10 = total ? score/total*10 : 0;
  } catch (e) { console.warn('AI grading skipped:', e.message); }
  return result;
}

// Liveness: giữ website có thể mở ngay cả khi Redis tạm thời mất kết nối.
app.get('/api/health', async (_req, res) => {
  let redisStatus = 'disconnected';
  try {
    await redis.ping();
    redisStatus = 'connected';
  } catch (e) {
    console.warn('Redis health check failed:', e.message);
  }
  res.status(200).json({ ok: true, app: 'running', redis: redisStatus, ready: redisStatus === 'connected' });
});

// Readiness: endpoint riêng để kiểm tra đầy đủ cả cơ sở dữ liệu.
app.get('/api/ready', async (_req, res) => {
  try {
    await redis.ping();
    res.json({ ok: true, ready: true, redis: 'connected' });
  } catch (e) {
    console.warn('Redis readiness check failed:', e.message);
    res.status(503).json({ ok: false, ready: false, redis: 'disconnected', error: 'Redis chưa xác thực được. Kiểm tra REST URL và REST Token.' });
  }
});
app.post('/api/teacher/login', async (req, res) => {
  if (!rateLimit(req, 'teacher-login', 10)) return res.status(429).json({ error: 'Bạn thử đăng nhập quá nhiều lần. Hãy chờ một phút.' });
  const expected = process.env.TEACHER_ACCESS_CODE;
  if (!expected || expected.length < 8) return res.status(503).json({ error: 'Máy chủ chưa cấu hình TEACHER_ACCESS_CODE tối thiểu 8 ký tự.' });
  const actual = String(req.body?.code || '');
  const a = Buffer.from(actual), b = Buffer.from(expected);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!ok) return res.status(401).json({ error: 'Mã giáo viên không chính xác.' });
  res.json({ token: createSession('teacher') });
});
app.get('/api/admin/db', async (req, res) => {
  if (!auth(req, 'teacher')) return res.status(401).json({ error: 'Phiên giáo viên hết hạn. Hãy đăng nhập lại.' });
  try {
    const stored = await redis.get(DB_KEY);
    res.json({ initialized: stored !== null, db: stored || emptyDb() });
  } catch (e) { console.error('GET /api/admin/db:', e); res.status(503).json({ error: 'Không đọc được dữ liệu Redis. Kiểm tra URL và Token Upstash.' }); }
});
app.put('/api/admin/db', async (req, res) => {
  if (!auth(req, 'teacher')) return res.status(401).json({ error: 'Chỉ giáo viên được cập nhật dữ liệu.' });
  try { const db = await writeDb(req.body); res.json({ ok: true, db }); }
  catch (e) { console.error('PUT /api/admin/db:', e); res.status(503).json({ error: 'Không lưu được dữ liệu lên Redis. Kiểm tra kết nối Upstash.' }); }
});
app.get('/api/admin/results', async (req, res) => {
  if (!auth(req, 'teacher')) return res.status(401).json({ error: 'Phiên giáo viên hết hạn.' });
  try { const db = await readDb(); res.json({ results: db.results || [] }); }
  catch (e) { console.error('GET /api/admin/results:', e); res.status(503).json({ error: 'Không tải được kết quả từ Redis.' }); }
});
app.post('/api/student/lookup', async (req, res) => {
  if (!rateLimit(req, 'student-lookup', 40)) return res.status(429).json({ error: 'Thử quá nhiều lần. Hãy chờ một phút.' });
  try {
    const code = String(req.body?.code || '').trim().toLowerCase();
    if (!code || code.length > 40) return res.json({ candidate: null });
    const db = await readDb();
    const c = (db.candidates || []).find(x => String(x.code || '').trim().toLowerCase() === code);
    res.json({ candidate: c ? { code: c.code } : null });
  } catch (e) { console.error('POST /api/student/lookup:', e); res.status(503).json({ error: 'Không tra cứu được số báo danh từ Redis.' }); }
});
app.post('/api/student/login', async (req, res) => {
  if (!rateLimit(req, 'student-login', 20)) return res.status(429).json({ error: 'Thử đăng nhập quá nhiều lần. Hãy chờ một phút.' });
  try {
    const code = String(req.body?.code || '').trim().toLowerCase();
    const name = String(req.body?.name || '').trim();
    const db = await readDb();
    const c = (db.candidates || []).find(x => String(x.code || '').trim().toLowerCase() === code);
    if (!c) return res.status(401).json({ error: 'Số báo danh chưa được giáo viên đăng ký.' });
    if (!name || norm(name) !== norm(c.name)) return res.status(401).json({ error: 'Họ tên không khớp với số báo danh.' });
    res.json({ token: createSession('student', { code: String(c.code), name: c.name }), candidate: { name: c.name, code: c.code, group: c.group || '' } });
  } catch (e) { console.error('POST /api/student/login:', e); res.status(503).json({ error: 'Máy chủ không kiểm tra được số báo danh.' }); }
});
app.get('/api/student/db', async (req, res) => {
  const student = auth(req, 'student');
  if (!student) return res.status(401).json({ error: 'Phiên thí sinh hết hạn. Hãy đăng nhập lại.' });
  try {
    const db = await readDb();
    const mine = (db.results || []).filter(r => String(r.code || '').toLowerCase() === student.code.toLowerCase());
    res.json({ db: publicDb(db), results: mine });
  } catch (e) { console.error('GET /api/student/db:', e); res.status(503).json({ error: 'Không tải được đề thi từ Redis.' }); }
});
app.post('/api/student/results', async (req, res) => {
  const student = auth(req, 'student');
  if (!student) return res.status(401).json({ error: 'Phiên thí sinh hết hạn. Hãy đăng nhập lại.' });
  try {
    const result = req.body?.result;
    if (!result || String(result.code || '').trim().toLowerCase() !== student.code.trim().toLowerCase())
      return res.status(400).json({ error: 'Thông tin bài nộp không khớp tài khoản thí sinh.' });
    if (!Array.isArray(result.details) || result.details.length > 500) return res.status(400).json({ error: 'Dữ liệu bài nộp không hợp lệ.' });
    const db = await readDb();
    const exam = (db.exams || []).find(e => String(e.id) === String(result.examId));
    if (!exam) return res.status(400).json({ error: 'Đề thi không tồn tại trên máy chủ.' });
    const allowedIds = new Set((exam.questionIds || []).map(String));
    if ((result.details || []).some(d => !allowedIds.has(String(d.questionId || '')))) return res.status(400).json({ error: 'Bài nộp chứa câu hỏi không thuộc đề thi này.' });
    result.name = student.name; result.code = student.code; result.exam = exam.name; result.date = Date.now();
    const checked = await aiGradeUnknown(db, gradeKnownAnswers(db, result));
    checked.grading = checked.ungraded ? 'Đã chấm đáp án chuẩn và Gemini; còn câu/ý cần giáo viên xác nhận' : 'Đã chấm hoàn tất trên máy chủ bằng đáp án chuẩn/Gemini';
    const idx = (db.results || []).findIndex(r => String(r.id) === String(checked.id));
    if (idx >= 0) db.results[idx] = checked; else db.results.push(checked);
    await writeDb(db);
    res.json({ ok: true, result: checked });
  } catch (e) { console.error('POST /api/student/results:', e); res.status(503).json({ error: 'Không lưu được kết quả lên Redis.' }); }
});
app.post('/api/ai', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ error: 'Phiên đăng nhập hết hạn. Hãy đăng nhập lại.' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(503).json({ error: 'Máy chủ chưa cấu hình GEMINI_API_KEY trong Environment.' });
  const body = req.body || {};
  if (!body.input || String(body.input).length > 100000) return res.status(400).json({ error: 'Nội dung yêu cầu AI không hợp lệ.' });
  const model = String(body.model || 'gemini-helium').replace(/[^a-zA-Z0-9._-]/g, '');
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/interactions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ ...body, model })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return res.status(response.status).json({ error: data.error?.message || data.message || `Gemini HTTP ${response.status}` });
    res.json(data);
  } catch (_e) { res.status(502).json({ error: 'Không kết nối được Gemini. Hãy thử lại.' }); }
});
app.get(/.*/, (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, _next) => {
  console.error('Unhandled server error:', err);
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Dữ liệu gửi lên quá lớn (tối đa 28 MB).' });
  if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ error: 'Dữ liệu JSON không hợp lệ. Vui lòng tải lại trang và thử lại.' });
  res.status(500).json({ error: 'Máy chủ gặp lỗi. Vui lòng thử lại sau.' });
});
app.listen(port, '0.0.0.0', () => console.log(`Exam server listening on ${port}`));
