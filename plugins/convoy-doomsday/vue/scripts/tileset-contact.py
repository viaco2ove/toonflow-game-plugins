"""Dump tileset rows around candidate gids into contact sheets with gid labels (for picking a road palette)."""
import sys
from PIL import Image, ImageDraw

PNG = r"D:\Users\viaco\tools\Toonflow-game\toonflow-game-plugins\plugins\convoy-doomsday\vue\public\images\compiled_tileset_32x32.png"
T = 32
img = Image.open(PNG).convert("RGBA")
cols = img.width // T
rows = img.height // T
print("tileset", img.width, img.height, "cols", cols, "rows", rows)

def sheet(gid_list, out, scale=2):
    n = len(gid_list)
    per_row = min(n, 16)
    r = (n + per_row - 1) // per_row
    w, h = per_row * T, r * (T + 14)
    cv = Image.new("RGBA", (w, h), (40, 40, 40, 255))
    d = ImageDraw.Draw(cv)
    for i, g in enumerate(gid_list):
        tid = g - 1
        sx, sy = (tid % cols) * T, (tid // cols) * T
        x, y = (i % per_row) * T, (i // per_row) * (T + 14)
        cv.paste(img.crop((sx, sy, sx + T, sy + T)), (x, y))
        d.text((x + 1, y + T), str(g), fill=(255, 255, 0, 255))
    cv = cv.resize((cv.width * scale, cv.height * scale), Image.NEAREST)
    cv.save(out)
    print("saved", out, n)

which = sys.argv[1]
if which == "ground":
    sheet([7865, 9298, 7866, 9305, 7745, 7985, 7864, 7766, 7885, 7356, 1243, 1244, 1363, 1364, 7858, 7385, 8298, 8178, 58, 7441], sys.argv[2])
elif which == "rows":
    a, b = int(sys.argv[2]), int(sys.argv[3])
    sheet(list(range(a, b)), sys.argv[4], scale=1)
