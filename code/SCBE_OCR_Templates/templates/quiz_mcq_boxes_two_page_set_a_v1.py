from pathlib import Path
import argparse
import json
import re
import time

import cv2
import numpy as np
from paddleocr import PaddleOCR, TextRecognition


VALID_OPTIONS = {"A", "B", "C", "D"}
HEADER_RATIO = 0.35
HEADER_MAX_SIDE = 1600
LOW_CONFIDENCE_THRESHOLD = 0.60


def resize_max_side(image, max_side):
    h, w = image.shape[:2]
    scale = min(1.0, max_side / max(h, w))
    if scale < 1:
        image = cv2.resize(
            image,
            (max(1, int(w * scale)), max(1, int(h * scale))),
            interpolation=cv2.INTER_AREA,
        )
    return image


def extract_metadata(ocr_result):
    data = ocr_result.json["res"]
    metadata = {
        "roll_number": None,
        "course_code": None,
        "set_code": None,
        "ocr_text": [],
    }

    for text, score in zip(
        data.get("rec_texts", []), data.get("rec_scores", [])
    ):
        text = str(text).strip()
        score = float(score)
        metadata["ocr_text"].append({"text": text, "confidence": score})
        upper = text.upper()

        # Roll number, usually printed after "Roll No:".
        match = re.search(
            r"ROLL\s*(?:NO|NUMBER)?\.?\s*[:#\-]?\s*([0-9]{5,})",
            upper,
        )
        if not match:
            # OCR may split the label and number or omit punctuation.
            match = re.search(r"\b([0-9]{8,12})\b", upper)
        if match and metadata["roll_number"] is None:
            metadata["roll_number"] = match.group(1)
            metadata["roll_number_confidence"] = score

        # Course code such as UCS321.
        match = re.search(r"\b([A-Z]{2,}\s*\d{3,})\b", upper)
        if match and metadata["course_code"] is None:
            metadata["course_code"] = re.sub(r"\s+", "", match.group(1))
            metadata["course_code_confidence"] = score

        # Supports "SET B", "SET-B", "SET: B", and longer alphanumeric IDs.
        match = re.search(
            r"\bSET\s*[:#\-]?\s*([A-Z0-9]{1,20})\b",
            upper,
        )
        if match and metadata["set_code"] is None:
            metadata["set_code"] = match.group(1)
            metadata["set_code_confidence"] = score

    return metadata


def order_quad(points):
    points = np.asarray(points, dtype=np.float32)
    sums = points.sum(axis=1)
    diffs = np.diff(points, axis=1).ravel()
    return np.array([
        points[np.argmin(sums)],
        points[np.argmin(diffs)],
        points[np.argmax(sums)],
        points[np.argmax(diffs)],
    ], dtype=np.float32)


def detect_table_quad(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    binary = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV, 41, 12,
    )
    contours, _ = cv2.findContours(
        binary, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE
    )
    min_area = image.shape[0] * image.shape[1] * 0.15
    candidates = [c for c in contours if cv2.contourArea(c) > min_area]
    if not candidates:
        raise RuntimeError("Could not find a sufficiently large table contour.")

    contour = max(candidates, key=cv2.contourArea)
    perimeter = cv2.arcLength(contour, True)
    approx = cv2.approxPolyDP(contour, 0.02 * perimeter, True)
    if len(approx) != 4:
        approx = cv2.approxPolyDP(contour, 0.03 * perimeter, True)
    if len(approx) != 4:
        raise RuntimeError(
            f"Table outline did not resolve to four corners (got {len(approx)})."
        )
    return order_quad(approx.reshape(4, 2))


def rectify_table(image, quad):
    tl, tr, br, bl = quad
    width = int(max(np.linalg.norm(tr - tl), np.linalg.norm(br - bl)))
    height = int(max(np.linalg.norm(bl - tl), np.linalg.norm(br - tr)))
    destination = np.array([
        [0, 0], [width - 1, 0],
        [width - 1, height - 1], [0, height - 1],
    ], dtype=np.float32)
    matrix = cv2.getPerspectiveTransform(quad, destination)
    return cv2.warpPerspective(
        image, matrix, (width, height),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE,
    )


def group_nearby(values, tolerance=5):
    values = sorted(int(v) for v in values)
    groups = []
    for value in values:
        if not groups or value - groups[-1][-1] > tolerance:
            groups.append([value])
        else:
            groups[-1].append(value)
    return [int(round(np.mean(group))) for group in groups]


def find_answer_column(binary):
    h, w = binary.shape
    x0 = int(w * 0.72)
    region = binary[int(h * 0.02):int(h * 0.98), x0:]
    profile = (region > 0).sum(axis=0).astype(np.float32)
    profile = np.convolve(profile, np.ones(9) / 9, mode="same")
    peaks = []
    for x in range(2, len(profile) - 2):
        if (
            profile[x] >= profile[x - 1]
            and profile[x] >= profile[x + 1]
            and profile[x] >= profile[x - 2]
            and profile[x] >= profile[x + 2]
            and profile[x] > h * 0.18
        ):
            peaks.append(x + x0)
    peaks = group_nearby(peaks, 10)
    if not peaks:
        raise RuntimeError("Could not detect the answer-column divider.")
    left = max(peaks, key=lambda x: profile[x - x0])
    right = w - 3
    if right - left < w * 0.04:
        raise RuntimeError(f"Invalid answer column bounds: {left}, {right}")
    return left, right


def find_row_boundaries(binary, expected_questions):
    h, w = binary.shape
    kernel_width = max(45, int(w * 0.28))
    horizontal_kernel = cv2.getStructuringElement(
        cv2.MORPH_RECT, (kernel_width, 1)
    )
    horizontal_lines = cv2.morphologyEx(
        binary, cv2.MORPH_OPEN, horizontal_kernel
    )
    counts = (horizontal_lines > 0).sum(axis=1)
    active = np.where(counts >= w * 0.22)[0]
    line_positions = group_nearby(active, tolerance=6)
    candidates = (
        [0]
        + [y for y in line_positions if 8 < y < h - 8]
        + [h - 1]
    )
    candidates = group_nearby(candidates, tolerance=8)

    if len(candidates) != expected_questions + 1:
        internal = [y for y in candidates if 8 < y < h - 8]
        scored = []
        for y in internal:
            lo, hi = max(0, y - 3), min(h, y + 4)
            scored.append((int(counts[lo:hi].max()), y))
        needed = expected_questions - 1
        if len(scored) < needed:
            raise RuntimeError(
                f"Found only {len(scored)} internal row separators; "
                f"need {needed}. Candidates: {candidates}"
            )
        selected = sorted(
            y for _, y in sorted(scored, reverse=True)[:needed]
        )
        candidates = [0] + selected + [h - 1]

    if len(candidates) != expected_questions + 1:
        raise RuntimeError(
            f"Expected {expected_questions} rows, "
            f"got {len(candidates) - 1}: {candidates}"
        )
    return candidates, horizontal_lines


def find_front_page_boundaries(binary):
    h, w = binary.shape
    kernel_width = max(45, int(w * 0.28))
    horizontal_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (kernel_width, 1))
    horizontal_lines = cv2.morphologyEx(binary, cv2.MORPH_OPEN, horizontal_kernel)
    counts = (horizontal_lines > 0).sum(axis=1)
    active = np.where(counts >= w * 0.22)[0]
    detected = group_nearby(active, tolerance=6)

    # Front page includes a printed column-heading row ("Q.No.", "Question",
    # "Answer"). Its bottom border is the first detected long rule. Do not
    # use the rectified image's top edge as a question boundary.
    # The detected rules delimit the question rows; append the table bottom.
    question_top = [y for y in detected if y > 20]
    if len(question_top) not in (9, 10):
        raise RuntimeError(
            f"Front page: expected 9 or 10 question top/separator rules, "
            f"found {len(question_top)}: {question_top}"
        )
    boundaries = question_top + [h - 1]
    return boundaries, horizontal_lines


def extract_set_a_page(image_path, output_dir, page_number, first_question, expected_questions):
    image = cv2.imread(str(image_path))
    if image is None:
        raise RuntimeError(f"Could not read image: {image_path}")
    quad = detect_table_quad(image)
    rectified = rectify_table(image, quad)
    gray = cv2.cvtColor(rectified, cv2.COLOR_BGR2GRAY)
    binary = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV, 35, 10
    )

    left_x, right_x = find_answer_column(binary)
    if page_number == 1:
        row_lines, horizontal_lines = find_front_page_boundaries(binary)
    else:
        row_lines, horizontal_lines = find_row_boundaries(binary, expected_questions)

    output_dir.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(output_dir / f"page_{page_number}_rectified.jpg"), rectified)

    crop_dir = output_dir / f"page_{page_number}_answer_boxes"
    crop_dir.mkdir(parents=True, exist_ok=True)
    boxes = []
    row_pairs = list(zip(row_lines, row_lines[1:]))

    # Some sets continue the final question from page 1 in a short, mostly
    # empty row at the top of page 2. Detect that carry-over by its height
    # relative to the normal question rows, then omit it from Q numbering.
    skipped_top_continuation = False
    if page_number == 2 and len(row_pairs) == 11:
        heights = [bottom - top for top, bottom in row_pairs]
        typical_height = float(np.median(heights[1:]))
        if heights[0] < typical_height * 0.60:
            row_pairs = row_pairs[1:]
            skipped_top_continuation = True

    for index, (top, bottom) in enumerate(row_pairs):
        x1, x2 = left_x+3, right_x-3
        y1, y2 = top+3, bottom-3
        crop = rectified[max(0,y1):min(rectified.shape[0],y2), x1:x2]
        if crop.size == 0:
            raise RuntimeError(f"Empty crop for question {first_question+index}")
        question_number = first_question + index
        if page_number == 2 and skipped_top_continuation:
            question_number += 1
        crop_path = crop_dir / f"Q{question_number:02d}.png"
        cv2.imwrite(str(crop_path), crop)
        boxes.append({
            "question_number": question_number,
            "bounds_rectified": [int(x1), int(y1), int(x2), int(y2)],
            "image": str(crop_path)
        })

    overlay = rectified.copy()
    for y in row_lines:
        cv2.line(overlay, (left_x, y), (right_x, y), (0,0,255), 2)
    cv2.rectangle(overlay, (left_x,row_lines[0]), (right_x,row_lines[-1]), (255,0,0), 2)
    cv2.imwrite(str(output_dir / f"page_{page_number}_detection.jpg"), overlay)
    cv2.imwrite(str(output_dir / f"page_{page_number}_horizontal_lines.jpg"), horizontal_lines)

    return {
        "page": page_number,
        "table_corners_original": quad.astype(int).tolist(),
        "rectified_size": [int(rectified.shape[1]), int(rectified.shape[0])],
        "answer_column_x_rectified": [int(left_x), int(right_x)],
        "row_boundaries_rectified": row_lines,
        "skipped_top_continuation": skipped_top_continuation if page_number == 2 else False,
        "answer_boxes": boxes
    }


def prepare_handwriting_crop(image):
    """
    Produce a clean, tightly framed version of a handwritten answer.
    Removes printed cell borders, suppresses background texture, isolates
    the ink, then scales the character up with a white margin.
    """
    if image is None or image.size == 0:
        raise ValueError("Empty answer crop")

    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if image.ndim == 3 else image.copy()
    h, w = gray.shape

    # Exclude the printed box borders and any adjacent table rules.
    margin_x = max(2, int(w * 0.07))
    margin_y = max(2, int(h * 0.07))
    inner = gray[margin_y:max(margin_y + 1, h - margin_y),
                 margin_x:max(margin_x + 1, w - margin_x)]

    # Local contrast enhancement helps with uneven lighting and paper texture.
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4))
    enhanced = clahe.apply(inner)
    blurred = cv2.GaussianBlur(enhanced, (3, 3), 0)

    # Threshold dark pen strokes. Otsu adapts to the crop's brightness.
    _, binary = cv2.threshold(
        blurred, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU
    )

    # Remove tiny isolated noise, but retain connected handwriting strokes.
    count, labels, stats, _ = cv2.connectedComponentsWithStats(binary, 8)
    cleaned = np.zeros_like(binary)
    min_area = max(3, int(binary.size * 0.00015))
    for label in range(1, count):
        x, y, cw, ch, area = stats[label]
        if area >= min_area:
            cleaned[labels == label] = 255

    points = cv2.findNonZero(cleaned)
    if points is None:
        # Fallback to contrast-enhanced grayscale if thresholding found no ink.
        source = cv2.resize(enhanced, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC)
        return cv2.copyMakeBorder(
            source, 40, 40, 40, 40, cv2.BORDER_CONSTANT, value=255
        )

    x, y, bw, bh = cv2.boundingRect(points)
    # A little extra margin around the actual character.
    pad_x = max(4, int(bw * 0.22))
    pad_y = max(4, int(bh * 0.22))
    x1, y1 = max(0, x - pad_x), max(0, y - pad_y)
    x2, y2 = min(cleaned.shape[1], x + bw + pad_x), min(cleaned.shape[0], y + bh + pad_y)
    character = cleaned[y1:y2, x1:x2]

    # Paddle recognition expects dark text on a light background.
    character = 255 - character
    target = 160
    scale = min(target / max(character.shape), 3.0)
    resized = cv2.resize(
        character,
        (max(1, int(character.shape[1] * scale)),
         max(1, int(character.shape[0] * scale))),
        interpolation=cv2.INTER_CUBIC,
    )
    canvas = np.full((192, 192), 255, dtype=np.uint8)
    yy = (192 - resized.shape[0]) // 2
    xx = (192 - resized.shape[1]) // 2
    canvas[yy:yy + resized.shape[0], xx:xx + resized.shape[1]] = resized
    return cv2.cvtColor(canvas, cv2.COLOR_GRAY2BGR)


def normalize_option(raw):
    value = str(raw).strip().upper()
    letters = re.findall(r"[A-Z]", value)
    if len(letters) == 1 and letters[0] in VALID_OPTIONS:
        return letters[0]
    if value in VALID_OPTIONS:
        return value
    return None


def main():
    parser = argparse.ArgumentParser(
        description="Extract Set A metadata and handwritten options (Q1-Q20)."
    )
    parser.add_argument("front_image", help="Set B front-side image")
    parser.add_argument("back_image", help="Set B back-side image")
    parser.add_argument("--output-dir", default="output_set_a")
    args = parser.parse_args()

    front_path = Path(args.front_image)
    back_path = Path(args.back_image)
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    print("Loading PaddleOCR models...")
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
    option_ocr = TextRecognition(
        model_name="en_PP-OCRv5_mobile_rec",
        device="cpu",
        cpu_threads=4,
        enable_mkldnn=False,
    )

    print("Extracting metadata from front page...")
    front = cv2.imread(str(front_path))
    if front is None:
        raise FileNotFoundError(f"Cannot read image: {front_path}")
    header = front[:max(1, int(front.shape[0] * HEADER_RATIO)), :]
    header = resize_max_side(header, HEADER_MAX_SIDE)
    metadata_result = metadata_ocr.predict(input=header)[0]
    metadata = extract_metadata(metadata_result)

    print("Segmenting Set A answer boxes...")
    front_page = extract_set_a_page(
        front_path, output_dir, 1, first_question=1,
        expected_questions=10,
    )
    back_page = extract_set_a_page(
        back_path, output_dir, 2, first_question=10,
        expected_questions=11,
    )

    all_boxes = front_page["answer_boxes"] + back_page["answer_boxes"]
    if len(all_boxes) != 20:
        raise RuntimeError(
            f"Expected 20 answer boxes for Set B, got {len(all_boxes)}"
        )

    print("Preparing handwritten answer crops...")
    original_images = []
    processed_images = []
    processed_dir = output_dir / "processed_answer_crops"
    processed_dir.mkdir(parents=True, exist_ok=True)

    for box in all_boxes:
        image = cv2.imread(box["image"])
        if image is None:
            raise RuntimeError(f"Could not read answer crop: {box['image']}")
        original_images.append(resize_max_side(image, 640))
        processed = prepare_handwriting_crop(image)
        processed_path = processed_dir / f"Q{box['question_number']:02d}.png"
        cv2.imwrite(str(processed_path), processed)
        processed_images.append(processed)

    print("Recognizing original and preprocessed crops...")
    original_predictions = option_ocr.predict(
        input=original_images, batch_size=8
    )
    processed_predictions = option_ocr.predict(
        input=processed_images, batch_size=8
    )

    questions = []
    for box, original_prediction, processed_prediction in zip(
        all_boxes, original_predictions, processed_predictions
    ):
        original_data = original_prediction.json["res"]
        processed_data = processed_prediction.json["res"]

        original_raw = str(original_data.get("rec_text", "")).strip()
        original_conf = float(original_data.get("rec_score", 0.0))
        processed_raw = str(processed_data.get("rec_text", "")).strip()
        processed_conf = float(processed_data.get("rec_score", 0.0))

        original_option = normalize_option(original_raw)
        processed_option = normalize_option(processed_raw)

        # Prefer a valid A/B/C/D prediction over punctuation or empty output.
        # If both views return valid options, use the higher-confidence one.
        candidates = []
        if original_option is not None:
            candidates.append((original_conf, original_option, original_raw, "original"))
        if processed_option is not None:
            candidates.append((processed_conf, processed_option, processed_raw, "preprocessed"))

        if candidates:
            confidence, option, raw, selected_view = max(candidates, key=lambda item: item[0])
        else:
            confidence, option, raw, selected_view = (
                max(original_conf, processed_conf),
                None,
                f"original={original_raw!r}; preprocessed={processed_raw!r}",
                "none",
            )

        review_reasons = []
        if option is None:
            review_reasons.append(
                "Neither OCR view returned a valid A/B/C/D option."
            )
        if confidence < LOW_CONFIDENCE_THRESHOLD:
            review_reasons.append(
                f"Low OCR confidence ({confidence:.3f})."
            )
        if (
            original_option is not None
            and processed_option is not None
            and original_option != processed_option
        ):
            review_reasons.append(
                f"OCR views disagree: {original_option} vs {processed_option}."
            )

        questions.append({
            "question_number": box["question_number"],
            "option": option,
            "confidence": confidence,
            "raw_ocr_text": raw,
            "ocr_views": {
                "original": {
                    "text": original_raw,
                    "option": original_option,
                    "confidence": original_conf,
                },
                "preprocessed": {
                    "text": processed_raw,
                    "option": processed_option,
                    "confidence": processed_conf,
                },
                "selected": selected_view,
            },
            "answer_box_image": box["image"],
            "processed_answer_image": str(
                processed_dir / f"Q{box['question_number']:02d}.png"
            ),
            "review_required": bool(review_reasons),
            "review_reasons": review_reasons,
        })

    result = {
        "template": "template2_set_a",
        "source_images": {
            "front": str(front_path),
            "back": str(back_path),
        },
        "metadata": metadata,
        "answer_table": {
            "question_count": len(questions),
            "questions": questions,
        },
        "review_required": {
            "metadata_fields": [
                key for key in ("roll_number", "course_code", "set_code")
                if not metadata.get(key)
            ],
            "question_numbers": [
                q["question_number"] for q in questions
                if q["review_required"]
            ],
        },
        "debug": {
            "front": {
                "detection_image": str(
                    output_dir / "page_1_detection.jpg"
                ),
                "rectified_image": str(
                    output_dir / "page_1_rectified.jpg"
                ),
            },
            "back": {
                "detection_image": str(
                    output_dir / "page_2_detection.jpg"
                ),
                "rectified_image": str(
                    output_dir / "page_2_rectified.jpg"
                ),
            },
        },
    }

    json_path = output_dir / "extraction_result.json"
    with json_path.open("w", encoding="utf-8") as file:
        json.dump(result, file, indent=2, ensure_ascii=False)

    print("\nExtracted metadata:")
    print(f"  Roll number : {metadata['roll_number']}")
    print(f"  Course code : {metadata['course_code']}")
    print(f"  Set code    : {metadata['set_code']}")
    print("\nRecognized options:")
    for question in questions:
        marker = " REVIEW" if question["review_required"] else ""
        print(
            f"  Q{question['question_number']:02d}: "
            f"{question['option'] or 'UNKNOWN'} "
            f"(confidence {question['confidence']:.3f}){marker}"
        )
    print(f"\nJSON saved to: {json_path.resolve()}")


if __name__ == "__main__":
    main()
