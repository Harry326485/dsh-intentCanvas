"""Render a publication-grade side-by-side A/B comparison board PNG."""
import json
import os
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("artifacts/ab-benchmark-20261225")
SUMMARY = json.loads((OUT_DIR / "summary.json").read_text(encoding="utf-8"))

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
]

def load_font(size: int):
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()

CARD_W = 460
CARD_H = 690
GAP_X = 24
GAP_Y = 36
LEFT_LABEL_W = 240
PAD = 40
HEADER_H = 120
COL_HEADER_H = 54
ROW_FOOTER_H = 42

cols = 5
rows = 2
W = PAD * 2 + LEFT_LABEL_W + cols * CARD_W + (cols - 1) * GAP_X
H = PAD * 2 + HEADER_H + COL_HEADER_H + rows * (CARD_H + ROW_FOOTER_H) + GAP_Y

canvas = Image.new("RGB", (W, H), (16, 18, 24))
draw = ImageDraw.Draw(canvas)

f_title = load_font(36)
f_sub = load_font(20)
f_col = load_font(22)
f_row = load_font(24)
f_row_sub = load_font(16)
f_cap = load_font(15)

series_title = SUMMARY.get("seriesTitle", "1970s Ukiyo-e Risograph 3-Color LoL Poster Series")
draw.text((PAD, PAD), "IntentCanvas v2 vs. Baseline (Vanilla dsh-image-gen) — Live 5-Turn A/B Benchmark", fill=(244, 240, 232), font=f_title)
draw.text(
    (PAD, PAD + 50),
    f"Chat LLM: {SUMMARY['chatModel']}   |   Image Model: {SUMMARY['imageModel']} (Vertex AI)   |   Task: {series_title}",
    fill=(168, 178, 194),
    font=f_sub,
)

col_titles = SUMMARY.get("colTitles", [
    "T1 · YASUO (Init Series)",
    "T2 · AHRI (Keep Style)",
    "T3 · JHIN (Temp Black+Gold)",
    "T4 · AATROX (Restore 3-Color)",
    "T5 · ZED (Keep Series)",
])

for c, title in enumerate(col_titles):
    x = PAD + LEFT_LABEL_W + c * (CARD_W + GAP_X)
    y = PAD + HEADER_H
    draw.text((x, y + 10), title, fill=(226, 200, 145) if c == 2 else (220, 226, 235), font=f_col)

row_specs = [
    ("baseline", "Condition A\nBaseline", "Vanilla dsh-image-gen\nFree-hand text prompts\nNo tags / No anchor", (230, 115, 115)),
    ("intentCanvas", "Condition B\nIntentCanvas v2", "Locked semantic tags\n+ Visual Style Anchor\n+ Auto scene expiry", (110, 220, 165)),
]

for r, (key, label, sub, accent) in enumerate(row_specs):
    y0 = PAD + HEADER_H + COL_HEADER_H + r * (CARD_H + ROW_FOOTER_H + GAP_Y)
    draw.rectangle([PAD, y0, PAD + 8, y0 + CARD_H], fill=accent)
    draw.text((PAD + 22, y0 + 24), label, fill=(245, 245, 245), font=f_row)
    draw.text((PAD + 22, y0 + 104), sub, fill=(165, 175, 190), font=f_row_sub)

    items = SUMMARY[key]
    for c in range(cols):
        x = PAD + LEFT_LABEL_W + c * (CARD_W + GAP_X)
        item = items[c] if c < len(items) else None
        if item and item.get("filePath") and os.path.exists(item["filePath"]):
            img = Image.open(item["filePath"]).convert("RGB")
            img = img.resize((CARD_W, CARD_H), Image.Resampling.LANCZOS)
            canvas.paste(img, (x, y0))
            badge = "ANCHOR REF" if item.get("usedStyleAnchor") else ("PINNED BASE" if key == "intentCanvas" and c == 0 else "TEXT-ONLY")
            badge_col = (110, 220, 165) if item.get("usedStyleAnchor") else (180, 190, 205)
            cap = f"{badge} · {item.get('imageMs', 0)/1000:.1f}s · {item.get('toolCallsCount', 0)} calls"
            draw.text((x, y0 + CARD_H + 10), cap, fill=badge_col, font=f_cap)
        else:
            draw.rectangle([x, y0, x + CARD_W, y0 + CARD_H], fill=(45, 25, 25), outline=(180, 60, 60))
            draw.text((x + 20, y0 + 20), "MISSING / FAILED", fill=(255, 120, 120), font=f_col)

out_path = OUT_DIR / "comparison-board.png"
canvas.save(out_path, optimize=True)
print("SAVED COMPARISON BOARD:", out_path)
