"""Trial-only PaddleOCR reader (bill-analysis Code Generation Q2 A; NFR Requirements R-11).

Speaks the same channel as reader/src/main.ts: a hello frame with the start-up self-check, then
one length-prefixed request per page on standard input and one PageReading answer as JSON on
standard output. Models are loaded from local files baked into the image; the self-check tries one
outbound connection, which must fail. Used only by scripts/reader-trial.ts on synthetic bills.
Standard error carries only an allow-listed code. PDFs are not read here: the trial gives it the
synthetic photos and scans as images.
"""

import io
import json
import os
import socket
import struct
import sys

MODEL_DIR = os.environ.get("PADDLE_MODEL_DIR", "/opt/models")
VERSION = os.environ.get("PADDLE_READER_VERSION", "3.7.0")

HEADER_LABELS = {
    "hospital": "hospitalName", "city": "hospitalCity", "bill no": "billNumber",
    "bill date": "billDate", "bill type": "billType", "admission": "admissionDate",
    "adm. time": "admissionTime", "discharge": "dischargeDate", "dis. time": "dischargeTime",
    "patient name": "patientName", "age": "patientAge", "gender": "patientGender",
    "uhid": "uhid", "ip no": "ipNumber", "phone": "phone", "address": "address",
    "policy no": "policyNumber", "insurer/tpa": "insurerOrTpa", "payment mode": "paymentMode",
    "treatment": "treatmentType", "receipt no": "receiptNumber", "receipt date": "receiptDate",
    "package": "packageName", "estimate type": "estimateKind",
}
SUMMARY_LABELS = {
    "admission date": "admissionDate", "discharge date": "dischargeDate", "diagnosis": "diagnosis",
    "procedure": "procedure", "condition": "conditionAtDischarge", "signed": "signature",
}
COLUMN_LABELS = {
    "code": "code", "date": "date", "description": "description", "particulars": "description",
    "qty": "quantity", "quantity": "quantity", "rate": "rate", "gross": "gross",
    "disc.": "discount", "gst": "tax", "amount": "net", "net amount": "net",
}
TOTAL_LABELS = {
    "gross total": "grossTotal", "discount": "billDiscount", "round off": "roundOff",
    "net payable": "patientPayable", "total payable": "patientPayable", "amount paid": "amountPaid",
    "advance paid": "advancePaid", "section total": "sectionSubtotal",
    "estimate from": "estimateFrom", "estimate to": "estimateTo", "package price": "packagePrice",
}


def code(text):
    sys.stderr.write(text + "\n")


def send(value):
    payload = json.dumps(value).encode("utf-8")
    sys.stdout.buffer.write(struct.pack(">I", len(payload)) + payload)
    sys.stdout.buffer.flush()


def socket_blocked():
    host, _, port = os.environ.get("READER_SOCKET_PROBE", "1.1.1.1:443").rpartition(":")
    try:
        with socket.create_connection((host, int(port)), timeout=3):
            return False
    except OSError:
        return True


def norm(label):
    return " ".join(label.lower().split())


def is_amount(text):
    stripped = text.replace(",", "")
    if stripped.startswith("-"):
        stripped = stripped[1:]
    whole, _, frac = stripped.partition(".")
    return whole.isdigit() and (frac == "" or (frac.isdigit() and len(frac) <= 2))


def rows_of(tokens):
    if not tokens:
        return []
    height = sorted(t["h"] for t in tokens)[len(tokens) // 2] or 1
    mid = lambda t: t["y"] + t["h"] / 2
    rows = []
    for token in sorted(tokens, key=lambda t: (t["x"], mid(t))):
        best, best_d = None, height * 0.6
        for row in rows:
            last = row[-1]
            d = abs(mid(last) - mid(token))
            if last["x"] + last["w"] <= token["x"] + height * 0.5 and d <= best_d:
                best, best_d = row, d
        if best is None:
            rows.append([token])
        else:
            best.append(token)
    return sorted(rows, key=lambda r: (mid(r[0]), r[0]["x"]))


def cells_of(row):
    height = sorted(t["h"] for t in row)[len(row) // 2] or 1
    cells = []
    for token in row:
        if cells and token["x"] - (cells[-1][-1]["x"] + cells[-1][-1]["w"]) < height * 1.4:
            cells[-1].append(token)
        else:
            cells.append([token])
    out = []
    for group in cells:
        left = min(t["x"] for t in group)
        top = min(t["y"] for t in group)
        right = max(t["x"] + t["w"] for t in group)
        bottom = max(t["y"] + t["h"] for t in group)
        out.append({
            "text": " ".join(t["text"].strip() for t in group),
            "box": (left, top, right - left, bottom - top),
            "confidence": min(t["confidence"] for t in group),
        })
    return out


def layout(tokens, width, height, page_number):
    def position(box):
        x, y, w, h = box
        clamp = lambda v: round(min(1, max(0, v)), 4)
        return {"page": page_number, "box": {"x": clamp(x / width), "y": clamp(y / height), "w": clamp(w / width), "h": clamp(h / height)}}

    def value(field, text, cell):
        return {"field": field, "text": text, "confidence": round(cell["confidence"], 4), "position": position(cell["box"])}

    result = {"headerFields": [], "lineItems": [], "totals": [], "dischargeSummaryFields": [], "unreadLines": []}
    columns = None
    for row in rows_of(tokens):
        cells = cells_of(row)
        headings = [COLUMN_LABELS.get(norm(c["text"])) for c in cells]
        if sum(1 for h in headings if h) >= 3:
            columns = [(h, c["box"][0]) for h, c in zip(headings, cells) if h]
            continue
        first = norm(cells[0]["text"])
        if first in TOTAL_LABELS and len(cells) >= 2 and is_amount(cells[-1]["text"]):
            result["totals"].append(value(TOTAL_LABELS[first], cells[-1]["text"], cells[-1]))
            continue
        labelled = [c["text"].split(":", 1) if ":" in c["text"] else None for c in cells]
        if any(labelled) and all(labelled):
            for parts, cell in zip(labelled, cells):
                label = norm(parts[0])
                field = HEADER_LABELS.get(label) or SUMMARY_LABELS.get(label)
                if field:
                    target = "headerFields" if label in HEADER_LABELS else "dischargeSummaryFields"
                    result[target].append(value(field, parts[1].strip(), cell))
            continue
        if columns and len(cells) >= 2 and any(is_amount(c["text"]) for c in cells):
            if sum(c["confidence"] for c in cells) / len(cells) < 0.3:
                left = min(c["box"][0] for c in cells)
                result["unreadLines"].append({"position": position((left, cells[0]["box"][1], width - left, cells[0]["box"][3])), "reason": "illegible"})
                continue
            line = []
            for cell in cells:
                tol = cell["box"][3]
                field = next((f for f, x in reversed(columns) if x <= cell["box"][0] + tol), columns[0][0])
                line.append(value(field, cell["text"], cell))
            left = min(c["box"][0] for c in cells)
            right = max(c["box"][0] + c["box"][2] for c in cells)
            result["lineItems"].append({"cells": line, "position": position((left, cells[0]["box"][1], right - left, cells[0]["box"][3]))})
    return result


def main():
    blocked = socket_blocked()
    models_present = os.path.isdir(MODEL_DIR) and len(os.listdir(MODEL_DIR)) > 0
    send({"type": "hello", "lockVerified": models_present, "socketBlocked": blocked})
    if not models_present:
        code("LOCK_MISMATCH")
        sys.exit(10)
    if not blocked:
        code("SOCKET_OPEN")
        sys.exit(11)

    from paddleocr import PaddleOCR  # loaded only after the self-check passed
    import numpy as np
    from PIL import Image

    engine = PaddleOCR(
        text_detection_model_dir=os.path.join(MODEL_DIR, "PP-OCRv5_mobile_det_infer"),
        text_recognition_model_dir=os.path.join(MODEL_DIR, "en_PP-OCRv5_mobile_rec_infer"),
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
    )
    stdin = sys.stdin.buffer
    while True:
        head = stdin.read(4)
        if len(head) < 4:
            return
        (length,) = struct.unpack(">I", head)
        if length > 26_000_000:
            code("BAD_FRAME")
            sys.exit(12)
        payload = stdin.read(length)
        (header_length,) = struct.unpack(">I", payload[:4])
        header = json.loads(payload[4 : 4 + header_length])
        page = payload[4 + header_length :]
        try:
            image = Image.open(io.BytesIO(page)).convert("RGB")
        except Exception:
            send({"ok": False, "code": "VALIDATION_FAILED"})
            continue
        try:
            tokens = []
            for result in engine.predict(np.array(image)):
                for text, score, box in zip(result["rec_texts"], result["rec_scores"], result["rec_boxes"]):
                    x0, y0, x1, y1 = [float(v) for v in box]
                    tokens.append({"text": text, "x": x0, "y": y0, "w": max(1.0, x1 - x0), "h": max(1.0, y1 - y0), "confidence": float(score)})
            legibility = round(sum(t["confidence"] for t in tokens) / len(tokens), 4) if tokens else 0
            reading = layout(tokens, image.width, image.height, header["pageNumber"])
            reading.update({"readerName": "paddleocr", "readerVersion": VERSION, "pageNumber": header["pageNumber"], "legibility": legibility})
            send({"ok": True, "reading": reading})
        except Exception:
            send({"ok": False, "code": "INTERNAL"})


if __name__ == "__main__":
    main()
