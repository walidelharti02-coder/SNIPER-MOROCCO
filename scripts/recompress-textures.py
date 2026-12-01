"""Two-tier texture sets for the cinema pass: recompress the 2K maps and
derive the 1K maps used on High / Medium.   python3 scripts/recompress-textures.py"""
import glob, os
from PIL import Image

for d2 in glob.glob("public/assets/textures/*/diff_2k.jpg"):
    base = os.path.dirname(d2)
    for kind, q2, q1 in (("diff", 82, 84), ("nor", 88, 88)):
        src = f"{base}/{kind}_2k.jpg"
        im = Image.open(src).convert("RGB")
        if max(im.size) > 2048:
            im = im.resize((2048, 2048), Image.LANCZOS)
        im.save(src, "JPEG", quality=q2, optimize=True)
        im.resize((1024, 1024), Image.LANCZOS).save(f"{base}/{kind}.jpg", "JPEG", quality=q1, optimize=True)
    r = Image.open(f"{base}/rough.jpg").convert("L")
    r.resize((512, 512), Image.LANCZOS).save(f"{base}/rough.jpg", "JPEG", quality=85, optimize=True)
    print("✓", base)
