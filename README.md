# SCBE — Semi Computer-Based Evaluation

SCBE is a prototype for digitizing, evaluating, publishing, and reviewing physical answer sheets. Faculty can process videos of longer booklets or images of supported quiz layouts, mark the resulting PDFs, and respond to student complaints. Quiz OCR proposes handwritten A/B/C/D answers for human review; it does not replace faculty evaluation.

## Project layout

- `code/frontend/` — React and Vite portal, including the EmbedPDF viewer.
- `code/backend/` — Node.js API and SQLite application data.
- `code/cv/` — Python, OpenCV, and PaddleOCR service.
- `code/SCBE_OCR_Templates/` — registered quiz layouts and extraction scripts.
- `code/data/` — local, gitignored database, media, PDFs, and examination formats.
- `docs/` — project documentation; reports and journals are in their respective folders.

## Run locally

Use Node.js 24 and Python 3.13. Start the following in separate terminals, from the repository root:

```bash
cd code/cv
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r requirements.txt
./.venv/bin/python app.py
```

```bash
cd code/backend
npm install
npm run dev
```

```bash
cd code/frontend
npm install
npm run dev
```

Open `http://localhost:5173`. The frontend proxies `/api` and `/files` to Node on port 4000; Node calls the CV service on port 5000. Start CV before processing media. PaddleOCR may download model files on first use and can take time to initialize. If the CV environment was recreated, start it using `./.venv/bin/python` rather than an already-active shell environment.

## Typical workflow

1. Register faculty and student accounts. Faculty create courses, examinations, sets, and OCR mappings as needed.
2. Upload a video for a longer examination or images for a quiz. Quiz images are grouped into individual PDFs and processed using the detected course and set.
3. Review uncertain OCR answers and assign any unmatched sheets. Faculty can open the PDF viewer, annotate, add marks, and save the evaluation.
4. Publish the sheet to make it visible to the student. Students can view published sheets and submit complaints with annotated PDFs; faculty review and respond.

See [setup and workflow](docs/index.md), the [Node API](code/backend/README.md), [CV API](code/cv/README.md), and [OCR templates](code/SCBE_OCR_Templates/README.md).

## Amazon Linux EC2 setup

On an **Amazon Linux 2023 x86_64** instance with `sudo`, Git, network access, and sufficient disk and memory for PaddleOCR, clone the repository and run:

```bash
bash code/setup_ec2.sh
```

The script installs prerequisites, Node.js 24, Python 3.13 and application dependencies, builds the frontend, and installs `scbe-cv` and `scbe-node` systemd services. It does not reset the database or create sample accounts. An existing CV virtual environment must already use Python 3.13. Amazon Linux 2 and ARM instances are not supported by this script.

By default, Node serves the frontend and API over **HTTP on `0.0.0.0:80`**, while CV listens only on `127.0.0.1:5000`. Restrict the EC2 security-group rule for TCP 80 to trusted client IPs. This exposes an unauthenticated prototype over unencrypted HTTP: do not use real student data. An HTTPS-hosted iframe cannot load this HTTP endpoint; that requires an HTTPS domain and TLS reverse proxy.

To keep Node private instead, rerun the script with `SCBE_BIND_HOST=127.0.0.1`, then open a tunnel from your computer and visit `http://127.0.0.1:8080`:

```bash
ssh -i <key.pem> -L 8080:127.0.0.1:80 ec2-user@<ec2-host>
```

To apply an updated script on an existing instance, pull the changes, stop the old services with `sudo systemctl stop scbe-node scbe-cv`, then run `bash code/setup_ec2.sh`. The script recreates the managed service files, enables and starts them, and does not reset application data. Ensure nothing else is listening on port 80 before starting.

Check logs with `sudo journalctl -fu scbe-cv` or `sudo journalctl -fu scbe-node`; restart a service with `sudo systemctl restart scbe-cv` or `sudo systemctl restart scbe-node`. After frontend changes, rebuild with `cd code/frontend && npm ci && npm run build`; restart Node after backend changes and CV after Python changes. OCR models may download on first use.

## Reset local test data

**Destructive:** stop the Node backend first, then run `node code/quick_sample.js` from the repository root. It clears SQLite table records and files under `code/data/generated/` and `code/data/uploaded/`, then creates `test_student_one` and `test_faculty_one`, each with a password equal to its ID. Examination format files under `code/data/examinations/` are not cleared by this script.

## Prototype limitations

This is a development prototype, not a production-ready examination system. Passwords are salted and hashed, but the application does not yet implement secure session-based authentication and comprehensive access control. Do not expose it publicly or use real student records without a security review. OCR and PDF annotation behavior must be verified on representative sheets, and uncertain results must be checked by faculty.
