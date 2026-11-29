# Evaluation using university quiz sheets

The updated primary evaluation criterion is performance on **actual quiz answer sheets received from the university**. These sheets are used to test and evaluate the supported quiz OCR workflow against manually verified ground truth. The original proposal's physical-versus-digital access-time comparison remains a useful secondary usability measure, rather than the sole primary criterion.

## What to measure

For each permitted sheet, record its supported layout, manually verified roll number and answer for each question. Process it through SCBE and compare the extracted results with that reference. Report the number of sheets, pages, questions, layouts, excluded cases, and unresolved or ambiguous ground-truth entries; do not infer that a missing prediction is a blank answer.

- **Answer accuracy:** correct A/B/C/D predictions divided by all eligible ground-truth answers, including missed or invalid predictions in the denominator.
- **Extraction coverage:** number of expected questions with a recognized answer divided by the number of eligible ground-truth questions. Report missing or incorrectly segmented answer regions separately.
- **Review behavior:** fraction of eligible answers flagged for faculty review, and the number of incorrect predictions that were not flagged. SCBE flags confidence below 0.60, non-A/B/C/D raw output, and template-specific warnings such as conflicting OCR views.
- **Student identification:** correct automatic roll-number matches divided by eligible sheets; report unmatched and incorrectly assigned sheets separately, including manual corrections.
- **Workflow and performance:** verify PDF creation, faculty review and correction, assignment, marking, publication, student viewing, and complaints. Record processing and manual-review time and failure cases.

Evaluate each supported layout separately and include realistic differences in capture quality. If templates or settings are tuned using some sheets, report results separately on other sheets not used for tuning where sufficient data is available. Document the sample size and limitations; no aggregate accuracy or access-time target is claimed as achieved without recorded measurements.

## Privacy and interpretation

University sheets can contain student identifiers and answers. Use them only with appropriate authorization, minimize access, and avoid publishing identifiable images or ground truth. The prototype has session-based access checks, but institutional identity verification and HTTPS remain necessary for sensitive records. OCR confidence is not a guarantee of correctness, so manual inspection remains important even above the review threshold.
