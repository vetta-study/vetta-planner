#!/usr/bin/env python3
"""Extract TUM module handbook PDF into structured JSON.

Usage: python3 scripts/extract-tum-modules.py <input.pdf> <output.json>
"""
import fitz
import json
import re
import sys

FOOTER_RE = re.compile(
    r"Module Catalog of the study program.*?Generated on \d{2}\.\d{2}\.\d{4}\s*\d+ of \d+",
    re.DOTALL,
)

HEADER_RE = re.compile(r"^([A-Z]{2,6}\d{4,5}):\s*(.+?)\s*\|\s*(.+)$", re.MULTILINE)

FIELD_KEYS = [
    "Module Level",
    "Language",
    "Duration",
    "Frequency",
    "Credits",
    "Total Hours",
    "Self-study Hours",
    "Contact Hours",
    "Description of Examination Method",
    "Repeat Examination",
    "(Recommended) Prerequisites",
    "Content",
    "Intended Learning Outcomes",
    "Teaching and Learning Methods",
    "Media",
    "Reading List",
    "Responsible for Module",
]

FIELD_RE = re.compile(
    r"(" + "|".join(re.escape(k) for k in FIELD_KEYS) + r"):\*?\s*\n?"
)


CREDITS_NOTE_RE = re.compile(
    r"\n?Number of credits may vary according to degree program\. Please see Transcript of Records\.\n?"
)


def clean(text):
    text = FOOTER_RE.sub("", text)
    text = CREDITS_NOTE_RE.sub("\n", text)
    return text


def parse_fields(block):
    matches = list(FIELD_RE.finditer(block))
    fields = {}
    for i, m in enumerate(matches):
        key = m.group(1)
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(block)
        value = block[start:end].strip()
        value = re.sub(r"\n{2,}", "\n", value).strip()
        fields[key] = value
    return fields


def main():
    if len(sys.argv) != 3:
        print("Usage: extract-tum-modules.py <input.pdf> <output.json>")
        sys.exit(1)

    doc = fitz.open(sys.argv[1])
    full_text = ""
    for page in doc:
        full_text += clean(page.get_text()) + "\n"

    headers = list(HEADER_RE.finditer(full_text))
    modules = {}
    skipped = []

    for i, m in enumerate(headers):
        code = m.group(1)
        title_en = m.group(2).strip()
        title_de_or_en = m.group(3).strip()
        block_start = m.end()
        block_end = headers[i + 1].start() if i + 1 < len(headers) else len(full_text)
        block = full_text[block_start:block_end]

        fields = parse_fields(block)
        if not fields:
            continue

        try:
            credits = fields.get("Credits", "").strip()
            credits_num = float(re.match(r"[\d.]+", credits).group()) if re.match(r"[\d.]+", credits) else None
        except Exception:
            credits_num = None

        record = {
            "code": code,
            "title": title_en,
            "titleAlt": title_de_or_en,
            "level": fields.get("Module Level"),
            "language": fields.get("Language"),
            "duration": fields.get("Duration"),
            "frequency": fields.get("Frequency"),
            "credits": credits_num,
            "totalHours": fields.get("Total Hours"),
            "selfStudyHours": fields.get("Self-study Hours"),
            "contactHours": fields.get("Contact Hours"),
            "examinationMethod": fields.get("Description of Examination Method"),
            "repeatExamination": fields.get("Repeat Examination"),
            "prerequisites": fields.get("(Recommended) Prerequisites"),
            "content": fields.get("Content"),
            "learningOutcomes": fields.get("Intended Learning Outcomes"),
            "teachingMethods": fields.get("Teaching and Learning Methods"),
            "media": fields.get("Media"),
            "readingList": fields.get("Reading List"),
            "responsible": fields.get("Responsible for Module"),
        }

        # multiple page-fragments repeat the same header; merge into fullest record
        if code not in modules:
            modules[code] = record
        else:
            for k, v in record.items():
                if v and (not modules[code].get(k) or len(str(v)) > len(str(modules[code].get(k) or ""))):
                    modules[code][k] = v

    result = list(modules.values())
    with open(sys.argv[2], "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2, ensure_ascii=False)

    print(f"Extracted {len(result)} unique modules from {len(headers)} header matches, {len(doc)} pages.")
    with_content = sum(1 for r in result if r.get("content"))
    with_credits = sum(1 for r in result if r.get("credits") is not None)
    print(f"With content: {with_content}, with credits: {with_credits}")


if __name__ == "__main__":
    main()
