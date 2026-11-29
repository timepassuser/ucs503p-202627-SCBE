# SCBE Node backend

The Node API connects the React portal, SQLite, local file storage, and the CV service. Use Node.js 24:

```bash
cd code/backend
npm install
npm run dev
```

The default address is `http://127.0.0.1:4000`. `HOST`, `PORT`, and `CV_BASE_URL` can override the host, port, and CV address (default `http://127.0.0.1:5000`). Restart Node after changing server code. The CV service must be running for media and OCR processing.

The machine-readable OpenAPI document is `openapi.json` and is served at `/api/openapi.json` on both local and deployed Node servers. The sign-in page links to it.

## Storage and security

SQLite is stored at `code/data/scbe.sqlite`; examination formats are JSON files in `code/data/examinations/`. Node stores uploaded media under `code/data/uploaded/`, generated originals under `code/data/generated/pdfs/originals/`, and annotated copies under `code/data/generated/pdfs/annotated/`. Corresponding `/files/uploaded/...` and `/files/generated/pdfs/originals/...` or `/files/generated/pdfs/annotated/...` URLs serve files.

Passwords use salted `scrypt` hashes. Login and registration issue a 12-hour, server-side session in an HttpOnly, SameSite=Strict cookie; only a hash of its random token is stored in SQLite. Mutating API requests must include `X-SCBE-Request: 1`, and route roles, sheet ownership, publication, and PDF access are checked against the session. Faculty see sheets they uploaded. `GET /api/auth/session` restores the current login and `POST /api/auth/logout` revokes it. The frontend and API must be served from the same origin.

For HTTPS deployments set `SESSION_COOKIE_SECURE=true` in the Node service environment and restart it; TLS must be configured separately. HTTP does not protect passwords, cookies, or documents in transit. Self-registration does not verify institutional identities or faculty status, and further security review, abuse prevention, authorization testing, and deployment hardening are still needed. Do not expose real student data on the current HTTP deployment.

## Calling conventions

JSON requests use `Content-Type: application/json`. File uploads use `multipart/form-data`. `:id` in faculty and student routes is the relevant user ID. Responses are JSON unless noted; errors generally use `{ "error": "..." }`. The API is intended for the development frontend and its exact implementation is in `server.js`.

### Authentication and lookups

- `POST /api/auth/register` — JSON `id`, `name`, `role` (`student` or `faculty`), `password`, optional `email`, `programme`, `classSection`, `semester`, and `designation`.
- `POST /api/auth/login` — JSON `id`, `role`, `password`; returns a public user record.
- `GET /api/health`, `/api/users`, `/api/courses`, `/api/exams`, `/api/ocr-templates` — service and catalog lookups.
- `GET /api/sheets/:sheetId` — sheet details for its uploading faculty member or its assigned student after publication; the session, not a query-string ID, identifies the caller.

### Courses and examinations

- `GET /api/faculty/:id/courses` — courses and the faculty member's tags.
- `POST /api/faculty/:id/courses` — create a course; `POST` or `DELETE /api/faculty/:id/courses/:courseId/tag` adds or removes a tag.
- `POST /api/faculty/:id/exams` — JSON `courseId`, `type`, `session`, `semester`, optional `id`, and positive `quizNumber` for a quiz.
- `GET`, `PATCH`, or `DELETE /api/faculty/:id/exams/:examId` — inspect, edit, or delete an examination. A sheet-linked examination cannot be deleted.
- `PUT /api/faculty/:id/exams/:examId/format` — save the format JSON, including `sets`, questions, subparts, and optional `ocrSetCode`/`ocrTemplate` mappings.

### Faculty sheets and OCR

- `GET /api/faculty/:id/sheets` and `/api/faculty/:id/unassigned-sheets` — list assigned and unassigned sheets.
- `POST /api/faculty/:id/sheets/delete` — JSON `{ "sheetIds": ["SH-1", "SH-2"] }` deletes selected sheets, or `{ "allUnassigned": true }` deletes all currently unassigned sheets. Related complaints, discrepancies, and quiz extraction records are deleted atomically. Unshared generated PDFs associated with the deleted sheets are then removed; shared PDFs, uploaded images/videos, and existing notifications are retained. Any file-removal failures are returned in `fileErrors` after the records have been deleted.
- `POST /api/faculty/:id/sheets/process-video` — multipart `video` and optional CV settings such as `output_name`; creates a draft sheet and returns `sheetId` and `pdfUrl`.
- `POST /api/faculty/:id/sheets/process-images` — repeated multipart `images`, optional `output_name`; creates one draft PDF sheet from the supplied pages.
- `POST /api/faculty/:id/sheets/:sheetId/quiz-extract` — multipart repeated `images` or `video`, `session`, `semester`, optional `quizNumber`, `template`, `expectedCourse`, and `expectedTemplate`. Returns `extracted` with OCR results, `template_required` if a mapping is needed, or `format_required` if the detected set lacks a saved question format. This operates on an existing sheet.
- `GET /api/faculty/:id/sheets/:sheetId/quiz` — saved extraction; `PUT` with JSON `{ "answers": { "1": "A" } }` saves reviews. All flagged answers must be supplied.
- `POST /api/faculty/:id/sheets/:sheetId/quiz/evaluate` — grades reviewed MCQ answers using the detected course/set and the assigned quiz's saved set format and answer key. Rejects missing, extra or duplicate OCR questions, unresolved answers, mismatched mappings, and unsupported question types. Returns the updated sheet summary; no correct-answer key is exposed. Results persist and become invalid when their inputs change.
- `GET /api/faculty/:id/sheets/:sheetId/quiz.jsonl` — download answers after all flagged answers have been reviewed.
- `POST /api/faculty/:id/sheets/assign` — JSON `sheetId`, `studentId`, optional `examId`, `rollNumber`, and `name`. Assigning an existing sheet preserves its PDF and evaluation.
- `PATCH /api/faculty/:id/sheets/:sheetId/exam` — JSON `examId` (empty clears it).
- `POST /api/faculty/:id/sheets/:sheetId/evaluation-pdf` — multipart annotated `pdf` and JSON string `evaluationData`; saves a faculty evaluation copy and marks.
- `POST /api/faculty/:id/sheets/:sheetId/reset-to-original` — restores the original PDF and clears manual and automatic evaluation marks.
- `PATCH /api/sheets/:sheetId/publish` — publishes a sheet.
- `POST /api/faculty/:id/sheets/modify` — multipart `operation` (`delete_page`, `add_page`, `replace_page`), `source_pdf_name` or `pdf`, `page_number`, `image` when needed, and optional `output_name`.

### Students and complaints

- `GET /api/students/:id/dashboard`, `/sheets`, `/requests`, `/complaints`, `/notifications`, and `/profile` — student views under the same `/api/students/:id` prefix.
- `POST /api/students/:id/sheets/:sheetId/complaints` — multipart `title`, `description`, annotated `pdf`, and optional `annotationData`.
- `GET /api/students/:id/complaints/:complaintId` — student complaint detail.
- `GET /api/faculty/:id/complaints` and `/complaints/:complaintId` — faculty complaint list and detail.
- `PATCH /api/faculty/:id/complaints/:complaintId` — JSON `status` (`Pending`, `Under Review`, `Resolved`, `Rejected`) and optional `comment`.
- `POST /api/discrepancies` and `PATCH /api/discrepancies/:id` — legacy discrepancy submission and status update.
- `GET /api/faculty/:id/dashboard` and `/history` — faculty dashboard and history.

Admin read-only views use `GET /api/admin/dashboard`, `/students`, `/faculty`, `/examinations`, and `/answer-sheets` under the `/api/admin` prefix.
