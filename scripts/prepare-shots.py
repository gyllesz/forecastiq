#!/usr/bin/env python3
"""Crop the app captures into the page's image slots and record their sizes.

    python3 scripts/prepare-shots.py <capture-dir>

<capture-dir> holds {1-upload,2-snapshot,3-plan,4-sheet,5-report}-dark-{390,1440}.png,
taken at 2x. Writes public/shots/<slot>-{phone,desktop}.png and lib/shot-sizes.json.
To swap in new app captures, rerun with their folder and check the crop boxes below.
Captures are full-viewport, 2880 px wide (desktop) and 780 px wide (phone). Boxes are panel
edges plus about 8 px. What each slot shows:
  hero      Brand A panel on Snapshot (finding sentence and chart)
  snapshot  "All brands in June" panel
  upload    upload panel
  plan      desktop: Brand A row with the change button, month table to the Year row, External
            factors and "How was this worked out?"; phone: same from the Brand A row to the
            Year row. Both leave out the By product table.
  sheet     "Change a month's forecast" side panel only
  report    Report panel
Needs Pillow.
"""
import json
import sys
from pathlib import Path

from PIL import Image

# slot, size, source capture, crop box (left, top, width, height) in capture pixels, None = whole image
CROPS = [
    ("hero", "desktop", "2-snapshot-dark-1440", (1320, 248, 1540, 1066)),
    ("hero", "phone", "2-snapshot-dark-390", (0, 928, 780, 985)),
    ("upload", "desktop", "1-upload-dark-1440", (792, 248, 1296, 730)),
    ("upload", "phone", "1-upload-dark-390", (0, 240, 780, 768)),
    ("snapshot", "desktop", "2-snapshot-dark-1440", (24, 248, 1282, 598)),
    ("snapshot", "phone", "2-snapshot-dark-390", (0, 240, 780, 682)),
    ("plan", "desktop", "3-plan-dark-1440", (24, 248, 2832, 1420)),
    ("plan", "phone", "3-plan-dark-390", (0, 252, 780, 1504)),
    ("sheet", "desktop", "4-sheet-dark-1440", (1996, 248, 860, 856)),
    ("sheet", "phone", "4-sheet-dark-390", (0, 240, 780, 856)),
    ("report", "desktop", "5-report-dark-1440", (24, 368, 1856, 1152)),
    ("report", "phone", "5-report-dark-390", (0, 350, 780, 1860)),
]


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = Path(sys.argv[1])
    root = Path(__file__).resolve().parent.parent
    out = root / "public" / "shots"
    out.mkdir(parents=True, exist_ok=True)
    sizes = {}
    for slot, size, name, box in CROPS:
        im = Image.open(src / f"{name}.png")
        if box:
            x, y, w, h = box
            if x + w > im.width or y + h > im.height:
                sys.exit(f"crop box {box} is outside {name}.png ({im.width}x{im.height})")
            im = im.crop((x, y, x + w, y + h))
        im.save(out / f"{slot}-{size}.png", optimize=True)
        sizes[f"{slot}-{size}"] = {"width": im.width, "height": im.height}
    (root / "lib" / "shot-sizes.json").write_text(json.dumps(sizes, indent=2) + "\n")
    print(f"wrote {len(sizes)} images to {out}")


if __name__ == "__main__":
    main()
