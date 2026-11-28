# SCBE frontend

The React/Vite portal provides student and faculty workflows and uses `@embedpdf/react-pdf-viewer` for PDF viewing and annotations.

```bash
cd code/frontend
npm install
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api` and `/files` to Node at `http://localhost:4000`; start the Node backend and, for media processing, the CV service. Run `npm run build` to check the production build.

## Faculty

- **Courses**: create courses and manage relevant-course tags.
- **Examinations**: add examinations, sets, question formats, and quiz OCR set-to-template mappings.
- **Upload / Process**: videos are for longer booklets; images are for quizzes. Quiz course and set codes are read from the image. One-page quizzes can be batched; two-page quizzes require one ordered front/back pair. If matching fails, use the separate mapping page to create a course/session/semester/quiz/set-to-template mapping and retry OCR.
- **Quiz review**: review uncertain OCR answers and assign unmatched students. OCR results should be checked even when confidence is high.
- **Sheets**: open assigned or unassigned PDFs, add annotations and marks, save evaluations, publish sheets, and download reviewed quiz answers as JSONL.
- **Complaints**: review student messages and their annotated PDF copies, then update status and optionally respond.

Batch upload progress and retry state are kept for the current browser navigation session; generated sheet records persist on the server. If processing stops for a missing or mismatched template, later booklets in the batch are not processed.

## Students

Students can see published sheets, open the PDF viewer, annotate a copy when submitting a complaint, and review submitted complaints and faculty responses.

## Development limitations

Login state is stored client-side and the prototype does not provide secure session authentication or comprehensive authorization. Do not treat the UI's role checks as a security boundary. PDF display and exported annotations require end-to-end browser testing; OCR is not a substitute for faculty review.
