"""
Scrape TU Delft study guide for each course code in course_codes_list.md.
Extracts: course registration (Yes/No) and expected prior knowledge.
Saves results to course_details.json, then patches course_codes_list.md.
"""
import subprocess
import re
import json
import time
import os

B = r"C:\Users\aless\.claude\skills\gstack\browse\dist\browse"
MD_PATH = r"C:\Users\aless\OneDrive\Desktop\ae-planner-proxy\course_codes_list.md"
JSON_PATH = r"C:\Users\aless\OneDrive\Desktop\ae-planner-proxy\course_details.json"

# ── Parse course codes from md ─────────────────────────────────────────────────

def parse_codes(path):
    with open(path, encoding='utf-8') as f:
        content = f.read()
    codes = re.findall(r'^\|\s*([\w][\w\-\.]*)\s*\|', content, re.MULTILINE)
    return list(dict.fromkeys(c for c in codes if c != 'Code'))

# ── Browser helpers ────────────────────────────────────────────────────────────

def run(args, timeout=30):
    result = subprocess.run(
        [B] + args,
        capture_output=True, encoding='utf-8', errors='replace', timeout=timeout
    )
    return (result.stdout + result.stderr).strip()

def navigate_and_wait(url, expect, retries=3, delay=1.0):
    run(['goto', url])
    for _ in range(retries):
        snap = run(['snapshot'])
        if expect in snap:
            return snap
        time.sleep(delay)
    return run(['snapshot'])

# ── Extraction ─────────────────────────────────────────────────────────────────

def extract_fields(snapshot):
    lines = snapshot.split('\n')
    registration = 'No'
    expected_knowledge = ''
    in_expected = False

    for line in lines:
        # Registration
        m = re.search(r'\[text\].*?Course registration\s+(Yes|No)', line, re.IGNORECASE)
        if m:
            registration = m.group(1)

        # Expected prior knowledge section
        if re.search(r'\[heading\].*"Expected prior knowledge"', line):
            in_expected = True
            continue
        if in_expected and re.search(r'\[heading\].*\[level=', line):
            in_expected = False
        if in_expected:
            m = re.search(r'\[paragraph\]: (.+)', line)
            if m:
                txt = m.group(1).strip().strip('"')
                if txt and txt != 'Expected prior knowledge':
                    expected_knowledge += (' ' if expected_knowledge else '') + txt

    return registration, expected_knowledge.strip() or 'None specified'

# ── Main scraping loop ─────────────────────────────────────────────────────────

def scrape_all(codes):
    # Load existing cache if available
    cache = {}
    if os.path.exists(JSON_PATH):
        with open(JSON_PATH, encoding='utf-8') as f:
            cache = json.load(f)
        print(f"Loaded {len(cache)} cached entries from {JSON_PATH}")

    total = len(codes)
    for i, code in enumerate(codes, 1):
        if code in cache:
            print(f"[{i:3d}/{total}] {code} — cached")
            continue

        print(f"[{i:3d}/{total}] {code} — searching...", end='', flush=True)
        search_url = f"https://studyguide.tudelft.nl/courses/study-guide?q={code}&lang=en"
        snap = navigate_and_wait(search_url, 'results found')

        links_out = run(['links'])
        url_m = re.search(
            r'https://studyguide\.tudelft\.nl/courses/study-guide/educations/\d+',
            links_out
        )
        if not url_m:
            print(' NOT FOUND')
            cache[code] = {'registration': 'N/A', 'expected_knowledge': 'NOT FOUND'}
            with open(JSON_PATH, 'w', encoding='utf-8') as f:
                json.dump(cache, f, indent=2, ensure_ascii=False)
            continue

        course_url = url_m.group(0)
        snap = navigate_and_wait(course_url, '[level=1]')
        reg, exp = extract_fields(snap)
        print(f' {reg} | {exp[:60]}{"..." if len(exp) > 60 else ""}')
        cache[code] = {'registration': reg, 'expected_knowledge': exp}

        # Save after every course
        with open(JSON_PATH, 'w', encoding='utf-8') as f:
            json.dump(cache, f, indent=2, ensure_ascii=False)

    return cache

# ── Patch the markdown file ────────────────────────────────────────────────────

def patch_md(path, cache):
    with open(path, encoding='utf-8') as f:
        content = f.read()

    # Check if already patched
    if '| Registration |' in content:
        print("MD already has Registration column — re-patching values only.")
        # Update values in place
        def replace_row(m):
            code = m.group(1).strip()
            rest = m.group(2)
            if code in cache:
                reg = cache[code]['registration']
                exp = cache[code]['expected_knowledge']
                # Remove any existing trailing columns we added
                rest = re.sub(r'\s*\|\s*(?:Yes|No|N/A)\s*\|[^|]*\|\s*$', '', rest)
                exp_short = exp.replace('|', '/').replace('\n', ' ')
                return f"| {code} {rest}| {reg} | {exp_short} |"
            return m.group(0)
        content = re.sub(r'^\|\s*([\w][\w\-\.]*)\s*((?:\|[^|\n]*)+\|)\s*$',
                         replace_row, content, flags=re.MULTILINE)
    else:
        # Add new columns to each table header and separator
        # Header: | Code | Name | ... |  →  | Code | Name | ... | Registration | Expected Knowledge |
        def add_header_cols(m):
            return m.group(0).rstrip('|\n') + '| Registration | Expected Knowledge |\n'

        content = re.sub(r'^\|[^\n]*Code[^\n]*\|\n', add_header_cols, content, flags=re.MULTILINE)

        # Separator: |------|------| →  |------|------|-----------|-------------------|
        content = re.sub(
            r'^(\|[-\| ]+\|)\s*$',
            lambda m: m.group(1).rstrip('|\n') + '|-----------|-------------------|\n',
            content, flags=re.MULTILINE
        )

        # Data rows
        def add_data_cols(m):
            code = m.group(1).strip()
            rest = m.group(2)
            if code in cache:
                reg = cache[code]['registration']
                exp = cache[code]['expected_knowledge'].replace('|', '/').replace('\n', ' ')
                return f"| {code} {rest}| {reg} | {exp} |"
            return m.group(0)

        content = re.sub(
            r'^\|\s*([\w][\w\-\.]*)\s*((?:\|[^|\n]*)+\|)\s*$',
            add_data_cols, content, flags=re.MULTILINE
        )

    with open(path, 'w', encoding='utf-8') as f:
        f.write(content)
    print(f"Patched {path}")

# ── Entry point ────────────────────────────────────────────────────────────────

if __name__ == '__main__':
    codes = parse_codes(MD_PATH)
    print(f"Found {len(codes)} unique course codes to scrape.\n")
    cache = scrape_all(codes)
    print(f"\nScraping complete. Patching {MD_PATH}...")
    patch_md(MD_PATH, cache)
    print("Done.")
