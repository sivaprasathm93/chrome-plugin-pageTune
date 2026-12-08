"""Generate pageTune toolbar icons: a violet rounded square with a dashed pick box and cursor."""
import os, sys
from PIL import Image, ImageDraw

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
S = 512  # draw large, downsample for smooth edges
for size in (16, 32, 48, 128):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([16, 16, S - 16, S - 16], radius=120, fill=(124, 92, 255, 255))
    # pick box
    w = 34
    box = [120, 120, 360, 360]
    if size >= 32:
        # dashed outline
        x0, y0, x1, y1 = box
        dash, gap = 46, 28
        for x in range(x0, x1, dash + gap):
            d.rectangle([x, y0, min(x + dash, x1), y0 + w], fill="white")
            d.rectangle([x, y1 - w, min(x + dash, x1), y1], fill="white")
        for y in range(y0, y1, dash + gap):
            d.rectangle([x0, y, x0 + w, min(y + dash, y1)], fill="white")
            d.rectangle([x1 - w, y, x1, min(y + dash, y1)], fill="white")
    else:
        d.rectangle(box, outline="white", width=w + 10)
    # cursor arrow
    d.polygon([(270, 250), (430, 330), (360, 352), (400, 430), (368, 446), (328, 368), (276, 410)],
              fill="white", outline=(30, 27, 46, 255))
    img.resize((size, size), Image.LANCZOS).save(os.path.join(out, f"icon-{size}.png"))
    print("icon", size)
