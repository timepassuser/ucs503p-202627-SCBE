import express from "express";
import multer from "multer";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import { calculateQuizEvaluation } from "./quiz-evaluation.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CODE_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(CODE_DIR, "data");
const GENERATED_PDF_DIR = path.join(DATA_DIR, "generated", "pdfs");
const GENERATED_ORIGINAL_PDF_DIR = path.join(GENERATED_PDF_DIR, "originals");
const GENERATED_ANNOTATED_PDF_DIR = path.join(GENERATED_PDF_DIR, "annotated");
const UPLOADED_VIDEO_DIR = path.join(DATA_DIR, "uploaded", "videos");
const UPLOADED_IMAGE_DIR = path.join(DATA_DIR, "uploaded", "images");
const UPLOADED_PDF_DIR = path.join(DATA_DIR, "uploaded", "pdfs");
const EXAMINATION_DATA_DIR = path.join(DATA_DIR, "examinations");
const OCR_TEMPLATE_MANIFEST = path.join(CODE_DIR, "SCBE_OCR_Templates", "manifest.json");
const DB_PATH = path.join(DATA_DIR, "scbe.sqlite");
const CV_BASE_URL = process.env.CV_BASE_URL || "http://127.0.0.1:5000";
const PORT = process.env.PORT || 4000;
const HOST = process.env.HOST || "127.0.0.1";

for (const directory of [
  DATA_DIR,
  GENERATED_PDF_DIR,
  GENERATED_ORIGINAL_PDF_DIR,
  GENERATED_ANNOTATED_PDF_DIR,
  UPLOADED_VIDEO_DIR,
  UPLOADED_IMAGE_DIR,
  UPLOADED_PDF_DIR,
  EXAMINATION_DATA_DIR,
]) {
  fs.mkdirSync(directory, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS quiz_extractions (
    sheetId TEXT PRIMARY KEY,
    result TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    tokenHash TEXT PRIMARY KEY,
    userId TEXT NOT NULL,
    expiresAt INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    email TEXT DEFAULT '',
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    programme TEXT DEFAULT '',
    classSection TEXT DEFAULT '',
    semester INTEGER,
    designation TEXT DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS courses (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    title TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS exams (
    id TEXT PRIMARY KEY,
    courseId TEXT NOT NULL,
    title TEXT NOT NULL,
    session TEXT NOT NULL,
    semester TEXT NOT NULL DEFAULT 'ODD'
  );

  CREATE TABLE IF NOT EXISTS faculty_course_tags (
    facultyId TEXT NOT NULL,
    courseId TEXT NOT NULL,
    PRIMARY KEY (facultyId, courseId)
  );

  CREATE TABLE IF NOT EXISTS sheets (
    id TEXT PRIMARY KEY,
    examId TEXT,
    studentId TEXT,
    published INTEGER NOT NULL DEFAULT 0,
    evaluations TEXT NOT NULL DEFAULT '[]',
    fileName TEXT,
    fileUrl TEXT,
    originalFileName TEXT,
    originalFileUrl TEXT,
    detectedRollNumber TEXT,
    detectedName TEXT,
    uploadedBy TEXT,
    createdAt TEXT NOT NULL,
    sourceType TEXT DEFAULT 'pdf'
  );

  CREATE TABLE IF NOT EXISTS discrepancies (
    id TEXT PRIMARY KEY,
    sheetId TEXT NOT NULL,
    studentId TEXT NOT NULL,
    question TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL,
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    userId TEXT NOT NULL,
    message TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS complaints (
    id TEXT PRIMARY KEY,
    sheetId TEXT NOT NULL,
    studentId TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    pdfFileName TEXT,
    pdfFileUrl TEXT,
    annotationData TEXT DEFAULT '[]',
    resolutionComment TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Pending',
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

function ensureComplaintSchema() {
  const complaintColumns = db.prepare("PRAGMA table_info(complaints)").all();
  const columnNames = new Set(complaintColumns.map((column) => column.name));
  if (!columnNames.has("status")) {
    db.exec("ALTER TABLE complaints ADD COLUMN status TEXT NOT NULL DEFAULT 'Pending';");
  }
  if (!columnNames.has("annotationData")) {
    db.exec("ALTER TABLE complaints ADD COLUMN annotationData TEXT DEFAULT '[]';");
  }
  if (!columnNames.has("resolutionComment")) {
    db.exec("ALTER TABLE complaints ADD COLUMN resolutionComment TEXT DEFAULT '';");
  }
}

ensureComplaintSchema();

function ensureUserSchema() {
  const userColumns = db.prepare("PRAGMA table_info(users)").all();
  const columnNames = new Set(userColumns.map((column) => column.name));
  if (!columnNames.has("classSection")) {
    db.exec("ALTER TABLE users ADD COLUMN classSection TEXT DEFAULT '';");
  }
}

ensureUserSchema();

function ensureSheetSchema() {
  const sheetColumns = db.prepare("PRAGMA table_info(sheets)").all();
  const columnNames = new Set(sheetColumns.map((column) => column.name));
  if (!columnNames.has("originalFileName")) {
    db.exec("ALTER TABLE sheets ADD COLUMN originalFileName TEXT;");
  }
  if (!columnNames.has("originalFileUrl")) {
    db.exec("ALTER TABLE sheets ADD COLUMN originalFileUrl TEXT;");
  }

  db.exec(`
    UPDATE sheets
    SET originalFileName = COALESCE(originalFileName, fileName),
        originalFileUrl = COALESCE(originalFileUrl, fileUrl)
    WHERE originalFileName IS NULL OR originalFileUrl IS NULL;
  `);
}

ensureSheetSchema();

function ensureExamSchema() {
  const examColumns = db.prepare("PRAGMA table_info(exams)").all();
  const columnNames = new Set(examColumns.map((column) => column.name));
  if (!columnNames.has("semester")) {
    db.exec("ALTER TABLE exams ADD COLUMN semester TEXT NOT NULL DEFAULT 'ODD';");
  }
  if (!columnNames.has("quizNumber")) db.exec("ALTER TABLE exams ADD COLUMN quizNumber INTEGER;");
}

ensureExamSchema();

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return { hash: derived, salt };
}

function verifyPassword(password, salt, hash) {
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  const left = Buffer.from(derived, "hex");
  const right = Buffer.from(hash, "hex");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function purgeLegacySampleData() {
  const legacyIds = ["1024170014", "1024170007", "1024170021", "FAC-01", "FAC-02", "ADMIN-01"];
  const placeholders = legacyIds.map(() => "?").join(", ");
  const legacyUserCount = db
    .prepare(`SELECT COUNT(*) AS count FROM users WHERE id IN (${placeholders})`)
    .get(...legacyIds).count;
  if (legacyUserCount === 0) {
    return;
  }

  db.exec(`
    DELETE FROM notifications;
    DELETE FROM discrepancies;
    DELETE FROM sheets;
    DELETE FROM exams;
    DELETE FROM courses;
    DELETE FROM users;
  `);

  db.prepare(`
    INSERT INTO meta (key, value)
    VALUES ('schemaVersion', '2')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run();
}

purgeLegacySampleData();

const app = express();
app.use(express.json({ limit: "8mb" }));

const SESSION_COOKIE = "scbe_session";
const SESSION_LIFETIME = 12 * 60 * 60 * 1000;
const cookieOptions = { httpOnly: true, sameSite: "strict", secure: process.env.SESSION_COOKIE_SECURE === "true", path: "/" };
const loginAttempts = new Map();

function sessionHash(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function readSession(req) {
  const match = (req.headers.cookie || "").split(";").map((item) => item.trim()).find((item) => item.startsWith(`${SESSION_COOKIE}=`));
  const token = match?.slice(SESSION_COOKIE.length + 1);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  return db.prepare("SELECT users.* FROM sessions JOIN users ON users.id = sessions.userId WHERE sessions.tokenHash = ? AND sessions.expiresAt > ?").get(sessionHash(token), Date.now()) || null;
}

function createSession(req, res, user) {
  const previous = (req.headers.cookie || "").split(";").map((item) => item.trim()).find((item) => item.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  if (previous) db.prepare("DELETE FROM sessions WHERE tokenHash = ?").run(sessionHash(previous));
  db.prepare("DELETE FROM sessions WHERE expiresAt <= ?").run(Date.now());
  const token = crypto.randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions (tokenHash, userId, expiresAt) VALUES (?, ?, ?)").run(sessionHash(token), user.id, Date.now() + SESSION_LIFETIME);
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_LIFETIME });
}

app.use((req, res, next) => {
  res.locals.user = readSession(req);
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.get("X-SCBE-Request") !== "1") return res.status(403).json({ error: "Missing request verification header" });
  next();
});

app.use("/api", (req, res, next) => {
  if (["/health", "/openapi.json", "/auth/login", "/auth/register"].includes(req.path)) return next();
  const user = res.locals.user;
  if (!user) return res.status(401).json({ error: "Please sign in" });
  const rolePath = req.path.match(/^\/(faculty|students)\/([^/]+)/);
  if (rolePath && (user.role !== (rolePath[1] === "students" ? "student" : "faculty") || decodeURIComponent(rolePath[2]) !== user.id)) return res.status(403).json({ error: "Access denied" });
  if (req.path.startsWith("/admin/") && user.role !== "admin") return res.status(403).json({ error: "Access denied" });
  if (["/users", "/ocr-templates"].includes(req.path) && user.role !== "faculty") return res.status(403).json({ error: "Access denied" });
  if (req.path === "/discrepancies" && req.method === "POST") {
    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(req.body?.sheetId || "");
    if (user.role !== "student" || req.body?.studentId !== user.id || !sheet || sheet.studentId !== user.id || !sheet.published) return res.status(403).json({ error: "Access denied" });
  }
  const discrepancy = req.path.match(/^\/discrepancies\/([^/]+)$/);
  if (discrepancy && !db.prepare("SELECT 1 FROM discrepancies JOIN sheets ON sheets.id = discrepancies.sheetId WHERE discrepancies.id = ? AND sheets.uploadedBy = ?").get(decodeURIComponent(discrepancy[1]), user.id)) return res.status(404).json({ error: "Discrepancy not found" });
  const publish = req.path.match(/^\/sheets\/([^/]+)\/publish$/);
  if (publish && (user.role !== "faculty" || !db.prepare("SELECT 1 FROM sheets WHERE id = ? AND uploadedBy = ?").get(decodeURIComponent(publish[1]), user.id))) return res.status(404).json({ error: "Sheet not found" });
  if (/^\/faculty\/[^/]+\/sheets\/assign$/.test(req.path) && req.body?.sheetId && !db.prepare("SELECT 1 FROM sheets WHERE id = ? AND uploadedBy = ?").get(req.body.sheetId, user.id)) return res.status(404).json({ error: "Sheet not found" });
  const facultySheet = req.path.match(/^\/faculty\/[^/]+\/sheets\/([^/]+)\//);
  if (facultySheet) {
    const sheet = db.prepare("SELECT uploadedBy FROM sheets WHERE id = ?").get(decodeURIComponent(facultySheet[1]));
    if (!sheet || sheet.uploadedBy !== user.id) return res.status(404).json({ error: "Sheet not found" });
  }
  const facultyComplaint = req.path.match(/^\/faculty\/[^/]+\/complaints\/([^/]+)$/);
  if (facultyComplaint && !db.prepare("SELECT 1 FROM complaints JOIN sheets ON sheets.id = complaints.sheetId WHERE complaints.id = ? AND sheets.uploadedBy = ?").get(decodeURIComponent(facultyComplaint[1]), user.id)) return res.status(404).json({ error: "Complaint not found" });
  next();
});

app.get(/^\/files\/generated\/pdfs\/.+\.pdf$/i, (req, res) => {
  const user = res.locals.user;
  if (!user) return res.status(401).json({ error: "Please sign in" });
  const url = req.path;
  const sheet = db.prepare("SELECT * FROM sheets WHERE fileUrl = ? OR originalFileUrl = ?").get(url, url);
  const complaint = db.prepare("SELECT complaints.studentId, sheets.* FROM complaints JOIN sheets ON sheets.id = complaints.sheetId WHERE complaints.pdfFileUrl = ?").get(url);
  const permitted = (record) => record && ((user.role === "faculty" && record.uploadedBy === user.id) || (user.role === "student" && record.studentId === user.id && record.published));
  if (!permitted(sheet) && !permitted(complaint)) return res.status(404).json({ error: "File not found" });
  const file = managedPdfPath(url);
  if (!file) return res.status(404).json({ error: "File not found" });
  res.set("Cache-Control", "private, no-store");
  res.type("application/pdf").sendFile(file);
});

function safeUser(row) {
  if (!row) return null;
  const { password_hash, password_salt, ...user } = row;
  return user;
}

function courseOfExam(examId) {
  const exam = db.prepare("SELECT * FROM exams WHERE id = ?").get(examId);
  if (!exam) return null;
  return db.prepare("SELECT * FROM courses WHERE id = ?").get(exam.courseId) || null;
}

function totalsFromEvaluations(evaluations) {
  return evaluations.reduce(
    (accumulator, evaluation) => {
      accumulator.current += Number(evaluation.currentMarks || 0);
      accumulator.original += Number(evaluation.originalMarks || 0);
      accumulator.max += Number(evaluation.max || 0);
      return accumulator;
    },
    { current: 0, original: 0, max: 0 }
  );
}

function evaluationQuestionLabel(mark) {
  return `Q${mark.questionNo}${mark.part ? `(${mark.part})` : ""}${
    mark.subpart ? `(${mark.subpart})` : ""
  }`;
}

function normalizeEvaluationMarks(value, existingEvaluations = []) {
  let marks;
  try {
    marks = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    throw new Error("evaluationData must be valid JSON");
  }

  if (!Array.isArray(marks)) {
    throw new Error("evaluationData must be an array");
  }

  const originalMarksByMarker = new Map(
    existingEvaluations
      .filter((evaluation) => evaluation.markerId)
      .map((evaluation) => [evaluation.markerId, evaluation.originalMarks])
  );
  const markerIds = new Set();

  return marks.map((mark) => {
    const markerId = String(mark?.markerId || "").trim();
    const questionNo = String(mark?.questionNo || "").trim();
    const marksObtained = Number(mark?.marksObtained);
    const totalMarks = Number(mark?.totalMarks);
    if (!markerId || !questionNo) {
      throw new Error("Every evaluation marker needs an id and question number");
    }
    if (markerIds.has(markerId)) {
      throw new Error("Evaluation marker ids must be unique");
    }
    if (
      !Number.isFinite(marksObtained) ||
      !Number.isFinite(totalMarks) ||
      totalMarks <= 0 ||
      marksObtained < 0 ||
      marksObtained > totalMarks
    ) {
      throw new Error("Evaluation marks are invalid");
    }
    markerIds.add(markerId);

    const part = mark.part ? String(mark.part).trim() : null;
    const subpart = mark.subpart ? String(mark.subpart).trim() : null;
    return {
      markerId,
      annotationId: mark.annotationId ? String(mark.annotationId) : null,
      labelAnnotationId: mark.labelAnnotationId ? String(mark.labelAnnotationId) : null,
      pageIndex: Number.isInteger(mark.pageIndex) ? mark.pageIndex : null,
      rect: mark.rect || null,
      questionNo,
      part,
      subpart,
      question: evaluationQuestionLabel({ questionNo, part, subpart }),
      currentMarks: marksObtained,
      originalMarks: originalMarksByMarker.get(markerId) ?? marksObtained,
      max: totalMarks,
    };
  });
}

function sheetSummary(row) {
  if (!row) return null;
  const exam = row.examId ? db.prepare("SELECT * FROM exams WHERE id = ?").get(row.examId) || null : null;
  const course = exam ? courseOfExam(exam.id) : null;
  const evaluations = JSON.parse(row.evaluations || "[]");
  const quizRow = db.prepare("SELECT result FROM quiz_extractions WHERE sheetId = ?").get(row.id);
  let quiz = null;
  let quizEvaluation = null;
  if (quizRow) {
    const result = JSON.parse(quizRow.result);
    quiz = { questions: (result.questions || []).map((question) => ({ questionNumber: String(question.question_number), option: question.option || null, reviewRequired: Boolean(question.review_required) })) };
    try {
      const calculated = calculateQuizEvaluation({ ...exam, courseCode: course?.code }, readExaminationFormat(row.examId), result);
      if (result.evaluation?.signature === calculated.signature) quizEvaluation = calculated;
    } catch {}
    if (quizEvaluation) quiz = { ...quiz, evaluation: { setName: quizEvaluation.setName, questions: quizEvaluation.questions, total: quizEvaluation.total, max: quizEvaluation.max } };
  }
  const student = row.studentId ? db.prepare("SELECT * FROM users WHERE id = ?").get(row.studentId) || null : null;
  return {
    ...row,
    published: Boolean(row.published),
    evaluations,
    totals: quizEvaluation ? { current: quizEvaluation.total, original: quizEvaluation.total, max: quizEvaluation.max } : totalsFromEvaluations(evaluations),
    exam,
    course,
    studentName: student?.name || null,
    hasQuizExtraction: Boolean(quizRow),
    quiz,
  };
}

function nextId(prefix, rows) {
  const max = rows.reduce((highest, row) => {
    const match = String(row.id || "").match(/-(\d+)$/);
    if (!match) return highest;
    return Math.max(highest, Number(match[1]));
  }, 0);
  return `${prefix}-${max + 1}`;
}

function examinationFormatPath(examId) {
  if (!/^[A-Z0-9_-]{2,64}$/.test(examId)) {
    throw new Error("Invalid examination ID");
  }
  return path.join(EXAMINATION_DATA_DIR, `${examId}.json`);
}

function defaultExaminationFormat(examId) {
  return { schemaVersion: 1, examId, sets: [] };
}

function registeredTemplate(exam, setCode) {
  if (!exam || !setCode) return "";
  const courseCode = courseOfExam(exam.id)?.code?.toUpperCase();
  const manifest = JSON.parse(fs.readFileSync(OCR_TEMPLATE_MANIFEST, "utf8"));
  const matches = (manifest.default_mappings || []).filter((entry) =>
    entry.course_code?.toUpperCase() === courseCode &&
    entry.set_code?.toUpperCase() === String(setCode).trim().toUpperCase() &&
    entry.session === exam.session && entry.semester === exam.semester &&
    entry.exam_type?.toLowerCase() === exam.title?.toLowerCase() &&
    (!entry.quiz_number || String(entry.quiz_number) === String(exam.quizNumber))
  );
  if (matches.length > 1) throw new Error("Multiple registered OCR mappings match this examination and set");
  return matches[0]?.template || "";
}

function readExaminationFormat(examId) {
  const formatPath = examinationFormatPath(examId);
  if (!fs.existsSync(formatPath)) return defaultExaminationFormat(examId);
  try {
    const data = JSON.parse(fs.readFileSync(formatPath, "utf8"));
    const exam = db.prepare("SELECT * FROM exams WHERE id = ?").get(examId);
    return { ...defaultExaminationFormat(examId), ...data, examId, sets: Array.isArray(data.sets) ? data.sets.map((set) => ({ ...set, ocrTemplate: registeredTemplate(exam, set.ocrSetCode) })) : [] };
  } catch {
    return defaultExaminationFormat(examId);
  }
}

function validateAnswerKey(set, key) {
  const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (!set.questions.length) throw new Error("Add questions to the set before saving an answer key");
  if (!isObject(key)) throw new Error("Answer key must be a JSON object keyed by question number");
  const validateEntries = (entries, answers, label) => {
    if (!isObject(answers)) throw new Error(`${label} must be an object`);
    const names = entries.map((entry) => String(entry.number ?? entry.label));
    if (new Set(names).size !== names.length) throw new Error(`${label} contains duplicate question or subpart labels`);
    if (Object.keys(answers).length !== names.length || names.some((name) => !Object.hasOwn(answers, name))) throw new Error(`${label} must contain exactly the questions or subparts in the saved format`);
    entries.forEach((entry, index) => {
      const value = answers[names[index]];
      const subparts = entry.subparts || [];
      if (subparts.length) return validateEntries(subparts, value, `${label} ${names[index]}`);
      if (entry.type === "multipart") throw new Error(`${label} ${names[index]} needs subparts`);
      if (entry.type === "mcq_single" && (typeof value !== "string" || !/^[ABCD]$/i.test(value))) throw new Error(`${label} ${names[index]} must be A, B, C or D`);
      if (entry.type === "true_false" && typeof value !== "boolean") throw new Error(`${label} ${names[index]} must be true or false`);
      if (["text", "fill_blank"].includes(entry.type) && (typeof value !== "string" || !value.trim())) throw new Error(`${label} ${names[index]} must be a non-empty string`);
    });
  };
  validateEntries(set.questions, key, "Answer key");
}

function validateExaminationFormat(examId, format) {
  if (!format || !Array.isArray(format.sets)) throw new Error("Format must contain a sets array");
  const allowedTypes = new Set(["text", "mcq_single", "fill_blank", "true_false", "multipart"]);
  const setIds = new Set();
  const setCodes = new Set();
  for (const set of format.sets) {
    if (!set?.id || !set?.name || setIds.has(set.id) || !Array.isArray(set.questions)) {
      throw new Error("Each set needs a unique id, name, and questions array");
    }
    setIds.add(set.id);
    const setCode = String(set.ocrSetCode || "").trim().toUpperCase();
    if (setCode && !/^[A-Z0-9]{1,20}$/.test(setCode)) throw new Error("OCR set code must contain 1–20 letters or digits");
    if (setCode && setCodes.has(setCode)) throw new Error(`OCR set code ${setCode} is already used`);
    if (setCode) setCodes.add(setCode);
    set.ocrSetCode = setCode;
    set.ocrTemplate = registeredTemplate(db.prepare("SELECT * FROM exams WHERE id = ?").get(examId), setCode);
    for (const question of set.questions) {
      if (question.type === "hybrid") question.type = "multipart";
      if ((question.subparts || []).length > 1) question.type = "multipart";
      if (!question?.id || !question?.number || !allowedTypes.has(question.type) || !Number.isFinite(Number(question.totalMarks))) {
        throw new Error("Each question needs a number, type, and total marks");
      }
      let subpartMarks = 0;
      for (const subpart of question.subparts || []) {
        if (subpart.type === "hybrid") subpart.type = "multipart";
        if (!subpart?.id || !subpart?.label || !allowedTypes.has(subpart.type) || !Number.isFinite(Number(subpart.marks))) {
          throw new Error("Each subpart needs a label, type, and marks");
        }
        subpartMarks += Number(subpart.marks);
      }
      if (subpartMarks > Number(question.totalMarks)) {
        throw new Error(`Subpart marks cannot exceed the total marks for question ${question.number}`);
      }
    }
    if (set.answerKey != null) validateAnswerKey(set, set.answerKey);
  }
  return { schemaVersion: 1, examId, sets: format.sets };
}

function writeExaminationFormat(examId, format) {
  const normalized = validateExaminationFormat(examId, format);
  fs.writeFileSync(examinationFormatPath(examId), `${JSON.stringify(normalized, null, 2)}\n`);
  return normalized;
}

function requireUser(id, role, res) {
  const user = res.locals.user;
  if (!user || user.id !== id || user.role !== role) {
    res.status(403).json({ error: "Access denied" });
    return null;
  }
  return user;
}

function htmlSafeFilename(name, fallback) {
  const cleaned = String(name || "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^[_.-]+|[_.-]+$/g, "");
  return cleaned || fallback;
}

function makeFileHandler(directory, fallbackName) {
  return multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, directory),
      filename: (_req, file, cb) => {
        cb(null, `${Date.now()}-${htmlSafeFilename(file.originalname, fallbackName)}`);
      },
    }),
  });
}

const videoUpload = makeFileHandler(UPLOADED_VIDEO_DIR, "video.mp4");
const imageUpload = makeFileHandler(UPLOADED_IMAGE_DIR, "image.png");
const pdfUpload = multer({ storage: multer.memoryStorage() });
const mixedUpload = multer({ storage: multer.memoryStorage() });

async function forwardToCv(endpoint, formData) {
  const response = await fetch(`${CV_BASE_URL}${endpoint}`, {
    method: "POST",
    body: formData,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `CV service returned ${response.status}`);
  }
  return payload;
}

function appendFile(formData, fieldName, file) {
  const source = file?.buffer || (file?.path ? fs.readFileSync(file.path) : null);
  if (!source) {
    throw new Error(`Missing upload payload for ${fieldName}`);
  }
  const blob = new Blob([source], { type: file.mimetype });
  formData.append(fieldName, blob, file.originalname);
}

function storePdf(filePath, targetDirectory, targetName) {
  const finalName = targetName || path.basename(filePath);
  const finalPath = path.join(targetDirectory, finalName);
  fs.copyFileSync(filePath, finalPath);
  return finalName;
}

function handleDbError(res, error) {
  console.error(error);
  res.status(500).json({ error: error.message || "Unexpected server error" });
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "scbe-backend", db: path.basename(DB_PATH) });
});

app.get("/api/openapi.json", (_req, res) => {
  res.sendFile(path.join(__dirname, "openapi.json"));
});

app.post("/api/auth/login", (req, res) => {
  const { id, role, password } = req.body || {};
  if (!id || !role || !password) {
    return res.status(400).json({ error: "id, role and password are required" });
  }
  const key = req.ip;
  const now = Date.now();
  for (const [address, entry] of loginAttempts) if (entry.until <= now) loginAttempts.delete(address);
  const attempt = loginAttempts.get(key);
  if (attempt?.count >= 10) return res.status(429).json({ error: "Too many failed login attempts; try again later" });
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND role = ?").get(id, role);
  if (!user || !verifyPassword(password, user.password_salt, user.password_hash)) {
    loginAttempts.set(key, { count: (attempt?.count || 0) + 1, until: attempt?.until || now + 15 * 60 * 1000 });
    return res.status(401).json({ error: "Invalid credentials" });
  }
  loginAttempts.delete(key);
  createSession(req, res, user);
  res.json({ user: safeUser(user) });
});

app.post("/api/auth/register", (req, res) => {
  try {
    const { id, name, role, password, email = "", programme = "", classSection = "", semester, designation = "" } = req.body || {};
    if (!id || !name || !role || !password) {
      return res.status(400).json({ error: "id, name, role and password are required" });
    }
    if (!["student", "faculty"].includes(role)) {
      return res.status(400).json({ error: "role must be student or faculty" });
    }
    const existing = db.prepare("SELECT id FROM users WHERE id = ?").get(id);
    if (existing) {
      return res.status(409).json({ error: "An account with this ID already exists" });
    }
    const { hash, salt } = hashPassword(password);
    const insert = db.prepare(`
      INSERT INTO users (id, name, role, email, password_hash, password_salt, programme, classSection, semester, designation)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insert.run(
      id,
      name,
      role,
      email,
      hash,
      salt,
      role === "student" ? programme : "",
      role === "student" ? classSection : "",
      role === "student" ? (semester ? Number(semester) : null) : null,
      role === "student" ? "" : designation
    );
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
    createSession(req, res, user);
    res.status(201).json({ user: safeUser(user) });
  } catch (error) {
    handleDbError(res, error);
  }
});

app.get("/api/auth/session", (_req, res) => res.json({ user: safeUser(res.locals.user) }));
app.post("/api/auth/logout", (req, res) => {
  const token = (req.headers.cookie || "").split(";").map((item) => item.trim()).find((item) => item.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  if (token) db.prepare("DELETE FROM sessions WHERE tokenHash = ?").run(sessionHash(token));
  res.clearCookie(SESSION_COOKIE, cookieOptions);
  res.status(204).end();
});

app.get("/api/users", (_req, res) => {
  const users = db.prepare("SELECT * FROM users ORDER BY role, name").all().map(safeUser);
  res.json(users);
});

app.get("/api/exams", (_req, res) => {
  const exams = db.prepare("SELECT * FROM exams ORDER BY id").all().map((exam) => ({
    ...exam,
    course: courseOfExam(exam.id),
  }));
  res.json(exams);
});

app.get("/api/ocr-templates", (_req, res) => {
  try {
    const manifest = JSON.parse(fs.readFileSync(OCR_TEMPLATE_MANIFEST, "utf8"));
    res.json(manifest.templates.map(({ id, label, pages }) => ({ id, label: label || id, pages, mappings: (manifest.default_mappings || []).filter((entry) => entry.template === id) })));
  } catch (error) { handleDbError(res, error); }
});

app.get("/api/courses", (_req, res) => {
  res.json(db.prepare("SELECT * FROM courses ORDER BY code").all());
});

app.get("/api/faculty/:id/courses", (req, res) => {
  const faculty = requireUser(req.params.id, "faculty", res);
  if (!faculty) return;
  const courses = db.prepare(`
    SELECT courses.*, CASE WHEN faculty_course_tags.courseId IS NULL THEN 0 ELSE 1 END AS tagged
    FROM courses
    LEFT JOIN faculty_course_tags
      ON faculty_course_tags.courseId = courses.id AND faculty_course_tags.facultyId = ?
    ORDER BY courses.code
  `).all(faculty.id);
  res.json(courses.map((course) => ({ ...course, tagged: Boolean(course.tagged) })));
});

app.post("/api/faculty/:id/courses", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;

    const code = String(req.body?.code || "").trim().toUpperCase();
    const title = String(req.body?.title || "").trim() || code;
    if (!/^[A-Z0-9_-]{2,32}$/.test(code)) {
      return res.status(400).json({ error: "Course ID must contain 2-32 letters, numbers, hyphens, or underscores" });
    }
    if (db.prepare("SELECT 1 FROM courses WHERE UPPER(id) = ? OR UPPER(code) = ?").get(code, code)) {
      return res.status(409).json({ error: "A course with that ID already exists" });
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO courses (id, code, title) VALUES (?, ?, ?)").run(code, code, title);
      db.prepare("INSERT OR IGNORE INTO faculty_course_tags (facultyId, courseId) VALUES (?, ?)").run(faculty.id, code);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    res.status(201).json(db.prepare("SELECT * FROM courses WHERE id = ?").get(code));
  } catch (error) {
    handleDbError(res, error);
  }
});

app.post("/api/faculty/:id/courses/:courseId/tag", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;
    const course = db.prepare("SELECT * FROM courses WHERE id = ?").get(req.params.courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });
    db.prepare("INSERT OR IGNORE INTO faculty_course_tags (facultyId, courseId) VALUES (?, ?)").run(faculty.id, course.id);
    res.json({ ...course, tagged: true });
  } catch (error) {
    handleDbError(res, error);
  }
});

app.delete("/api/faculty/:id/courses/:courseId/tag", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;
    db.prepare("DELETE FROM faculty_course_tags WHERE facultyId = ? AND courseId = ?").run(faculty.id, req.params.courseId);
    res.status(204).end();
  } catch (error) {
    handleDbError(res, error);
  }
});

app.post("/api/faculty/:id/exams", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;

    const courseId = String(req.body?.courseId || "").trim();
    const title = String(req.body?.type || req.body?.title || "").trim();
    const session = String(req.body?.session || "").trim();
    const semester = String(req.body?.semester || "").trim().toUpperCase();
    const quizNumber = title === "Quiz" ? Number(req.body?.quizNumber) : null;
    const requestedId = String(req.body?.id || "").trim().toUpperCase();
    if (!courseId || !title || !session) {
      return res.status(400).json({ error: "courseId, examination type, and session are required" });
    }
    if (!new Set(["MST", "EST", "Quiz", "Auxillary"]).has(title)) {
      return res.status(400).json({ error: "Invalid examination type" });
    }
    if (!new Set(["ODD", "EVEN", "SUMMER"]).has(semester)) {
      return res.status(400).json({ error: "Invalid semester" });
    }
    if (title === "Quiz" && (!Number.isSafeInteger(quizNumber) || quizNumber < 1)) return res.status(400).json({ error: "Quiz number must be a positive integer" });
    if (db.prepare("SELECT 1 FROM exams WHERE courseId = ? AND title = ? AND session = ? AND semester = ? AND quizNumber IS ?").get(courseId, title, session, semester, quizNumber)) return res.status(409).json({ error: "An examination with these details already exists" });
    if (!db.prepare("SELECT 1 FROM courses WHERE id = ?").get(courseId)) {
      return res.status(404).json({ error: "Course not found" });
    }

    const examId = requestedId || nextId("EX", db.prepare("SELECT id FROM exams").all());
    if (!/^[A-Z0-9_-]{2,64}$/.test(examId)) {
      return res.status(400).json({ error: "Exam ID must contain 2-64 letters, numbers, hyphens, or underscores" });
    }
    if (db.prepare("SELECT 1 FROM exams WHERE id = ?").get(examId)) {
      return res.status(409).json({ error: "An examination with that ID already exists" });
    }

    db.prepare("INSERT INTO exams (id, courseId, title, session, semester, quizNumber) VALUES (?, ?, ?, ?, ?, ?)").run(
      examId,
      courseId,
      title,
      session,
      semester,
      quizNumber
    );
    const exam = db.prepare("SELECT * FROM exams WHERE id = ?").get(examId);
    res.status(201).json({ ...exam, course: courseOfExam(exam.id) });
  } catch (error) {
    handleDbError(res, error);
  }
});

app.get("/api/faculty/:id/exams/:examId", (req, res) => {
  const faculty = requireUser(req.params.id, "faculty", res);
  if (!faculty) return;
  const exam = db.prepare("SELECT * FROM exams WHERE id = ?").get(req.params.examId);
  if (!exam) return res.status(404).json({ error: "Examination not found" });
  res.json({ ...exam, course: courseOfExam(exam.id), format: readExaminationFormat(exam.id) });
});

app.patch("/api/faculty/:id/exams/:examId", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;
    const exam = db.prepare("SELECT * FROM exams WHERE id = ?").get(req.params.examId);
    if (!exam) return res.status(404).json({ error: "Examination not found" });
    const courseId = String(req.body?.courseId || "").trim();
    const title = String(req.body?.type || "").trim();
    const session = String(req.body?.session || "").trim();
    const semester = String(req.body?.semester || "").trim().toUpperCase();
    const quizNumber = title === "Quiz" ? Number(req.body?.quizNumber) : null;
    if (!db.prepare("SELECT 1 FROM courses WHERE id = ?").get(courseId)) return res.status(404).json({ error: "Course not found" });
    if (!new Set(["MST", "EST", "Quiz", "Auxillary"]).has(title)) return res.status(400).json({ error: "Invalid examination type" });
    if (!session || !new Set(["ODD", "EVEN", "SUMMER"]).has(semester)) return res.status(400).json({ error: "Invalid session or semester" });
    if (title === "Quiz" && (!Number.isSafeInteger(quizNumber) || quizNumber < 1)) return res.status(400).json({ error: "Quiz number must be a positive integer" });
    if (db.prepare("SELECT 1 FROM exams WHERE courseId = ? AND title = ? AND session = ? AND semester = ? AND quizNumber IS ? AND id != ?").get(courseId, title, session, semester, quizNumber, exam.id)) return res.status(409).json({ error: "An examination with these details already exists" });
    db.prepare("UPDATE exams SET courseId = ?, title = ?, session = ?, semester = ?, quizNumber = ? WHERE id = ?").run(courseId, title, session, semester, quizNumber, exam.id);
    const updated = db.prepare("SELECT * FROM exams WHERE id = ?").get(exam.id);
    res.json({ ...updated, course: courseOfExam(updated.id), format: readExaminationFormat(updated.id) });
  } catch (error) {
    handleDbError(res, error);
  }
});

app.put("/api/faculty/:id/exams/:examId/format", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;
    const exam = db.prepare("SELECT id FROM exams WHERE id = ?").get(req.params.examId);
    if (!exam) return res.status(404).json({ error: "Examination not found" });
    const existing = readExaminationFormat(exam.id);
    for (const set of req.body?.sets || []) {
      const previous = existing.sets.find((item) => item.id === set.id);
      if (previous?.answerKey != null) set.answerKey = previous.answerKey;
      else delete set.answerKey;
    }
    res.json(writeExaminationFormat(exam.id, req.body));
  } catch (error) {
    res.status(400).json({ error: error.message || "Invalid examination format" });
  }
});

app.put("/api/faculty/:id/exams/:examId/sets/:setId/answer-key", (req, res) => {
  try {
    if (!requireUser(req.params.id, "faculty", res)) return;
    const exam = db.prepare("SELECT id, title FROM exams WHERE id = ?").get(req.params.examId);
    if (!exam) return res.status(404).json({ error: "Examination not found" });
    if (exam.title !== "Quiz") return res.status(400).json({ error: "Answer keys are only supported for quizzes" });
    const format = readExaminationFormat(exam.id);
    const set = format.sets.find((item) => item.id === req.params.setId);
    if (!set) return res.status(404).json({ error: "Set not found; save its format first" });
    validateAnswerKey(set, req.body?.answerKey);
    set.answerKey = req.body.answerKey;
    writeExaminationFormat(exam.id, format);
    res.json({ answerKey: set.answerKey });
  } catch (error) {
    res.status(400).json({ error: error.message || "Invalid answer key" });
  }
});

app.delete("/api/faculty/:id/exams/:examId/sets/:setId/answer-key", (req, res) => {
  try {
    if (!requireUser(req.params.id, "faculty", res)) return;
    const exam = db.prepare("SELECT id FROM exams WHERE id = ?").get(req.params.examId);
    if (!exam) return res.status(404).json({ error: "Examination not found" });
    const format = readExaminationFormat(exam.id);
    const set = format.sets.find((item) => item.id === req.params.setId);
    if (!set) return res.status(404).json({ error: "Set not found" });
    delete set.answerKey;
    writeExaminationFormat(exam.id, format);
    res.status(204).end();
  } catch (error) {
    res.status(400).json({ error: error.message || "Could not remove answer key" });
  }
});

app.delete("/api/faculty/:id/exams/:examId", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;
    const exam = db.prepare("SELECT id FROM exams WHERE id = ?").get(req.params.examId);
    if (!exam) return res.status(404).json({ error: "Examination not found" });
    const sheetCount = db.prepare("SELECT COUNT(*) AS count FROM sheets WHERE examId = ?").get(exam.id).count;
    if (sheetCount > 0) return res.status(409).json({ error: "Cannot delete an examination with assigned answer sheets" });
    db.prepare("DELETE FROM exams WHERE id = ?").run(exam.id);
    fs.rmSync(examinationFormatPath(exam.id), { force: true });
    res.status(204).end();
  } catch (error) {
    handleDbError(res, error);
  }
});

app.get("/api/sheets/:sheetId", (req, res) => {
  const row = db.prepare("SELECT * FROM sheets WHERE id = ?").get(req.params.sheetId);
  if (!row) return res.status(404).json({ error: "Sheet not found" });
  const requester = res.locals.user;
  const isFacultyRequest = requester.role === "faculty" && row.uploadedBy === requester.id;
  if (!isFacultyRequest && (requester.role !== "student" || row.studentId !== requester.id)) return res.status(403).json({ error: "You cannot view this sheet" });
  if (!row.published && !isFacultyRequest) {
    return res.status(403).json({ error: "This sheet is not published yet" });
  }
  res.json(sheetSummary(row));
});

app.get("/api/students/:id/profile", (req, res) => {
  const student = requireUser(req.params.id, "student", res);
  if (!student) return;
  res.json(safeUser(student));
});

app.get("/api/students/:id/dashboard", (req, res) => {
  const student = requireUser(req.params.id, "student", res);
  if (!student) return;

  const sheets = db.prepare("SELECT * FROM sheets WHERE studentId = ? ORDER BY createdAt DESC").all(req.params.id);
  const discrepancies = db.prepare("SELECT * FROM discrepancies WHERE studentId = ? ORDER BY createdAt DESC").all(req.params.id);
  const notifications = db.prepare("SELECT * FROM notifications WHERE userId = ? ORDER BY createdAt DESC").all(req.params.id);
  const publishedSheets = sheets.filter((sheet) => sheet.published).map(sheetSummary);
  const pending = discrepancies.filter((record) => ["Submitted", "Under Review", "Escalated"].includes(record.status));
  const resolved = discrepancies.filter((record) => ["Resolved", "Accepted", "Rejected"].includes(record.status));
  const revised = publishedSheets.filter((sheet) => sheet.totals.current !== sheet.totals.original);
  const marksGained = publishedSheets.reduce(
    (sum, sheet) => sum + (sheet.totals.current - sheet.totals.original),
    0
  );

  res.json({
    student: safeUser(student),
    stats: {
      examinations: db.prepare("SELECT COUNT(*) AS count FROM exams").get().count,
      sheetsAvailable: publishedSheets.length,
      pendingDiscrepancies: pending.length,
      resolvedDiscrepancies: resolved.length,
      marksGained,
      revisedCount: revised.length,
    },
    sheets: publishedSheets,
    discrepancies,
    notifications,
  });
});

app.get("/api/students/:id/sheets", (req, res) => {
  const student = requireUser(req.params.id, "student", res);
  if (!student) return;
  const sheets = db.prepare("SELECT * FROM sheets WHERE studentId = ? AND published = 1 ORDER BY createdAt DESC").all(req.params.id).map(sheetSummary);
  res.json(sheets);
});

app.get("/api/students/:id/requests", (req, res) => {
  const student = requireUser(req.params.id, "student", res);
  if (!student) return;
  const discrepancies = db.prepare("SELECT * FROM discrepancies WHERE studentId = ? ORDER BY createdAt DESC").all(req.params.id);
  const requests = discrepancies.map((record) => {
    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(record.sheetId);
    return { ...record, course: sheet ? courseOfExam(sheet.examId) : null };
  });
  res.json(requests);
});

app.get("/api/students/:id/complaints", (req, res) => {
  const student = requireUser(req.params.id, "student", res);
  if (!student) return;
  const complaints = db
    .prepare("SELECT * FROM complaints WHERE studentId = ? ORDER BY createdAt DESC")
    .all(req.params.id)
    .map((record) => {
      const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(record.sheetId);
    return {
      ...record,
      course: sheet ? courseOfExam(sheet.examId) : null,
      latestPdfUrl: record.pdfFileUrl || sheet?.fileUrl || null,
    };
  });
  res.json(complaints);
});

app.get("/api/students/:id/notifications", (req, res) => {
  const student = requireUser(req.params.id, "student", res);
  if (!student) return;
  const notifications = db.prepare("SELECT * FROM notifications WHERE userId = ? ORDER BY createdAt DESC").all(req.params.id);
  res.json(notifications);
});

app.post("/api/discrepancies", (req, res) => {
  const { sheetId, studentId, question, message } = req.body || {};
  if (!sheetId || !studentId || !question || !message) {
    return res.status(400).json({ error: "sheetId, studentId, question and message are required" });
  }
  const record = {
    id: nextId("D", db.prepare("SELECT id FROM discrepancies").all()),
    sheetId,
    studentId,
    question,
    message,
    status: "Submitted",
    createdAt: new Date().toISOString().slice(0, 10),
  };
  db.prepare(`
    INSERT INTO discrepancies (id, sheetId, studentId, question, message, status, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(record.id, sheetId, studentId, question, message, record.status, record.createdAt);
  res.status(201).json(record);
});

app.patch("/api/discrepancies/:id", (req, res) => {
  const record = db.prepare("SELECT * FROM discrepancies WHERE id = ?").get(req.params.id);
  if (!record) return res.status(404).json({ error: "Discrepancy not found" });
  const { status } = req.body || {};
  if (status) {
    db.prepare("UPDATE discrepancies SET status = ? WHERE id = ?").run(status, req.params.id);
  }
  res.json(db.prepare("SELECT * FROM discrepancies WHERE id = ?").get(req.params.id));
});

app.get("/api/faculty/:id/dashboard", (req, res) => {
  const faculty = requireUser(req.params.id, "faculty", res);
  if (!faculty) return;

  const sheets = db.prepare("SELECT * FROM sheets WHERE uploadedBy = ? ORDER BY createdAt DESC").all(faculty.id);
  const discrepancies = db.prepare("SELECT discrepancies.* FROM discrepancies JOIN sheets ON sheets.id = discrepancies.sheetId WHERE sheets.uploadedBy = ? ORDER BY discrepancies.createdAt DESC").all(faculty.id);
  const pending = discrepancies.filter((record) => ["Submitted", "Under Review", "Escalated"].includes(record.status));
  const resolved = discrepancies.filter((record) => record.status === "Resolved");
  const pendingWithDetail = pending.map((record) => {
    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(record.sheetId);
    const student = db.prepare("SELECT * FROM users WHERE id = ?").get(record.studentId);
    return { ...record, studentName: student?.name || null, course: sheet ? courseOfExam(sheet.examId) : null };
  });
  res.json({
    faculty: safeUser(faculty),
    stats: {
      sheetsAssigned: sheets.length,
      awaitingVerification: sheets.filter((sheet) => !sheet.published).length,
      pendingRequests: pending.length,
      resolvedThisMonth: resolved.length,
    },
    pendingDiscrepancies: pendingWithDetail,
  });
});

app.get("/api/faculty/:id/sheets", (req, res) => {
  const faculty = requireUser(req.params.id, "faculty", res);
  if (!faculty) return;
  const sheets = db.prepare("SELECT * FROM sheets WHERE studentId IS NOT NULL AND uploadedBy = ? ORDER BY createdAt DESC").all(faculty.id).map(sheetSummary);
  res.json(sheets);
});

app.get("/api/faculty/:id/unassigned-sheets", (req, res) => {
  const faculty = requireUser(req.params.id, "faculty", res);
  if (!faculty) return;
  const sheets = db
    .prepare("SELECT * FROM sheets WHERE studentId IS NULL AND uploadedBy = ? ORDER BY createdAt DESC")
    .all(faculty.id)
    .map(sheetSummary);
  res.json(sheets);
});

function managedPdfPath(url) {
  if (typeof url !== "string" || !url.startsWith("/files/generated/pdfs/")) return null;
  let relative;
  try { relative = decodeURIComponent(url.slice("/files/generated/pdfs/".length)); } catch { return null; }
  const parts = relative.split("/");
  if (parts.length > 2 || (parts.length === 2 && !["originals", "annotated"].includes(parts[0])) || parts.some((part) => !part || part === "." || part === ".." || part.includes("\\")) || !relative.toLowerCase().endsWith(".pdf")) return null;
  return path.join(GENERATED_PDF_DIR, ...parts);
}

app.post("/api/faculty/:id/sheets/delete", (req, res) => {
  if (!requireUser(req.params.id, "faculty", res)) return;
  const { sheetIds, allUnassigned } = req.body || {};
  if (allUnassigned !== true && (!Array.isArray(sheetIds) || !sheetIds.length || sheetIds.some((id) => typeof id !== "string" || !id.trim()) || new Set(sheetIds).size !== sheetIds.length)) {
    return res.status(400).json({ error: "Provide distinct sheet IDs or request all unassigned sheets" });
  }
  if (allUnassigned === true && sheetIds !== undefined) return res.status(400).json({ error: "Choose sheet IDs or all unassigned sheets, not both" });
  try {
    db.exec("BEGIN IMMEDIATE");
    const ids = allUnassigned === true
      ? db.prepare("SELECT id FROM sheets WHERE studentId IS NULL AND uploadedBy = ?").all(res.locals.user.id).map((sheet) => sheet.id)
      : sheetIds;
    const find = db.prepare("SELECT id FROM sheets WHERE id = ? AND uploadedBy = ?");
    if (ids.some((id) => !find.get(id, res.locals.user.id))) {
      db.exec("ROLLBACK");
      return res.status(404).json({ error: "A selected sheet no longer exists; refresh and try again" });
    }
    const pdfCandidates = new Set();
    const getSheet = db.prepare("SELECT fileUrl, originalFileUrl FROM sheets WHERE id = ?");
    const getComplaints = db.prepare("SELECT pdfFileUrl FROM complaints WHERE sheetId = ?");
    for (const id of ids) {
      const sheet = getSheet.get(id);
      for (const url of [sheet.fileUrl, sheet.originalFileUrl, ...getComplaints.all(id).map((complaint) => complaint.pdfFileUrl)]) {
        const pdfPath = managedPdfPath(url);
        if (pdfPath) pdfCandidates.add(pdfPath);
      }
      const originalPath = managedPdfPath(sheet.originalFileUrl);
      if (originalPath && path.dirname(originalPath) === GENERATED_ORIGINAL_PDF_DIR) pdfCandidates.add(path.join(GENERATED_PDF_DIR, path.basename(originalPath)));
      for (const filename of fs.readdirSync(GENERATED_ANNOTATED_PDF_DIR)) {
        if (filename.startsWith(`faculty-${id}-`) && filename.toLowerCase().endsWith(".pdf")) pdfCandidates.add(path.join(GENERATED_ANNOTATED_PDF_DIR, filename));
      }
    }
    const deleteQuiz = db.prepare("DELETE FROM quiz_extractions WHERE sheetId = ?");
    const deleteComplaints = db.prepare("DELETE FROM complaints WHERE sheetId = ?");
    const deleteDiscrepancies = db.prepare("DELETE FROM discrepancies WHERE sheetId = ?");
    const deleteSheet = db.prepare("DELETE FROM sheets WHERE id = ?");
    for (const id of ids) {
      deleteQuiz.run(id);
      deleteComplaints.run(id);
      deleteDiscrepancies.run(id);
      deleteSheet.run(id);
    }
    const referencedPdfs = new Set();
    const referencedNames = new Set();
    for (const row of db.prepare("SELECT fileUrl, originalFileUrl FROM sheets").all()) {
      for (const url of [row.fileUrl, row.originalFileUrl]) {
        const pdfPath = managedPdfPath(url);
        if (pdfPath) { referencedPdfs.add(pdfPath); referencedNames.add(path.basename(pdfPath)); }
      }
    }
    for (const row of db.prepare("SELECT pdfFileUrl FROM complaints").all()) {
      const pdfPath = managedPdfPath(row.pdfFileUrl);
      if (pdfPath) { referencedPdfs.add(pdfPath); referencedNames.add(path.basename(pdfPath)); }
    }
    db.exec("COMMIT");
    const fileErrors = [];
    for (const pdfPath of pdfCandidates) {
      if (referencedPdfs.has(pdfPath) || (path.dirname(pdfPath) === GENERATED_PDF_DIR && referencedNames.has(path.basename(pdfPath)))) continue;
      try { fs.rmSync(pdfPath, { force: true }); } catch (error) { fileErrors.push({ file: path.relative(DATA_DIR, pdfPath), error: error.message }); }
    }
    res.json({ deleted: ids.length, sheetIds: ids, fileErrors });
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    handleDbError(res, error);
  }
});

app.post("/api/faculty/:id/sheets/:sheetId/quiz-extract", mixedUpload.fields([{ name: "images", maxCount: 20 }, { name: "video", maxCount: 1 }]), async (req, res) => {
  try {
    if (!requireUser(req.params.id, "faculty", res)) return;
    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ? AND uploadedBy = ?").get(req.params.sheetId, req.params.id);
    if (!sheet) return res.status(404).json({ error: "Sheet not found" });
    const session = String(req.body.session || "").trim();
    const semester = String(req.body.semester || "").toUpperCase();
    const quizNumber = String(req.body.quizNumber || "").trim();
    if (!session || !["ODD", "EVEN", "SUMMER"].includes(semester) || (quizNumber && !/^[1-9]\d*$/.test(quizNumber))) return res.status(400).json({ error: "Valid session, semester, and optional quiz number are required" });
    const exams = db.prepare("SELECT * FROM exams WHERE LOWER(title) = 'quiz' AND session = ? AND semester = ?").all(session, semester).filter((exam) => !quizNumber || String(exam.quizNumber) === quizNumber);
    const mappings = exams.flatMap((exam) => readExaminationFormat(exam.id).sets.filter((set) => set.ocrSetCode && set.ocrTemplate).map((set) => ({ course_code: courseOfExam(exam.id)?.code, set_code: set.ocrSetCode, template: set.ocrTemplate, exam_id: exam.id, set_id: set.id, questions: set.questions, quiz_number: exam.quizNumber })));
    const defaults = JSON.parse(fs.readFileSync(OCR_TEMPLATE_MANIFEST, "utf8")).default_mappings || [];
    mappings.push(...defaults.filter((mapping) => {
      if (mapping.session !== session || mapping.semester !== semester || mapping.exam_type.toLowerCase() !== "quiz" || (mapping.quiz_number && String(mapping.quiz_number) !== quizNumber)) return false;
      return !mapping.set_code || !mappings.some((existing) => String(existing.course_code || "").toUpperCase() === String(mapping.course_code || "").toUpperCase() && String(existing.set_code || "").toUpperCase() === String(mapping.set_code).toUpperCase());
    }));
    const form = new FormData();
    form.append("mappings", JSON.stringify(mappings));
    if (req.body.expectedCourse) form.append("expected_course", req.body.expectedCourse);
    if (req.body.expectedTemplate) form.append("expected_template", req.body.expectedTemplate);
    if (req.body.template) form.append("template", req.body.template);
    for (const file of req.files?.images || []) appendFile(form, "images", file);
    if (req.files?.video?.[0]) appendFile(form, "video", req.files.video[0]);
    const result = await forwardToCv("/api/quiz/extract", form);
    if (result.status === "extracted") {
      const roll = String(result.metadata?.roll_number || "").trim();
      const course = String(result.metadata?.course_code || "").toUpperCase();
      const exam = result.exam_id ? exams.find((entry) => entry.id === result.exam_id && courseOfExam(entry.id)?.code.toUpperCase() === course) : null;
      if (result.exam_id && !exam) throw new Error("Invalid examination returned by CV service");
      const trustedIdentity = result.metadata?.roll_number_confidence >= 0.85 && Boolean(course);
      const student = roll && trustedIdentity ? db.prepare("SELECT id FROM users WHERE role = 'student' AND LOWER(id) = LOWER(?)").get(roll) : null;
      db.prepare("INSERT INTO quiz_extractions (sheetId, result) VALUES (?, ?) ON CONFLICT(sheetId) DO UPDATE SET result = excluded.result").run(sheet.id, JSON.stringify(result));
      db.prepare("UPDATE sheets SET examId = ?, detectedRollNumber = ?, studentId = COALESCE(studentId, ?) WHERE id = ?").run(exam?.id || null, roll || null, student?.id || null, sheet.id);
      result.assignedStudentId = student?.id || sheet.studentId || null;
    }
    res.json(result);
  } catch (error) { handleDbError(res, error); }
});

app.get("/api/faculty/:id/sheets/:sheetId/quiz", (req, res) => {
  if (!requireUser(req.params.id, "faculty", res)) return;
  const row = db.prepare("SELECT quiz_extractions.result FROM quiz_extractions JOIN sheets ON sheets.id = quiz_extractions.sheetId WHERE sheets.id = ? AND sheets.uploadedBy = ?").get(req.params.sheetId, req.params.id);
  if (!row) return res.status(404).json({ error: "Quiz extraction not found" });
  res.json(JSON.parse(row.result));
});

app.post("/api/faculty/:id/sheets/:sheetId/quiz/evaluate", (req, res) => {
  try {
    if (!requireUser(req.params.id, "faculty", res)) return;
    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ? AND uploadedBy = ?").get(req.params.sheetId, req.params.id);
    if (!sheet) return res.status(404).json({ error: "Sheet not found" });
    const row = db.prepare("SELECT result FROM quiz_extractions WHERE sheetId = ?").get(sheet.id);
    if (!row) return res.status(404).json({ error: "Quiz extraction not found" });
    const exam = sheet.examId ? db.prepare("SELECT * FROM exams WHERE id = ?").get(sheet.examId) : null;
    const result = JSON.parse(row.result);
    const evaluation = calculateQuizEvaluation({ ...exam, courseCode: exam ? courseOfExam(exam.id)?.code : null }, exam ? readExaminationFormat(exam.id) : { sets: [] }, result);
    result.evaluation = { signature: evaluation.signature };
    db.prepare("UPDATE quiz_extractions SET result = ? WHERE sheetId = ?").run(JSON.stringify(result), sheet.id);
    res.json(sheetSummary(sheet));
  } catch (error) {
    res.status(400).json({ error: error.message || "Could not evaluate quiz" });
  }
});

app.put("/api/faculty/:id/sheets/:sheetId/quiz", (req, res) => {
  if (!requireUser(req.params.id, "faculty", res)) return;
  const row = db.prepare("SELECT quiz_extractions.result FROM quiz_extractions JOIN sheets ON sheets.id = quiz_extractions.sheetId WHERE sheets.id = ? AND sheets.uploadedBy = ?").get(req.params.sheetId, req.params.id);
  if (!row) return res.status(404).json({ error: "Quiz extraction not found" });
  const result = JSON.parse(row.result);
  const answers = req.body?.answers;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return res.status(400).json({ error: "Answers are required" });
  for (const question of result.questions) {
    const supplied = Object.hasOwn(answers, String(question.question_number));
    if (!question.review_required && !supplied) continue;
    const answer = String(answers[question.question_number] || "").toUpperCase();
    if (!["A", "B", "C", "D"].includes(answer)) return res.status(400).json({ error: `Choose an answer for question ${question.question_number}` });
    question.option = answer;
    question.review_required = false;
    question.manually_reviewed = true;
  }
  db.prepare("UPDATE quiz_extractions SET result = ? WHERE sheetId = ?").run(JSON.stringify(result), req.params.sheetId);
  res.json(result);
});

app.get("/api/faculty/:id/sheets/:sheetId/quiz.jsonl", (req, res) => {
  if (!requireUser(req.params.id, "faculty", res)) return;
  const row = db.prepare("SELECT quiz_extractions.result FROM quiz_extractions JOIN sheets ON sheets.id = quiz_extractions.sheetId WHERE sheets.id = ? AND sheets.uploadedBy = ?").get(req.params.sheetId, req.params.id);
  if (!row) return res.status(404).json({ error: "Quiz extraction not found" });
  const result = JSON.parse(row.result);
  if (result.questions.some((question) => question.review_required)) return res.status(409).json({ error: "Review uncertain answers before downloading" });
  res.type("application/x-ndjson").attachment(`${req.params.sheetId}-answers.jsonl`).send(result.questions.map((question) => JSON.stringify({ question_number: question.question_number, option: question.option, confidence: question.confidence, manually_reviewed: Boolean(question.manually_reviewed) })).join("\n") + "\n");
});

app.patch("/api/faculty/:id/sheets/:sheetId/exam", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;

    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(req.params.sheetId);
    if (!sheet) return res.status(404).json({ error: "Sheet not found" });

    const examId = String(req.body?.examId || "").trim();
    const exam = examId ? db.prepare("SELECT * FROM exams WHERE id = ?").get(examId) : null;
    if (examId && !exam) return res.status(404).json({ error: "Exam not found" });

    db.prepare("UPDATE sheets SET examId = ? WHERE id = ?").run(examId || null, sheet.id);
    res.json(sheetSummary(db.prepare("SELECT * FROM sheets WHERE id = ?").get(sheet.id)));
  } catch (error) {
    handleDbError(res, error);
  }
});

app.get("/api/faculty/:id/complaints", (req, res) => {
  const faculty = requireUser(req.params.id, "faculty", res);
  if (!faculty) return;
  const complaints = db.prepare("SELECT complaints.* FROM complaints JOIN sheets ON sheets.id = complaints.sheetId WHERE sheets.uploadedBy = ? ORDER BY complaints.createdAt DESC").all(faculty.id).map((record) => {
    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(record.sheetId);
    const student = db.prepare("SELECT * FROM users WHERE id = ?").get(record.studentId);
    return {
      ...record,
      studentName: student?.name || null,
      studentEmail: student?.email || null,
      course: sheet ? courseOfExam(sheet.examId) : null,
      latestPdfUrl: record.pdfFileUrl || sheet?.fileUrl || null,
    };
  });
  res.json(complaints);
});

app.get("/api/students/:id/complaints/:complaintId", (req, res) => {
  const student = requireUser(req.params.id, "student", res);
  if (!student) return;
  const complaint = db.prepare("SELECT * FROM complaints WHERE id = ? AND studentId = ?").get(req.params.complaintId, student.id);
  if (!complaint) return res.status(404).json({ error: "Complaint not found" });
  const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(complaint.sheetId);
  res.json({
    ...complaint,
    course: sheet ? courseOfExam(sheet.examId) : null,
    latestPdfUrl: complaint.pdfFileUrl || sheet?.fileUrl || null,
  });
});

app.get("/api/faculty/:id/complaints/:complaintId", (req, res) => {
  const faculty = requireUser(req.params.id, "faculty", res);
  if (!faculty) return;
  const complaint = db.prepare("SELECT * FROM complaints WHERE id = ?").get(req.params.complaintId);
  if (!complaint) return res.status(404).json({ error: "Complaint not found" });
  const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(complaint.sheetId);
  const student = db.prepare("SELECT * FROM users WHERE id = ?").get(complaint.studentId);
  res.json({
    ...complaint,
    studentName: student?.name || null,
    studentEmail: student?.email || null,
    course: sheet ? courseOfExam(sheet.examId) : null,
    latestPdfUrl: complaint.pdfFileUrl || sheet?.fileUrl || null,
  });
});

app.get("/api/faculty/:id/history", (req, res) => {
  const faculty = requireUser(req.params.id, "faculty", res);
  if (!faculty) return;
  const resolved = db
    .prepare("SELECT discrepancies.* FROM discrepancies JOIN sheets ON sheets.id = discrepancies.sheetId WHERE sheets.uploadedBy = ? AND discrepancies.status IN ('Resolved', 'Accepted', 'Rejected') ORDER BY discrepancies.createdAt DESC")
    .all(faculty.id)
    .map((record) => {
      const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(record.sheetId);
      const student = db.prepare("SELECT * FROM users WHERE id = ?").get(record.studentId);
      return { ...record, studentName: student?.name || null, course: sheet ? courseOfExam(sheet.examId) : null };
    });
  res.json(resolved);
});

app.post("/api/faculty/:id/sheets/process-video", videoUpload.single("video"), async (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;
    if (!req.file) return res.status(400).json({ error: "video file is required" });

    const formData = new FormData();
    appendFile(formData, "video", req.file);
    for (const [key, value] of Object.entries(req.body || {})) {
      if (key !== "output_name" && value !== undefined && value !== null) formData.append(key, String(value));
    }
    formData.append("output_name", `answer_sheet_${crypto.randomUUID()}.pdf`);

    const cvResult = await forwardToCv("/api/video-to-pdf", formData);
    const sheetId = nextId("SH", db.prepare("SELECT id FROM sheets").all());
    const createdAt = new Date().toISOString().slice(0, 10);
    const originalFileName = storePdf(path.join(GENERATED_PDF_DIR, cvResult.pdf_name), GENERATED_ORIGINAL_PDF_DIR, cvResult.pdf_name);
    db.prepare(`
      INSERT INTO sheets
        (id, examId, studentId, published, evaluations, fileName, fileUrl, originalFileName, originalFileUrl, detectedRollNumber, detectedName, uploadedBy, createdAt, sourceType)
      VALUES (?, NULL, NULL, 0, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)
    `).run(
      sheetId,
      "[]",
      originalFileName,
      `/files/generated/pdfs/originals/${originalFileName}`,
      originalFileName,
      `/files/generated/pdfs/originals/${originalFileName}`,
      faculty.id,
      createdAt,
      "video"
    );
    res.status(201).json({
      ...cvResult,
      sheetId,
      pdfUrl: `/files/generated/pdfs/originals/${originalFileName}`,
      sourceVideo: `/files/uploaded/videos/${req.file.filename}`,
    });
  } catch (error) {
    handleDbError(res, error);
  }
});

app.post("/api/students/:id/sheets/:sheetId/complaints", pdfUpload.single("pdf"), (req, res) => {
  try {
    const student = requireUser(req.params.id, "student", res);
    if (!student) return;
    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(req.params.sheetId);
    if (!sheet) return res.status(404).json({ error: "Sheet not found" });
    if (sheet.studentId !== student.id || !sheet.published) {
      return res.status(403).json({ error: "You can only complain about your own sheet" });
    }

    const { title, description } = req.body || {};
    if (!title?.trim() || !description?.trim()) {
      return res.status(400).json({ error: "title and description are required" });
    }
    if (!req.file) {
      return res.status(400).json({ error: "annotated pdf is required" });
    }

    const complaintId = nextId("C", db.prepare("SELECT id FROM complaints").all());
    const sourceBuffer = req.file.buffer || (req.file.path ? fs.readFileSync(req.file.path) : null);
    if (!sourceBuffer) {
      return res.status(400).json({ error: "annotated pdf buffer is missing" });
    }
    const storedFileName = `${complaintId}-${req.file.originalname || req.file.filename || "complaint.pdf"}`;
    const targetPath = path.join(GENERATED_ANNOTATED_PDF_DIR, storedFileName);
    fs.writeFileSync(targetPath, sourceBuffer);
    const fileUrl = `/files/generated/pdfs/annotated/${storedFileName}`;
    const createdAt = new Date().toISOString().slice(0, 10);
    const annotationData = req.body?.annotationData || "[]";

    db.prepare(`
      INSERT INTO complaints (id, sheetId, studentId, title, description, pdfFileName, pdfFileUrl, annotationData, status, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)
    `).run(complaintId, sheet.id, student.id, title.trim(), description.trim(), storedFileName, fileUrl, annotationData, createdAt);

    db.prepare(`
      INSERT INTO notifications (id, userId, message, createdAt, read)
      VALUES (?, ?, ?, ?, 0)
    `).run(
      nextId("N", db.prepare("SELECT id FROM notifications").all()),
      sheet.uploadedBy || student.id,
      `A complaint was submitted for sheet ${sheet.id}`,
      createdAt
    );

    res.status(201).json({
      complaintId,
      sheetId: sheet.id,
      title: title.trim(),
      description: description.trim(),
      pdfName: storedFileName,
      pdfUrl: fileUrl,
      annotationData,
      status: "Pending",
      createdAt,
    });
  } catch (error) {
    handleDbError(res, error);
  }
});

app.post("/api/faculty/:id/sheets/:sheetId/evaluation-pdf", pdfUpload.single("pdf"), (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;

    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(req.params.sheetId);
    if (!sheet) return res.status(404).json({ error: "Sheet not found" });
    if (!req.file?.buffer) return res.status(400).json({ error: "annotated pdf is required" });

    const evaluations = normalizeEvaluationMarks(
      req.body?.evaluationData ?? "[]",
      JSON.parse(sheet.evaluations || "[]")
    );

    const fileName = `faculty-${sheet.id}-${Date.now()}.pdf`;
    const fileUrl = `/files/generated/pdfs/annotated/${fileName}`;
    fs.writeFileSync(path.join(GENERATED_ANNOTATED_PDF_DIR, fileName), req.file.buffer);

    db.prepare("UPDATE sheets SET fileName = ?, fileUrl = ?, evaluations = ? WHERE id = ?").run(
      fileName,
      fileUrl,
      JSON.stringify(evaluations),
      sheet.id
    );
    res.status(201).json(sheetSummary(db.prepare("SELECT * FROM sheets WHERE id = ?").get(sheet.id)));
  } catch (error) {
    handleDbError(res, error);
  }
});

app.post("/api/faculty/:id/sheets/:sheetId/reset-to-original", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;

    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(req.params.sheetId);
    if (!sheet) return res.status(404).json({ error: "Sheet not found" });
    if (!sheet.originalFileName || !sheet.originalFileUrl) {
      return res.status(400).json({ error: "This sheet has no original PDF to restore" });
    }

    db.prepare("UPDATE sheets SET fileName = ?, fileUrl = ?, evaluations = '[]' WHERE id = ?").run(
      sheet.originalFileName,
      sheet.originalFileUrl,
      sheet.id
    );
    const quizRow = db.prepare("SELECT result FROM quiz_extractions WHERE sheetId = ?").get(sheet.id);
    if (quizRow) {
      const result = JSON.parse(quizRow.result);
      delete result.evaluation;
      db.prepare("UPDATE quiz_extractions SET result = ? WHERE sheetId = ?").run(JSON.stringify(result), sheet.id);
    }
    res.json(sheetSummary(db.prepare("SELECT * FROM sheets WHERE id = ?").get(sheet.id)));
  } catch (error) {
    handleDbError(res, error);
  }
});

app.patch("/api/faculty/:id/complaints/:complaintId", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;
    const complaint = db.prepare("SELECT * FROM complaints WHERE id = ?").get(req.params.complaintId);
    if (!complaint) return res.status(404).json({ error: "Complaint not found" });

    const { status, comment = "" } = req.body || {};
    const allowedStatuses = new Set(["Pending", "Under Review", "Resolved", "Rejected"]);
    if (!allowedStatuses.has(status)) {
      return res.status(400).json({ error: "Invalid complaint status" });
    }

    db.prepare("UPDATE complaints SET status = ?, resolutionComment = ? WHERE id = ?").run(status, comment || "", complaint.id);
    res.json({ ...complaint, status, resolutionComment: comment || "" });
  } catch (error) {
    handleDbError(res, error);
  }
});

app.post("/api/faculty/:id/sheets/process-images", imageUpload.array("images"), async (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: "at least one image is required" });

    const formData = new FormData();
    for (const file of files) {
      appendFile(formData, "images", file);
    }
    for (const [key, value] of Object.entries(req.body || {})) {
      if (key !== "output_name" && value !== undefined && value !== null) formData.append(key, String(value));
    }
    formData.append("output_name", `answer_sheet_${crypto.randomUUID()}.pdf`);

    const cvResult = await forwardToCv("/api/images-to-pdf", formData);
    const sheetId = nextId("SH", db.prepare("SELECT id FROM sheets").all());
    const createdAt = new Date().toISOString().slice(0, 10);
    const originalFileName = storePdf(path.join(GENERATED_PDF_DIR, cvResult.pdf_name), GENERATED_ORIGINAL_PDF_DIR, cvResult.pdf_name);
    db.prepare(`
      INSERT INTO sheets
        (id, examId, studentId, published, evaluations, fileName, fileUrl, originalFileName, originalFileUrl, detectedRollNumber, detectedName, uploadedBy, createdAt, sourceType)
      VALUES (?, NULL, NULL, 0, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)
    `).run(
      sheetId,
      "[]",
      originalFileName,
      `/files/generated/pdfs/originals/${originalFileName}`,
      originalFileName,
      `/files/generated/pdfs/originals/${originalFileName}`,
      faculty.id,
      createdAt,
      "images"
    );
    res.status(201).json({
      ...cvResult,
      sheetId,
      pdfUrl: `/files/generated/pdfs/originals/${originalFileName}`,
      sourceImages: files.map((file) => `/files/uploaded/images/${file.filename}`),
    });
  } catch (error) {
    handleDbError(res, error);
  }
});

app.post(
  "/api/faculty/:id/sheets/modify",
  mixedUpload.fields([
    { name: "pdf", maxCount: 1 },
    { name: "image", maxCount: 1 },
  ]),
  async (req, res) => {
    try {
      const faculty = requireUser(req.params.id, "faculty", res);
      if (!faculty) return;

      const formData = new FormData();
      const fields = req.body || {};
      const pdfFile = req.files?.pdf?.[0];
      const imageFile = req.files?.image?.[0];

      if (fields.source_pdf_name && !db.prepare("SELECT 1 FROM sheets WHERE uploadedBy = ? AND (fileName = ? OR originalFileName = ?)").get(faculty.id, fields.source_pdf_name, fields.source_pdf_name)) return res.status(404).json({ error: "Source PDF not found" });

      if (pdfFile) appendFile(formData, "pdf", pdfFile);
      if (imageFile) appendFile(formData, "image", imageFile);

      for (const [key, value] of Object.entries(fields)) {
        if (key !== "output_name" && value !== undefined && value !== null) formData.append(key, String(value));
      }
      formData.append("output_name", `answer_sheet_${crypto.randomUUID()}.pdf`);

      const cvResult = await forwardToCv("/api/pdf/modify", formData);
      const originalFileName = storePdf(path.join(GENERATED_PDF_DIR, cvResult.output_pdf), GENERATED_ORIGINAL_PDF_DIR, cvResult.output_pdf);
      const sheetId = nextId("SH", db.prepare("SELECT id FROM sheets").all());
      const fileUrl = `/files/generated/pdfs/originals/${originalFileName}`;
      db.prepare("INSERT INTO sheets (id, uploadedBy, createdAt, sourceType, fileName, fileUrl, originalFileName, originalFileUrl) VALUES (?, ?, ?, 'pdf', ?, ?, ?, ?)").run(sheetId, faculty.id, new Date().toISOString().slice(0, 10), originalFileName, fileUrl, originalFileName, fileUrl);
      res.status(201).json({
        ...cvResult,
        sheetId,
        pdfUrl: fileUrl,
      });
    } catch (error) {
      handleDbError(res, error);
    }
  }
);

app.post("/api/faculty/:id/sheets/assign", (req, res) => {
  try {
    const faculty = requireUser(req.params.id, "faculty", res);
    if (!faculty) return;
    const { fileName, pdfName, pdfUrl, examId, studentId, rollNumber, name, sourceType = "pdf", pagesExtracted = 0, sheetId } = req.body || {};
    if (!sheetId) return res.status(400).json({ error: "An existing uploaded sheet is required" });
    if (!studentId) {
      return res.status(400).json({ error: "studentId is required" });
    }
    const student = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'student'").get(studentId);
    if (!student) return res.status(404).json({ error: "No matching student account for that ID" });
    const exam = examId ? db.prepare("SELECT * FROM exams WHERE id = ?").get(examId) : null;
    if (examId && !exam) return res.status(404).json({ error: "Exam not found" });

    const targetSheetId = sheetId || nextId("SH", db.prepare("SELECT id FROM sheets").all());
    const createdAt = new Date().toISOString().slice(0, 10);
    const finalFileName = pdfName || fileName || null;
    const finalFileUrl = pdfUrl || (finalFileName ? `/files/generated/pdfs/${finalFileName}` : null);
    const existing = sheetId ? db.prepare("SELECT * FROM sheets WHERE id = ?").get(sheetId) : null;
    if (sheetId && !existing) {
      return res.status(404).json({ error: "Sheet not found" });
    }
    if (sheetId) {
      db.prepare(`
        UPDATE sheets
        SET examId = ?, studentId = ?, published = 0, detectedRollNumber = COALESCE(?, detectedRollNumber), detectedName = COALESCE(?, detectedName)
        WHERE id = ?
      `).run(
        examId || null,
        studentId,
        rollNumber || null,
        name || null,
        targetSheetId
      );
    } else {
      db.prepare(`
        INSERT INTO sheets
          (id, examId, studentId, published, evaluations, fileName, fileUrl, originalFileName, originalFileUrl, detectedRollNumber, detectedName, uploadedBy, createdAt, sourceType)
        VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        targetSheetId,
        examId || null,
        studentId,
        JSON.stringify([]),
        finalFileName,
        finalFileUrl,
        finalFileName,
        finalFileUrl,
        rollNumber || null,
        name || null,
        faculty.id,
        createdAt,
        sourceType
      );
    }

    db.prepare(`
      INSERT INTO notifications (id, userId, message, createdAt, read)
      VALUES (?, ?, ?, ?, 0)
    `).run(
      nextId("N", db.prepare("SELECT id FROM notifications").all()),
      student.id,
      exam ? `A new answer sheet was uploaded for ${exam.courseId || "your course"}` : "A new answer sheet is ready for review",
      "just now"
    );

    const created = db.prepare("SELECT * FROM sheets WHERE id = ?").get(targetSheetId);
    res.status(201).json(sheetSummary(created));
  } catch (error) {
    handleDbError(res, error);
  }
});

app.patch("/api/sheets/:sheetId/publish", (req, res) => {
  try {
    const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(req.params.sheetId);
    if (!sheet) return res.status(404).json({ error: "Sheet not found" });
    db.prepare("UPDATE sheets SET published = 1 WHERE id = ?").run(req.params.sheetId);
    const updated = db.prepare("SELECT * FROM sheets WHERE id = ?").get(req.params.sheetId);
    res.json(sheetSummary(updated));
  } catch (error) {
    handleDbError(res, error);
  }
});

app.get("/api/admin/dashboard", (_req, res) => {
  const students = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'student'").get().count;
  const faculty = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'faculty'").get().count;
  const sheets = db.prepare("SELECT COUNT(*) AS count FROM sheets").get().count;
  const openDiscrepancies = db.prepare("SELECT COUNT(*) AS count FROM discrepancies WHERE status != 'Resolved'").get().count;
  const escalations = db
    .prepare("SELECT * FROM discrepancies WHERE status = 'Escalated' ORDER BY createdAt DESC")
    .all()
    .map((record) => {
      const student = db.prepare("SELECT * FROM users WHERE id = ?").get(record.studentId);
      const sheet = db.prepare("SELECT * FROM sheets WHERE id = ?").get(record.sheetId);
      return { ...record, studentName: student?.name || null, course: sheet ? courseOfExam(sheet.examId) : null };
    });
  res.json({
    stats: { students, faculty, sheetsProcessed: sheets, openDiscrepancies },
    escalations,
  });
});

app.get("/api/admin/students", (_req, res) => {
  const students = db.prepare("SELECT * FROM users WHERE role = 'student' ORDER BY name").all().map((student) => {
    const sheetCount = db.prepare("SELECT COUNT(*) AS count FROM sheets WHERE studentId = ?").get(student.id).count;
    const discrepancyCount = db.prepare("SELECT COUNT(*) AS count FROM discrepancies WHERE studentId = ?").get(student.id).count;
    return { ...safeUser(student), sheetCount, discrepancyCount };
  });
  res.json(students);
});

app.get("/api/admin/faculty", (_req, res) => {
  const faculty = db.prepare("SELECT * FROM users WHERE role = 'faculty' ORDER BY name").all().map((member) => {
    const pendingCount = db.prepare(
      "SELECT COUNT(*) AS count FROM discrepancies WHERE status IN ('Submitted', 'Under Review', 'Escalated')"
    ).get().count;
    return { ...safeUser(member), pendingCount };
  });
  res.json(faculty);
});

app.get("/api/admin/examinations", (_req, res) => {
  const examinations = db.prepare("SELECT * FROM exams ORDER BY id").all().map((exam) => {
    const course = courseOfExam(exam.id);
    const sheetCount = db.prepare("SELECT COUNT(*) AS count FROM sheets WHERE examId = ?").get(exam.id).count;
    return { ...exam, course, sheetCount };
  });
  res.json(examinations);
});

app.get("/api/admin/answer-sheets", (_req, res) => {
  const sheets = db.prepare("SELECT * FROM sheets ORDER BY createdAt DESC").all().map(sheetSummary);
  res.json(sheets);
});

// Serve the built React app (production only; in dev Vite serves it).
// Must stay AFTER all /api and /files routes.
const FRONTEND_DIST = path.join(CODE_DIR, "frontend", "dist");
if (fs.existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  // SPA fallback for react-router paths (but never swallow API/file 404s)
  app.get(/^\/(?!api\/|files\/).*/, (_req, res) => {
    res.sendFile(path.join(FRONTEND_DIST, "index.html"));
  });
}

app.listen(PORT, HOST, () => {
  console.log(`SCBE backend running at http://${HOST}:${PORT}`);
});
