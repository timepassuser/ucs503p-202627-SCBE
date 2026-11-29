![Tiet Logo](assets/tiet-logo.svg){ .tiet-logo }

**UCS503: Software Engineering (Project)**  
**TIET Patiala - Team Infinix (3Q11)**

# SCBE (Semi Computer Based Evaluation)

## Project Details

### The Problem

After examinations, students may have to return to college during their vacations to view their evaluated answer sheets and verify that their marks have been awarded correctly. For students who live far from campus, travelling long distances solely to inspect an answer sheet is inconvenient and often unnecessary.

The existing process also relies heavily on the physical handling and management of a large number of answer sheets, making the review process less convenient for both students and faculty, and in some cases allowing students to overwrite their answer sheets.

### The Solution - SCBE

SCBE (Semi Computer Based Evaluation) is a platform which aims to digitize and streamline the post-examination answer-sheet review process.

After teachers complete the evaluation of answer sheets, the evaluated scripts can be scanned by a dedicated assistant and uploaded to SCBE. The platform will organize and manage the scanned documents and make each student's answer sheet available to them remotely.

Students will be able to view their evaluated answer sheets, verify their question-wise marks, and identify potential issues such as unchecked questions or incorrect totals. If a student finds a potential discrepancy, they can submit a review request through the platform for the teacher to examine.

The platform is not intended to replace teachers or automatically evaluate handwritten answers. Instead, its goal is to make the evaluation-review process more accessible and transparent for students.

## Current Prototype

[Open the SCBE deployment](http://3.104.243.16) (HTTP; use test data only).

- Faculty create courses, examinations, sets, question formats, and quiz template mappings.
- Video uploads produce PDFs from stable, sharp frames. Quiz image uploads use registered OCR templates to extract roll numbers and proposed A/B/C/D answers.
- Faculty review uncertain answers, assign unmatched sheets, annotate and mark PDFs, and publish evaluated sheets.
- Students view published sheets and submit complaints with annotated copies; faculty can review and respond.

OCR is not authoritative: faculty must review uncertain and potentially incorrect results. PDF viewing, annotations, and OCR need continued testing on representative documents. The prototype uses server-side sessions and access checks, but institutional identity verification and HTTPS are still required before public use with real student data.

## Documentation

- [Getting started and workflow](getting-started.md)
- [Architecture and storage](architecture.md)
- [Evaluation using university quiz sheets](evaluation.md)
- [Project selection criteria](criteria-for-project-selection.md) (course guidance retained for context)

## Team Members

| Name | Roll Number | Role |
|---|---|---|
| Gurneet Singh | 1024170014 | Team Leader |
| Arpit Goyal | 1024170021 | Team Member |
| Alla Harshith | 1024170007 | Team Member |

---

### Project Supervision

This project is being carried out under the supervision of:

`(RGB)` Raghav B. Venkataramaiyer `<bv.raghav -at- thapar -dot- edu>`
