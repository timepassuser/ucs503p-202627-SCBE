from pathlib import Path
import argparse
import json
import re

import cv2
import numpy as np
from paddleocr import PaddleOCR, TextRecognition

VALID_OPTIONS = {"A", "B", "C", "D"}
HEADER_RATIO = 0.35
HEADER_MAX_SIDE = 1600


def resize_max_side(image, max_side):
    h, w = image.shape[:2]
    scale = min(1.0, max_side / max(h, w))
    if scale < 1:
        image = cv2.resize(image, (max(1, int(w * scale)), max(1, int(h * scale))),
                           interpolation=cv2.INTER_AREA)
    return image


def extract_metadata(result):
    data = result.json["res"]
    metadata = {"roll_number": None, "course_code": None, "set_code": None,
                "ocr_text": []}

    for text, score in zip(data.get("rec_texts", []), data.get("rec_scores", [])):
        text, score = str(text).strip(), float(score)
        metadata["ocr_text"].append({"text": text, "confidence": score})
        upper = text.upper()

        match = re.search(r"ROLL\s*(?:NO|NUMBER)?\.?\s*[:#\-]?\s*([0-9]{5,})", upper)
        if match and metadata["roll_number"] is None:
            metadata["roll_number"] = match.group(1)
            metadata["roll_number_confidence"] = score

        match = re.search(r"\b[A-Z]{2,}\s*\d{3,}\b", upper)
        if match and metadata["course_code"] is None:
            metadata["course_code"] = re.sub(r"\s+", "", match.group(0))
            metadata["course_code_confidence"] = score

        match = re.search(r"\bSET\s*[:#\-]?\s*([A-Z0-9]{1,20})\b", upper)
        if match and metadata["set_code"] is None:
            metadata["set_code"] = match.group(1)
            metadata["set_code_confidence"] = score

    return metadata


def detect_table(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    binary = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                   cv2.THRESH_BINARY_INV, 31, 10)
    hk = cv2.getStructuringElement(cv2.MORPH_RECT, (max(15, w // 25), 1))
    vk = cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(10, h // 35)))
    horizontal = cv2.morphologyEx(binary, cv2.MORPH_OPEN, hk)
    vertical = cv2.morphologyEx(binary, cv2.MORPH_OPEN, vk)
    combined = cv2.dilate(cv2.bitwise_or(horizontal, vertical),
                          cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)),
                          iterations=2)
    contours, _ = cv2.findContours(combined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    candidates = []
    for contour in contours:
        x, y, cw, ch = cv2.boundingRect(contour)
        if cw < w * 0.4 or ch < h * 0.03 or cw / max(ch, 1) < 5:
            continue
        candidates.append((x, y, cw, ch))

    best_pair, best_score = None, float("inf")
    for i in range(len(candidates)):
        for j in range(i + 1, len(candidates)):
            a, b = candidates[i], candidates[j]
            if a[1] > b[1]:
                a, b = b, a
            x1, y1, w1, h1 = a
            x2, y2, w2, h2 = b
            dx, dw = abs(x1 - x2), abs(w1 - w2)
            gap = y2 - (y1 + h1)
            if dx > w * 0.05 or dw > max(w1, w2) * 0.1 or gap < -5 or gap > h * 0.08:
                continue
            score = dx + dw + abs(gap) * 2
            if score < best_score:
                best_score, best_pair = score, (a, b)

    if best_pair is None:
        raise RuntimeError("Could not identify the two answer-table rows.")

    a, b = best_pair
    left, top = max(0, min(a[0], b[0]) - 5), max(0, min(a[1], b[1]) - 5)
    right = min(w, max(a[0] + a[2], b[0] + b[2]) + 5)
    bottom = min(h, max(a[1] + a[3], b[1] + b[3]) + 5)
    return image[top:bottom, left:right], (left, top, right, bottom)


def segment_cells(table):
    gray = cv2.cvtColor(table, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    binary = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                   cv2.THRESH_BINARY_INV, 31, 10)
    vk = cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(15, h // 10)))
    vertical = cv2.morphologyEx(binary, cv2.MORPH_OPEN, vk)
    projection = np.sum(vertical > 0, axis=1)
    active = np.where(projection >= max(3, int(w * 0.008)))[0]

    row_groups = []
    for y in active:
        if not row_groups or y > row_groups[-1][-1] + 8:
            row_groups.append([y])
        else:
            row_groups[-1].append(y)
    row_regions = [(g[0], g[-1] + 1) for g in row_groups]
    if not row_regions:
        raise RuntimeError("No answer-table rows detected.")

    cells = []
    for y1, y2 in row_regions:
        rh = y2 - y1
        col_projection = np.sum(vertical[y1:y2, :] > 0, axis=0)
        active_cols = np.where(col_projection >= rh * 0.25)[0]
        groups = []
        for x in active_cols:
            if not groups or x > groups[-1][-1] + 3:
                groups.append([x])
            else:
                groups[-1].append(x)
        boundaries = sorted(set([0] + [int(np.median(g)) for g in groups] + [w - 1]))
        for i in range(len(boundaries) - 1):
            x1, x2 = boundaries[i] + 3, boundaries[i + 1] - 3
            if x2 <= x1:
                continue
            xa, xb = max(0, x1 - 4), min(w, x2 + 4)
            ya, yb = max(0, y1 - 8), min(h, y2 + 8)
            cell = table[ya:yb, xa:xb]
            if cell.size:
                cells.append(cell)
    if not cells:
        raise RuntimeError("No answer cells extracted.")
    return cells


def extract_response(cell):
    h, w = cell.shape[:2]
    gray = cv2.cvtColor(cell, cv2.COLOR_BGR2GRAY)
    binary = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                   cv2.THRESH_BINARY_INV, 31, 10)
    kw = max(12, int(w * 0.45))
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (kw, 1))
    horizontal = cv2.morphologyEx(binary, cv2.MORPH_OPEN, kernel)
    projection = np.sum(horizontal > 0, axis=1)
    lo, hi = int(h * 0.15), int(h * 0.65)
    candidates = np.where(projection[lo:hi] >= w * 0.35)[0] + lo
    found = len(candidates) > 0

    if not found:
        separator = int(h * 0.38)
    else:
        groups = []
        for y in candidates:
            if not groups or y > groups[-1][-1] + 2:
                groups.append([y])
            else:
                groups[-1].append(y)
        strongest = max(groups, key=lambda g: np.sum(projection[g]))
        separator = int(np.median(strongest))

    return cell[min(h, separator + 3):max(separator + 4, h - 3), :], found


def normalize_option(raw):
    value = str(raw).strip().upper()
    letters = re.findall(r"[A-Z]", value)
    if len(letters) == 1 and letters[0] in VALID_OPTIONS:
        return letters[0]
    return value if value in VALID_OPTIONS else None


def main():
    parser = argparse.ArgumentParser(description="SCBE answer-sheet extraction pipeline")
    parser.add_argument("image", help="Path to the answer-sheet close-up image")
    parser.add_argument("--output-dir", default="output")
    args = parser.parse_args()

    image_path = Path(args.image)
    out = Path(args.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    image = cv2.imread(str(image_path))
    if image is None:
        raise FileNotFoundError(f"Cannot read image: {image_path}")

    print("Loading OCR models...")
    metadata_ocr = PaddleOCR(
        text_detection_model_name="PP-OCRv6_small_det",
        text_recognition_model_name="PP-OCRv6_small_rec",
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        text_recognition_batch_size=4,
        device="cpu",
        cpu_threads=4,
        enable_mkldnn=False,
    )
    option_ocr = TextRecognition(model_name="en_PP-OCRv5_mobile_rec",
                                 device="cpu", cpu_threads=4, enable_mkldnn=False)

    print("Reading header...")
    header = image[:max(1, int(image.shape[0] * HEADER_RATIO)), :]
    header = resize_max_side(header, HEADER_MAX_SIDE)
    metadata = extract_metadata(metadata_ocr.predict(input=header)[0])

    print("Finding and segmenting answer table...")
    table, bounds = detect_table(image)
    cv2.imwrite(str(out / "table_crop.jpg"), table)
    cells = segment_cells(table)

    cell_dir, response_dir = out / "cells", out / "responses"
    cell_dir.mkdir(exist_ok=True)
    response_dir.mkdir(exist_ok=True)

    responses, questions = [], []
    for qno, cell in enumerate(cells, 1):
        cv2.imwrite(str(cell_dir / f"Q{qno:02d}.png"), cell)
        response, separator_found = extract_response(cell)
        cv2.imwrite(str(response_dir / f"Q{qno:02d}.png"), response)
        responses.append(response)
        questions.append({
            "question_number": qno,
            "option": None,
            "confidence": None,
            "raw_ocr_text": None,
            "separator_detected": separator_found,
            "review_required": not separator_found,
            "review_reasons": [] if separator_found else [
                "Separator not detected; fallback response crop used."
            ],
        })

    print(f"Recognizing {len(responses)} responses...")
    predictions = option_ocr.predict(input=responses, batch_size=8)
    for question, prediction in zip(questions, predictions):
        data = prediction.json["res"]
        raw = str(data.get("rec_text", "")).strip()
        confidence = float(data.get("rec_score", 0.0))
        option = normalize_option(raw)
        question.update({"option": option, "confidence": confidence,
                         "raw_ocr_text": raw})
        if option is None:
            question["review_required"] = True
            question["review_reasons"].append("No valid A/B/C/D option recognized.")

    result = {
        "source_image": str(image_path),
        "metadata": metadata,
        "answer_table": {
            "bounds": {"left": bounds[0], "top": bounds[1],
                       "right": bounds[2], "bottom": bounds[3]},
            "question_count": len(questions),
            "questions": questions,
        },
        "review_required": {
            "metadata_fields": [k for k in ("roll_number", "course_code", "set_code")
                                if not metadata.get(k)],
            "question_numbers": [q["question_number"] for q in questions
                                 if q["review_required"]],
        },
    }

    json_path = out / "extraction_result.json"
    with json_path.open("w", encoding="utf-8") as f:
        json.dump(result, f, indent=2, ensure_ascii=False)

    print("\nExtraction complete")
    print("Roll number:", metadata.get("roll_number"))
    print("Course code:", metadata.get("course_code"))
    print("Set code:", metadata.get("set_code"))
    print("Questions:", len(questions))
    print("Questions needing review:", result["review_required"]["question_numbers"])
    print("JSON saved:", json_path)


if __name__ == "__main__":
    main()
