"""Re-encode downloaded model textures to keep the game's download lean.
Props (seen at 300-800 m through a scope) -> 512 px; the first-person rifle
keeps 1K but is recompressed.   python3 scripts/shrink-textures.py"""
import glob
from PIL import Image

for path in glob.glob("public/assets/models/*/textures/*.jpg"):
    rifle = "bolt_action_rifle" in path
    im = Image.open(path)
    size = 1024 if rifle else 512
    if max(im.size) > size:
        im = im.resize((size, size), Image.LANCZOS)
    im.convert("RGB").save(path, "JPEG", quality=86 if rifle else 80, optimize=True)
    print("shrunk", path)
