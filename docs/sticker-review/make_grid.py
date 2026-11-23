"""把 16 张表情拼成一张带编号的对照图，方便一次性肉眼核对分类。"""
import json
import os
from PIL import Image, ImageDraw, ImageFont

BASE = r"E:\NodeProjects\dsh-qq-bridge\docs\sticker-review"
MANIFEST = os.path.join(BASE, "manifest.json")

CELL = 240          # 每格边长
COLS = 4
ROWS = 4
PAD = 8
LABEL_H = 26

with open(MANIFEST, encoding="utf-8") as f:
    items = json.load(f)

# 字体：优先等宽/中文字体
font = None
for candidate in (
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\arial.ttf",
):
    if os.path.exists(candidate):
        try:
            font = ImageFont.truetype(candidate, 16)
            break
        except Exception:
            pass
if font is None:
    font = ImageFont.load_default()

W = COLS * (CELL + PAD) + PAD
H = ROWS * (CELL + LABEL_H + PAD) + PAD
canvas = Image.new("RGB", (W, H), (24, 24, 28))
draw = ImageDraw.Draw(canvas)

missing = []
for idx, item in enumerate(items):
    n = item.get("n", "??")
    r, c = divmod(idx, COLS)
    x = PAD + c * (CELL + PAD)
    y = PAD + r * (CELL + LABEL_H + PAD)

    # 标签
    label = f"#{n}"
    desc = (item.get("desc") or "").strip()
    if desc:
        label += " " + desc[:14]
    draw.text((x, y), label, fill=(150, 220, 255), font=font)

    img_y = y + LABEL_H
    ok = item.get("ok") and item.get("file")
    if not ok:
        draw.rectangle([x, img_y, x + CELL, img_y + CELL], outline=(80, 80, 90))
        draw.text((x + 8, img_y + 8), "下载失败", fill=(255, 120, 120), font=font)
        missing.append(n)
        continue

    path = os.path.join(BASE, item["file"])
    try:
        im = Image.open(path)
        im.seek(0)                      # 动图取首帧
        im = im.convert("RGBA")
        im.thumbnail((CELL, CELL), Image.LANCZOS)
        # 居中贴到格子里
        bg = Image.new("RGBA", (CELL, CELL), (40, 40, 46, 255))
        bg.paste(im, ((CELL - im.width) // 2, (CELL - im.height) // 2), im)
        canvas.paste(bg.convert("RGB"), (x, img_y))
    except Exception as e:
        draw.rectangle([x, img_y, x + CELL, img_y + CELL], outline=(120, 80, 80))
        draw.text((x + 8, img_y + 8), "读取失败", fill=(255, 120, 120), font=font)
        missing.append(f"{n}({e})")

out = os.path.join(BASE, "grid.png")
canvas.save(out, "PNG")
print("输出:", out, canvas.size)
if missing:
    print("问题项:", ", ".join(missing))
