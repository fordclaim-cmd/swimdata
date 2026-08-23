"""Regenerate web brand assets from the new OnePoler logo set.

Sources (assets/):
  1-app-icon-OP-monogram.png  -> favicon, icon-192, icon-512, apple-touch-icon
  4-wordmark-lockup.png       -> src/assets/logo-lockup.png (trimmed for header/login use)

Outputs land in public/ (web icons referenced by index.html) and src/assets/.
"""
from PIL import Image, ImageChops
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(ROOT)

MONOGRAM = "assets/1-app-icon-OP-monogram.png"
LOCKUP = "assets/4-wordmark-lockup.png"


def trim_white(img, tol=12):
    """Trim near-white margins."""
    bg = Image.new("RGB", img.size, (255, 255, 255))
    diff = ImageChops.difference(img.convert("RGB"), bg)
    diff = diff.convert("L").point(lambda p: 255 if p > tol else 0)
    bbox = diff.getbbox()
    return img.crop(bbox) if bbox else img


def square_pad(img, size, bg=(255, 255, 255)):
    """Fit into a size x size white canvas, centered with a small margin."""
    img = trim_white(img)
    img.thumbnail((int(size * 0.88), int(size * 0.88)), Image.LANCZOS)
    canvas = Image.new("RGB", (size, size), bg)
    canvas.paste(img, ((size - img.width) // 2, (size - img.height) // 2))
    return canvas


mono = Image.open(MONOGRAM).convert("RGB")

# Web icons (square, white bg — matches the login page background)
square_pad(mono, 64).save("public/favicon.png", optimize=True)
square_pad(mono, 192).save("public/icon-192.png", optimize=True)
square_pad(mono, 512).save("public/icon-512.png", optimize=True)
square_pad(mono, 180).save("public/apple-touch-icon.png", optimize=True)
print("public icons regenerated from monogram")

# Wordmark lockup for UI use: trimmed, capped at 640px wide
lock = Image.open(LOCKUP).convert("RGB")
lock = trim_white(lock)
if lock.width > 640:
    lock = lock.resize((640, int(lock.height * 640 / lock.width)), Image.LANCZOS)
lock.save("src/assets/logo-lockup.png", optimize=True)
print("src/assets/logo-lockup.png", lock.size)
