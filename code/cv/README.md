# SCBE CV Backend

This service handles the computer-vision and PDF assembly work for SCBE.
It lives under `code/cv` and writes all generated PDFs into `code/data/generated/pdfs`.

## What it does

- Extracts stable pages from a video using frame-difference and Laplacian-sharpness heuristics.
- Stitches uploaded images into a single PDF.
- Modifies an existing PDF by deleting, adding, or replacing a page.
- Runs the supplied quiz OCR templates without changing their segmentation or recognition pipelines.

## Quiz OCR

`POST /api/quiz/extract` accepts multipart `images` (ordered front to back) or one `video`, `mappings` (a JSON array whose entries contain `course_code`, `set_code`, `template`, `exam_id`, `set_id`, and saved `questions`), optional `expected_course` and `expected_template` for subsequent batch sheets, and optional `template` which must agree with the registered mapping. The Node backend filters the code-owned registry by session, semester, and optional quiz number before forwarding the saved set formats. The CV service reads the course and set from the header and returns `template_required` if the template is missing or ambiguous. Before running answer extraction it also requires an exact course/set mapping to an examination and a nonempty saved question format; otherwise it returns `format_required` with detected metadata and, when available, `exam_id` and `set_id`. A manually selected template or bundled mapping cannot bypass this requirement. Header OCR still runs to identify the set. A successful response contains `extracted`, metadata, and questions, including data-URL crops for review. Extracted options are not yet stored in the set format. Answers below 0.60 confidence, invalid raw characters, and existing template review flags require review. The original template requires one page; Set A and B require exactly two in order.

Configure printed set codes and question formats on the faculty examination page before upload. The upload page requests the session, semester, and optional quiz number; OCR determines the course. Template mappings are maintained in `code/SCBE_OCR_Templates/manifest.json` and survive application data resets; the frontend cannot change them. Matching student IDs are assigned automatically only when roll-number confidence is at least 0.85 and the course is detected. The bundled UCS856/2025-26/ODD single-page mapping covers sets X83148FD7, X9861268B, XBCF19BE9, and XD94BF975; no quiz number is specified, and a matching examination and saved set format are required before extraction. Review uncertain answers and download JSONL on the faculty sheets page. OCR model downloads and PaddlePaddle installation require network access on first use and a supported Python/platform; see `code/SCBE_OCR_Templates/README.md`.

For one-page quiz templates, select multiple images to process one booklet per image. For two-page templates, upload exactly two images for one student, in front-then-back order; two-page booklets cannot be batched. Each booklet becomes a separate PDF and OCR job; faculty are redirected to review uncertain answers and unmatched students are presented in an assignment queue. The batch progress and retry controls remain available on the upload page for the current session. Individual generated sheets remain available on the sheets page after navigation.

## Install

```bash
cd code/cv
python3.13 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

Use Python 3.13 for the CV environment. For a Python executable installed through a symlink, use its resolved executable path if `venv` cannot locate the Python standard library.

## Run

```bash
./.venv/bin/python app.py
```

The service listens on `http://localhost:5000`.

## Storage layout

- Generated PDFs: `code/data/generated/pdfs`
- Uploaded videos: `code/data/uploaded/videos`
- Uploaded images: `code/data/uploaded/images`

## Routes

### `GET /api/health`

Checks that the service is alive.

Response:

```json
{ "ok": true, "service": "scbe-cv-backend" }
```

### `POST /api/video-to-pdf`

Accepts a video file, extracts pages, and writes a PDF.

Request type: `multipart/form-data`

Fields:

- `video` - required video file
- `output_name` - optional PDF name, for example `answer_sheet_1.pdf`
- `sample_fps` - optional integer, default `20`
- `difference_threshold` - optional float, default `8`
- `flip_frames_required` - optional integer, default `10`
- `stable_frames_required` - optional integer, default `10`

Response:

```json
{
  "pdf_name": "answer_sheet_1.pdf",
  "pdf_path": "/abs/path/to/code/data/generated/pdfs/answer_sheet_1.pdf",
  "source_video": "uploaded_video.mp4",
  "pages_extracted": 4,
  "page_details": [
    {
      "page_number": 1,
      "frame_number": 0,
      "timestamp": 0.0,
      "sharpness": 1234.567
    }
  ],
  "settings": {
    "sample_fps": 20,
    "difference_threshold": 8,
    "flip_frames_required": 10,
    "stable_frames_required": 10
  }
}
```

### `POST /api/images-to-pdf`

Accepts multiple images and stitches them into a PDF in the order they were sent.

Request type: `multipart/form-data`

Fields:

- `images` - repeated file field, or `images[]`
- `output_name` - optional PDF name

Response:

```json
{
  "pdf_name": "answer_sheet_2.pdf",
  "pdf_path": "/abs/path/to/code/data/generated/pdfs/answer_sheet_2.pdf",
  "image_count": 3,
  "source_images": ["page_1.png", "page_2.png", "page_3.png"]
}
```

### `POST /api/pdf/modify`

Modifies an existing PDF by deleting, adding, or replacing a page.

Request type: `multipart/form-data` or JSON for the non-file fields

Fields:

- `operation` - required, one of `delete_page`, `add_page`, `replace_page`
- `source_pdf_name` - existing PDF filename inside `code/data/generated/pdfs`
- `pdf` - optional uploaded source PDF instead of `source_pdf_name`
- `page_number` - required for `delete_page` and `replace_page`, optional for `add_page`; for `add_page`, the image is inserted before this page number
- `image` - required for `add_page` and `replace_page`
- `output_name` - optional PDF name for the modified output

Behavior:

- `delete_page`: removes the selected page
- `add_page`: inserts the supplied image as a new PDF page
- `replace_page`: swaps the selected page with the supplied image

Response:

```json
{
  "output_pdf": "answer_sheet_3.pdf",
  "output_path": "/abs/path/to/code/data/generated/pdfs/answer_sheet_3.pdf",
  "original_page_count": 6,
  "updated_page_count": 6,
  "operation": "replace_page",
  "page_number": 2
}
```

## Calling conventions

From Node.js, call these routes with `fetch` or `axios` using `multipart/form-data` when sending files.

- Use `video` for video uploads.
- Use `images` or `images[]` for page images.
- Use `pdf` and `image` for PDF modification workflows.

The CV service does not own application records: Node persists sheet and OCR results. The supplied OCR scripts run with CPU oneDNN disabled to avoid an inference incompatibility. This can be slower but does not change the models or image preprocessing.
