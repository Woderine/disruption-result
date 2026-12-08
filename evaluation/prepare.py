"""Validate and encrypt an evaluation submission before sending it to GitHub."""

import argparse
import csv
import gzip
import io
import json
import math
import os
from pathlib import Path
import zipfile


MAGIC = b"CQ-SUBMISSION-1\n"
TIMES = 2000
PREDICTION_COLUMNS = ["shot", "time_ms", "alarm_score"]
USE_COLUMNS = ["shot", "usage"]
USAGE = {"train", "development", "test", "unknown"}
MAX_PREDICTION_BYTES = 260_000_000
MAX_SUBMISSION_BYTES = 95_000_000


def roster(path):
    with path.open(newline="", encoding="utf-8-sig") as stream:
        rows = csv.reader(stream)
        if next(rows, None) != ["shot"]:
            raise ValueError("Expected a one-column shot manifest")
        shots = [int(shot) for shot, in rows]
    if shots != sorted(set(shots)):
        raise ValueError("Shot manifest must be sorted and contain each shot once")
    return shots


def checks_predictions(stream, shots):
    rows = csv.reader(stream, strict=True)
    if next(rows, None) != PREDICTION_COLUMNS:
        raise ValueError("Predictions must have columns shot,time_ms,alarm_score")
    indices = {shot: i for i, shot in enumerate(shots)}
    seen = bytearray(len(shots) * TIMES)
    for row in rows:
        try:
            shot, time, score = row
            index = indices[int(shot)]
            t = int(time)
            if not 0 <= t < TIMES:
                raise ValueError
            pos = index * TIMES + t
            if seen[pos]:
                raise ValueError
            seen[pos] = 1
            p = float(score) if score.strip() else None
            if p is not None and (not math.isfinite(p) or not 0 <= p <= 1):
                raise ValueError
        except (ValueError, KeyError) as exc:
            raise ValueError(f"Invalid or duplicated prediction at line {rows.line_num}") from exc
        if p is not None:
            yield index, t, p


def read_usage(stream, shots):
    rows = csv.reader(stream, strict=True)
    if next(rows, None) != USE_COLUMNS:
        raise ValueError("Usage must have columns shot,usage")
    allowed = set(shots)
    result = {}
    for shot, usage in rows:
        shot = int(shot)
        if shot not in allowed or shot in result or usage not in USAGE:
            raise ValueError(f"Invalid or duplicated usage at line {rows.line_num}")
        result[shot] = usage
    return result


def bounded_read(path):
    opener = gzip.open if path.suffix.lower() == ".gz" else open
    with opener(path, "rb") as stream:
        data = stream.read(MAX_PREDICTION_BYTES + 1)
    if len(data) > MAX_PREDICTION_BYTES:
        raise ValueError("Prediction file is too large")
    return data


def text_stream(data):
    return io.TextIOWrapper(io.BytesIO(data), encoding="utf-8-sig", newline="")


def seal(model, predictions, usage, public_key):
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    key = AESGCM.generate_key(bit_length=256)
    public = serialization.load_pem_public_key(public_key)
    wrapped = public.encrypt(key, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    nonce = os.urandom(12)
    payload = io.BytesIO()
    with zipfile.ZipFile(payload, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("model.json", json.dumps({"model": model}, ensure_ascii=False))
        z.writestr("predictions.csv", predictions)
        z.writestr("usage.csv", usage)
    packet = MAGIC + wrapped + nonce + AESGCM(key).encrypt(nonce, payload.getvalue(), MAGIC)
    if len(packet) > MAX_SUBMISSION_BYTES:
        raise ValueError("Encrypted file exceeds the submission size limit. Round scores to six decimal places and try again")
    return packet


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("predictions", type=Path)
    parser.add_argument("--usage", type=Path, help="Optional CSV declaring training, development and independent test shots")
    parser.add_argument("--model", required=True, help="Public model name and version")
    parser.add_argument("--out", type=Path, help="Write a .cqenc file after validation. Omit this to check the files only")
    args = parser.parse_args()
    folder = Path(__file__).resolve().parent
    try:
        if not 1 <= len(args.model.strip()) <= 80 or not args.model.isprintable():
            raise ValueError("Model name must be 1 to 80 printable characters")
        shots = roster(folder / "shots.csv")
        data = bounded_read(args.predictions)
        usage = args.usage.read_bytes() if args.usage else b"shot,usage\n"
        covered = set()
        count = 0
        with text_stream(data) as stream:
            for i, _, _ in checks_predictions(stream, shots):
                covered.add(i)
                count += 1
        if not count:
            raise ValueError("Submission contains no numeric predictions")
        with text_stream(usage) as stream:
            declared = read_usage(stream, shots)
        print(f"Validated {count:,} predictions for {len(covered):,} of {len(shots):,} shots and {len(declared):,} use declarations")
        if args.out:
            if args.out.suffix != ".cqenc":
                raise ValueError("Encrypted output must have the .cqenc extension")
            packet = seal(args.model.strip(), data, usage, (folder / "public-key.pem").read_bytes())
            with args.out.open("xb") as stream:
                stream.write(packet)
    except (ValueError, OSError, csv.Error) as exc:
        parser.exit(2, f"{exc}\n")


if __name__ == "__main__":
    main()
