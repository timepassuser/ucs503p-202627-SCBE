# SCBE OCR extraction templates

This package contains the three unpadded, PaddleOCR-based extraction pipelines
developed for the SCBE answer-sheet formats.

The scripts are deliberately kept separate. The three paper layouts differ
enough that trying to force them through one generic segmentation routine
would add layout-specific conditionals and make failures harder to diagnose.
The metadata extraction and answer-recognition approach are broadly shared,
but the page/table segmentation remains specific to each format.

## Included formats

The manifest is the CV service's template registry. Each template has a unique,
stable lowercase ID (`[a-z][a-z0-9_]*`), a descriptive display label, a
versioned script path and a page count. IDs
identify processing layouts, not courses or examinations; examination set
codes map to these IDs in the version-controlled `manifest.json` separately. Only a server maintainer can change these mappings; application data resets do not remove them. UCS856 sets X83148FD7, X9861268B, XBCF19BE9, and XD94BF975 use the same single-page template for ODD 2025–26, and UCS321 sets A and B apply to ODD 2026–27; none specifies a quiz number. An examination and its question format must still be configured after a reset. The existing IDs `original_sheet`,
`template2_set_a`, and `template2_set_b` are retained for compatibility with
saved mappings; faculty see their descriptive labels instead. Keep existing IDs unchanged because saved
examination mappings reference them. For new layouts use a descriptive ID such
as `quiz_<layout>_<variant>_v1`; increment the version for incompatible changes,
add a distinct script under `templates/`, and register both in `manifest.json`.

| Script | Sheet format | Input images | Expected answers |
|---|---|---:|---:|
| `templates/quiz_mcq_table_single_page_v1.py` | Original format: one answer table containing the responses | 1 | Detected from table |
| `templates/quiz_mcq_boxes_two_page_set_a_v1.py` | Set A: individual answer boxes; front has Q1–Q10; back has a carry-over continuation row for Q10 followed by Q11–Q20 | 2 | 20 |
| `templates/quiz_mcq_boxes_two_page_set_b_v1.py` | Set B: individual answer boxes; front has Q1–Q9; back has Q10–Q20 | 2 | 20 |

Set A and Set B are separate templates because their page breaks differ. In
Set A, the back-page continuation row is not a new question and is skipped
when numbering the answer boxes. In Set B, Q10 begins as a normal answer box
on the back page.

## Why the pipelines work this way

- **Metadata is read from the front/header area.** The scripts extract roll
  number, course code and set code from the printed header using PaddleOCR's
  PP-OCRv6 small detection and recognition models.
- **Answer regions are segmented before recognition.** The original format
  uses table-line detection to isolate response cells. Set A and Set B first
  rectify the photographed answer table using its four-corner outline, then
  apply their own page-specific horizontal-line and row logic to find boxes.
- **Handwritten options use a separate recognizer.** The answer crops are
  passed to `TextRecognition` with `en_PP-OCRv5_mobile_rec`. The allowed
  outputs are normalized to A/B/C/D after recognition; this is not a hard
  character allowlist inside the recognition model.
- **Set A and Set B use two views of each answer crop.** One recognition pass
  uses the original crop; the other uses a preprocessed crop (border removal,
  contrast/binarization and cleanup). A valid result with the higher
  confidence is selected. Disagreement or low confidence is flagged for
  manual review.
- **No OCR padding is used.** Padding and EasyOCR experiments were not
  retained because they did not produce consistently reliable results.
- **OCR is not treated as authoritative.** Every pipeline returns confidence
  and review information. Low-confidence, invalid or conflicting answers
  should be checked by a human before marks are finalized.

## Requirements

The scripts were developed against the PaddleOCR 3.x API and use CPU inference.
They require Python 3.13, OpenCV, NumPy, PaddleOCR and PaddlePaddle. The CV
environment installs these through `code/cv/requirements.txt`. CPU oneDNN is
disabled in the scripts to avoid an inference incompatibility; the models and
image preprocessing are unchanged.

Typical installation in a virtual environment:

```bash
cd code/cv
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r requirements.txt
```

PaddlePaddle needs a supported operating system and architecture. Model files
may be downloaded on first use.

## Running the scripts

The following examples assume the current directory is `code/SCBE_OCR_Templates`
and the CV virtual environment has been activated. Replace the sample filenames
with actual image paths.

### Original sheet

```bash
python templates/quiz_mcq_table_single_page_v1.py path/to/sheet.jpg
```

Optional output directory:

```bash
python templates/quiz_mcq_table_single_page_v1.py path/to/sheet.jpg --output-dir output_original
```

### Set A

```bash
python templates/quiz_mcq_boxes_two_page_set_a_v1.py path/to/front.jpg path/to/back.jpg
```

Optional output directory:

```bash
python templates/quiz_mcq_boxes_two_page_set_a_v1.py path/to/front.jpg path/to/back.jpg --output-dir output_set_a
```

### Set B

```bash
python templates/quiz_mcq_boxes_two_page_set_b_v1.py path/to/front.jpg path/to/back.jpg
```

Optional output directory:

```bash
python templates/quiz_mcq_boxes_two_page_set_b_v1.py path/to/front.jpg path/to/back.jpg --output-dir output_set_b
```

Each script writes `extraction_result.json` to its output directory, along with
image crops and diagnostic images used to inspect segmentation and OCR.

## Output JSON formats

The `json_output_formats/` directory contains representative examples of the
three JSON structures. They are examples, not actual student records; image
paths and OCR values are placeholders. The Set A and Set B examples show one
question object to keep the files compact. Actual runs contain all extracted
questions.

### Common metadata fields

`metadata` contains:

- `roll_number`, `course_code`, `set_code`: extracted values, or `null` if not
  identified.
- `ocr_text`: text recognized in the header, with confidence for each OCR
  segment.
- `*_confidence`: confidence associated with the segment from which each
  metadata value was extracted. These keys are present when that field was
  recognized.

### Review handling

Each output includes `review_required`:

- `metadata_fields`: metadata keys that were not extracted.
- `question_numbers`: answer question numbers that the script flagged.

For Set A and Set B, a question is flagged when neither OCR view returns a
valid option, confidence is below 0.60, or the two views
disagree. The original-sheet pipeline flags invalid/unrecognized options and
uses its separator-detection result as an additional review signal.

## Integration notes

- Use the `template` value in the Set A/Set B output to distinguish those
  formats. The original-sheet output currently has no `template` field.
- The stable answer payload is under `answer_table.questions`. Each question
  includes `question_number`, `option`, `confidence`, `raw_ocr_text`,
  `review_required` and `review_reasons`. Set A/Set B additionally include
  per-view OCR details and paths to saved crops.
- `option` is either `A`, `B`, `C`, `D`, or `null`. Do not assume a missing or
  null answer means the student left it blank; it can also mean OCR failed.
- Paths in the JSON are local output paths from the machine that ran the
  script. For a deployed backend, convert them to managed object-storage keys
  or application-level file references.
- The original script's set-code regex is widened to accept alphanumeric set
  identifiers up to 20 characters, matching the Set A and Set B scripts.

## Important limitations

These are working prototypes validated against the sample layouts available
during development, not a universal form-recognition system. Camera framing,
lighting, page curvature, print variations and handwriting can affect
segmentation and recognition. Keep the original images and generated crops
available for audit, and route uncertain results to manual review.
