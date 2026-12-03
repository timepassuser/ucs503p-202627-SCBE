# Getting started

SCBE runs three local services. Use Node.js 24 and Python 3.13, and run these commands from the repository root in separate terminals.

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

Open `http://localhost:5173`. CV normally listens on port 5000 and Node on port 4000. Start CV before processing a video or quiz; Node can start without it. The first OCR run may download models and take longer than later runs.

## Faculty workflow

1. Register a faculty account. Add courses and tag relevant ones, then create examinations and their sets and question formats.
2. For quizzes, configure the printed set code and question format on the examination page. The server registry maps UCS856 sets X83148FD7, X9861268B, XBCF19BE9, and XD94BF975 for 2025–26 ODD to the single-page template (internal ID `original_sheet`); its quiz number is unspecified. Answer extraction still requires a matching examination and set with saved questions. Template mappings are maintained in the server code and survive data resets.
3. In **Upload / Process**, select session and semester. Use **Exam video** for a long booklet, or **Quiz images** for supported quiz sheets. The course is detected from the quiz image; provide a quiz number when needed to disambiguate.
4. One-page quizzes can be uploaded as a batch. For two-page layouts, upload exactly one front/back pair in order. A batch stops if recognition or template matching fails or a later sheet differs from the first course or template.
5. Review flagged answers and assign unmatched students on the review page. Matching a student requires a detected course, roll-number confidence of at least 0.85, and a student ID matching the detected roll number.
6. Open a sheet in the viewer, add annotations and marks, save the evaluation, and publish it when ready. Review quiz answers or download JSONL from the sheets page.

## Student workflow

Students see their published sheets, can open them in the viewer, and can submit a complaint with a title, description, and annotated PDF. Faculty can review, resolve, or reject complaints and provide a response; students can inspect submitted complaints and responses.

## Local reset and restarts

For a complete reset on the EC2 systemd deployment, run `bash code/reset_data_ec2.sh`. After confirmation it stops running SCBE services, deletes all application data including accounts and examination formats, then restarts services that were running. It preserves only deployment bookkeeping and creates no sample accounts. Stop any manually started SCBE processes first. Back up anything needed: this cannot be undone.

Stop the Node backend before running `node code/quick_sample.js` from the repository root. **This deletes local database records and generated/uploaded files.** It creates student `test_student_one` and faculty `test_faculty_one`, with each password equal to its ID. The script does not clear `code/data/examinations/`.

Restart Node after changing its server code and restart CV after changing Python code or dependencies. The Vite dev server normally reloads frontend changes automatically. Restarting the CV server is also necessary if it was running in an environment that was recreated or did not have PaddleOCR installed.
