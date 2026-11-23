"""生成带「我的分类」标注的对照图，便于肉眼核对。"""
import json
import os
from PIL import Image, ImageDraw, ImageFont

BASE = r"E:\NodeProjects\dsh-qq-bridge\docs\sticker-review"
MANIFEST = os.path.join(BASE, "manifest.json")

# 我的判类：编号 -> (类别, 一句话理由)
VERDICT = {
    "01": ("草", "威胁退群=震惊"),
    "02": ("?", "坏图 43B"),
    "03": ("麻", "看不懂的谐音梗"),
    "04": ("典", "佐助不屑脸"),
    "05": ("草", "甚惊之=震惊"),
    "06": ("乐", "调侃怀孕梗"),
    "07": ("麻", "呆滞无语"),
    "08": ("急", "举刀凶相"),
    "09": ("乐", "脸红开心"),
    "10": ("急", "眼神凶狠"),
    "11": ("乐", "脸红开心"),
    "12": ("麻", "摊手无所谓"),
    "13": ("乐", "欢呼雀跃"),
    "14": ("—", "站着，看不情情绪"),
    "15": ("麻", "正在思考=卡住"),
    "16": ("乐", "摸鱼偷懒"),
}

CELL = 240
COLS = 4
ROWS = 4
PAD = 10
LABEL_H = 24
VERDICT_H = 24

with open(MANIFEST, encoding="utf-8") as f:
    items = json.load(f)

font = None
for c in (r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\simhei.ttf"):
    if os.path.exists(c):
        try:
            font = ImageFont.truetype(c, 15)
            break
        except Exception:
            pass
if font is None:
    font = ImageFont.load_default()

CELL_H = CELL + LABEL_H + VERDICT_H
W = COLS * (CELL + PAD) + PAD
H = ROWS * (CELL_H + PAD) + PAD
canvas = Image.new("RGB", (W, H), (22, 22, 26))
draw = ImageDraw.Draw(canvas)

for idx, item in enumerate(items):
    n = item.get("n", "??")
    r, c = divmod(idx, COLS)
    x = PAD + c * (CELL + PAD)
    y = PAD + r * (CELL_H + PAD)

    cat, why = VERDICT.get(n, ("?", ""))
    desc = (item.get("desc") or "").strip()
    head = f"#{n}"
    if desc:
        head += " " + desc[:12]
    draw.text((x, y), head, fill=(160, 215, 255), font=font)

    img_y = y + LABEL_H
    ok = item.get("ok") and item.get("file")
    if ok:
        p = os.path.join(BASE, item["file"])
        try:
            im = Image.open(p)
            im.seek(0)
            im = im.convert("RGBA")
            im.thumbnail((CELL, CELL), Image.LANCZOS)
            bg = Image.new("RGBA", (CELL, CELL), (38, 38, 44, 255))
            bg.paste(im, ((CELL - im.width) // 2, (CELL - im.height) // 2), im)
            canvas.paste(bg.convert("RGB"), (x, img_y))
        except Exception:
            draw.rectangle([x, img_y, x + CELL, img_y + CELL], outline=(120, 80, 80))
    else:
        draw.rectangle([x, img_y, x + CELL, img_y + CELL], outline=(90, 90, 100))

    # 判类行
    color = (120, 230, 160) if cat not in ("?", "—") else (255, 180, 100)
    draw.text((x, img_y + CELL + 2), f"判：{cat}  {why}", fill=color, font=font)

out = os.path.join(BASE, "grid-verdict.png")
canvas.save(out, "PNG")
print("输出:", out, canvas.size)
