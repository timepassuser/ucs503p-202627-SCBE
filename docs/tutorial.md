# Tutorial: Process and review a quiz sheet

This tutorial walks through a local faculty and student workflow using a supported quiz layout. Use test data only: institutional identities are not verified, and the current HTTP deployment does not protect data in transit.

## 1. Start the services

Follow the [getting started guide](getting-started.md) to install dependencies and start the CV service, Node backend, and React frontend. Open `http://localhost:5173`. PaddleOCR may download models on its first run.

Register a faculty account and a student account. For automatic assignment, the student account ID must match the roll number printed on the sheet. Alternatively, use the local test accounts described in the getting started guide and assign sheets manually when their IDs do not match.

## 2. Configure an examination

As faculty, create a course and tag it as relevant. Under **Examinations**, add a quiz with its course, session, semester, and quiz number. Open the examination, add a set, enter its printed OCR set code, and add its questions. The bulk question controls let you choose the number, type, and marks per question. Save the examination format before processing quiz answers. Templates are selected from the server registry, not edited in the frontend.

For each quiz set, define and save its questions before adding an answer key. The JSON editor is keyed by question number; questions with subparts use nested objects keyed by subpart label. Use A–D strings for single-correct MCQs, booleans for true/false, and non-empty strings for text and fill-in-the-blank answers. Every question and subpart must be present, with no extras. For sets containing only MCQs without subparts, **Select MCQ answers** opens a separate page to choose each answer. Keys are stored with the examination format; automatic grading currently supports only MCQs without subparts. Remove the saved key first if a format change would make it invalid.

The supplied **UCS856 — Set XBCF19BE9 — Quiz number unspecified — ODD 2025–26 — Single-page template (v1)** takes one image. The **UCS321 — Set A** and **UCS321 — Set B — Quiz number unspecified — ODD 2026–27 — Two-page templates (v1)** each take a front and a back image in that order. Their existing internal IDs remain `original_sheet`, `template2_set_a`, and `template2_set_b` for compatibility. The registered mappings do not specify quiz numbers; a matching examination, set and saved question format are still required before answer extraction.

## 3. Upload and process

Open **Upload / Process** and select **Quiz images**. Choose the session and semester; specify the quiz number if needed to distinguish mappings. The CV service reads the course and set from the first page.

Choose **Pages per booklet** explicitly. For one-page layouts, select one or more images to process as separate booklets. For a two-page layout, select **2 pages for one student** and choose exactly two images, front followed by back; choosing one page treats each image as a different student's booklet. The system creates a PDF per booklet and applies the registered OCR template. If the examination or set is missing, use **Configure examination**, check the detected course and set codes and the session, semester and quiz number, and select the corresponding registered template. The form creates the course, quiz and set if needed; it cannot alter the registry. Add and save the set's question format before retrying. If no registry mapping matches, check the details or ask a server maintainer to add one. A batch also stops if a later sheet differs from the first detected course or template; unprocessed images must be submitted again.

If a matching set has no saved questions, processing stops before answer OCR. Open **Configure set format**, add and save the questions, then return to the upload page and select **Retry OCR**. Selecting a template manually does not bypass the format requirement. OCR responses are not yet stored in the set's structure.

## 4. Review and assign

If an answer is invalid, below 0.60 confidence, or flagged by a template, the review page shows the answer crop and asks faculty to select A, B, C, or D. Review all flagged answers; a confident prediction can still be wrong, so inspect the other answers too. If no student was matched confidently, select the correct student on the same page. The sheet viewer is available for inspection.

## 5. Evaluate and publish

Open **Answer Sheet Management** and use **Open viewer** on the sheet. The quiz answers appear above the PDF. Once the sheet is assigned to its quiz examination, the detected set has a matching template and answer key, and all uncertain responses are reviewed, select **Evaluate automatically**. OCR question numbers must match the saved set exactly; only single-correct MCQs without subparts are currently supported. Correct and incorrect answers appear in green and red with their marks. The score is saved, but must be recalculated after relevant answers, mappings, marks, or the key change. Automatic quiz totals take precedence over manual annotation totals in sheet summaries; PDF annotations remain separate. Resetting to the original clears both kinds of evaluation. Inspect the result and publish the sheet when it is ready. Once all flagged OCR answers are reviewed, the sheets page offers a JSONL download of the recognized options.

## 6. Inspect and submit a complaint

Sign in as the assigned student and open the published sheet. To raise a concern, add annotations in the viewer and submit a complaint with a title and description. Sign in as faculty to inspect the complaint and annotated copy, then update its status and optionally provide a response. The student can view the complaint and response under **Submitted Complaints**.

## Troubleshooting

- **CV service unavailable or PaddleOCR missing:** restart CV using `code/cv/.venv/bin/python` from the correct environment; see [getting started](getting-started.md).
- **No matching template:** verify the selected session, semester, optional quiz number, printed set code, and examination mapping. Course detection depends on the image header.
- **Student not assigned:** verify the printed roll number and student ID, or assign the sheet manually.
- **OCR or PDF display looks wrong:** inspect the original image and sheet in the viewer and review the results manually. The prototype needs further end-to-end validation.
