# Architecture and storage

The React frontend calls the Node API. Node stores records in SQLite and forwards media and OCR requests to the Python CV service. The CV service assembles PDFs and runs the layout-specific scripts in `code/SCBE_OCR_Templates/`. The services are designed for local development and share the `code/data/` directory.

## Data

| Location | Contents |
|---|---|
| `code/data/scbe.sqlite` | Users, sheets, examinations, quiz extraction results, complaints, and related records |
| `code/data/examinations/<exam-id>.json` | Sets, question formats, and examination-specific OCR mappings |
| `code/data/uploaded/videos/` and `images/` | Original media saved by Node |
| `code/data/generated/pdfs/originals/` | Original generated answer-sheet PDFs |
| `code/data/generated/pdfs/annotated/` | Faculty evaluation and student complaint PDF copies |

`code/data/` is gitignored. Keep backups separately if the data matters. The CV service initially writes generated PDFs into `code/data/generated/pdfs/`; Node moves generated answer sheets into `originals/`. Annotated complaint PDFs are separate from the sheet's current faculty evaluation PDF.

## OCR and review

The template registry is `code/SCBE_OCR_Templates/manifest.json`. Template IDs identify layouts, while examination format files map printed set codes to those IDs. Node filters mappings using session, semester, and optional quiz number; CV reads the course and set from the image. Course-wide fallbacks are also defined in the manifest.

The original layout expects one image; the Set A and Set B layouts each expect two. Recognition uses separate models for header text and handwritten options. Answers below 0.60 confidence, invalid options, and template-specific warnings are flagged for human review. A confident prediction can still be wrong, so faculty can inspect answers on the sheets page. Existing extracted results retain the flags created when they were processed.

## Security and limitations

Passwords use salted `scrypt` hashes. Server-side sessions use random HttpOnly, SameSite=Strict cookies, with hashed tokens stored in SQLite; API roles, sheet ownership, publication, and PDF access are checked against the session. Mutations require a custom same-origin request header. Set `SESSION_COOKIE_SECURE=true` when deploying behind HTTPS. Self-registration does not verify institutional identities or faculty roles, and the current HTTP deployment does not protect credentials or documents in transit. Further security and authorization review is required before using real exam data. OCR accuracy depends on layout and image quality; PDF annotations and complaint workflows require end-to-end testing.
