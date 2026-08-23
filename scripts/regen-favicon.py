"""Regenerate favicon.ico-style PNGs at standard sizes from the OnePoler monogram.

Reads assets/1-app-icon-OP-monogram.png and writes:
  public/favicon.png  (32x32)
  public/favicon-16.png (16x16)  — optional, not referenced in index.html

Run after logo updates:  python scripts/regen-favicon.py
"""
from PIL import Image
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(ROOT)

SRC = "assets/1-app-icon-OP-monogram.png"
OUT = "public"

mono = Image.open(SRC).convert("RGB")

# 32x32 matches index.html <link rel="shortcut icon" href="/favicon.png" type="image/png">
mono.thumbnail((32, 32), Image.LANCZOS)
mono.save(f"{OUT}/favicon.png", optimize=True)
print(f"{OUT}/favicon.png  {mono.size}")

# Extra-small variant, available if needed later
mono.thumbnail((16, 16), Image.LANCZOS)
mono.save(f"{OUT}/favicon-16.png", optimize=True)
print(f"{OUT}/favicon-16.png  {mono.size}")
