"""Prepare the backdrop photo for the page (offline; no ML, no downloads).

Inputs : assets/photo/zug_blue_hour_3840.jpg
Outputs: assets/photo/outside_2560.webp   the photo for the clear view (full detail)
         assets/photo/outside_1600.webp   the same for phones and small screens
         assets/photo/outside_640.jpg     tiny preview so the page never waits on the big file
         assets/photo/aux_960.png         R = light boost mask (lamps, lit windows, shop lighting)
                                          G = coarse depth (0 near .. 1 far), smooth
                                          B = sky mask
         assets/photo/photo.json          lamp positions/sizes (photo uv), ground line, sizes
usage: .venv/bin/python photo.py
"""
import json
import os

import numpy as np
from PIL import Image, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
PH = os.path.join(HERE, '..', 'assets', 'photo')
SRC = os.path.join(PH, 'zug_blue_hour_3840.jpg')


def blur(a, r):
    im = Image.fromarray(np.clip(a * 255, 0, 255).astype(np.uint8))
    return np.asarray(im.filter(ImageFilter.GaussianBlur(r)), np.float32) / 255


def flood_from_top(mask):
    """Connected region of `mask` touching the top row (4-neighbour), by iterated dilation."""
    reg = np.zeros_like(mask)
    reg[0] = mask[0]
    while True:
        g = reg.copy()
        g[1:] |= reg[:-1]
        g[:-1] |= reg[1:]
        g[:, 1:] |= reg[:, :-1]
        g[:, :-1] |= reg[:, 1:]
        g &= mask
        if (g == reg).all():
            return reg
        reg = g


def components(mask, min_area):
    """Simple connected components (8-neighbour) -> list of (cx, cy, area, w, h)."""
    H, W = mask.shape
    seen = np.zeros_like(mask)
    out = []
    ys, xs = np.nonzero(mask)
    for y0, x0 in zip(ys, xs):
        if seen[y0, x0]:
            continue
        stack = [(y0, x0)]
        seen[y0, x0] = True
        pts = []
        while stack:
            y, x = stack.pop()
            pts.append((y, x))
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    yy, xx = y + dy, x + dx
                    if 0 <= yy < H and 0 <= xx < W and mask[yy, xx] and not seen[yy, xx]:
                        seen[yy, xx] = True
                        stack.append((yy, xx))
        if len(pts) >= min_area:
            p = np.array(pts)
            out.append((p[:, 1].mean(), p[:, 0].mean(), len(pts), np.ptp(p[:, 1]) + 1, np.ptp(p[:, 0]) + 1))
    return out


if __name__ == '__main__':
    big = Image.open(SRC).convert('RGB')
    big.resize((2560, 1440), Image.LANCZOS).save(os.path.join(PH, 'outside_2560.webp'), quality=84, method=6)
    big.resize((1600, 900), Image.LANCZOS).save(os.path.join(PH, 'outside_1600.webp'), quality=82, method=6)   # phones
    big.resize((640, 360), Image.LANCZOS).save(os.path.join(PH, 'outside_640.jpg'), quality=80)

    W, H = 960, 540
    im = np.asarray(big.resize((W, H), Image.LANCZOS), np.float32) / 255
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    mx = im.max(-1)
    yy = np.repeat(np.arange(H)[:, None], W, 1) / H

    # sky: blue, fairly dark, connected to the top edge
    skyc = (b > r + 0.12) & (b > g + 0.03) & (mx < 0.75) & (yy < 0.6)
    sky = flood_from_top(skyc)
    sky = blur(sky.astype(np.float32), 2)

    # ground line: the square is bright, low-saturation snow; per column, scan up from the bottom
    sat = (mx - im.min(-1)) / np.maximum(mx, 1e-3)
    snow = (mx > 0.55) & (sat < 0.35)
    snow_s = blur(snow.astype(np.float32), 3) > 0.6
    ground_y = np.zeros(W)
    for x in range(W):
        col = snow_s[:, x]
        y = H - 1
        miss = 0
        while y > H * 0.45:
            miss = miss + 1 if not col[y] else 0
            if miss > 8:
                break
            y -= 1
        ground_y[x] = (y + 8) / H
    ground_y = np.convolve(np.pad(ground_y, 40, mode='edge'), np.ones(81) / 81, 'valid')
    ground_y = np.clip(ground_y, 0.58, 0.72)

    # coarse depth: sky far, buildings mid, ground increasing from bottom to the building line,
    # the fir on the left a little nearer than the houses
    depth = np.full((H, W), 0.6, np.float32)
    gl = ground_y[None, :]
    ground = yy > gl
    depth = np.where(ground, 0.1 + 0.5 * np.clip((1 - yy) / np.maximum(1 - gl, 1e-3), 0, 1), depth)
    xx = np.repeat(np.arange(W)[None, :], H, 0) / W
    fir = (xx > 0.12) & (xx < 0.27) & (yy > 0.28) & (yy < gl) & (mx < 0.45) & (g >= r - 0.02)
    fir = blur(fir.astype(np.float32), 3) > 0.45
    depth = np.where(fir, 0.45, depth)
    depth = depth * (1 - sky) + 1.0 * sky
    depth = blur(depth, 12)                      # smooth: parallax stretches, never tears

    # light boost: lamp heads (clipped white), lit windows / doors / shop lighting (bright and warm)
    lin = im ** 2.2
    warm = np.clip((r - b - 0.25) / 0.3, 0, 1)      # lit windows are saturated warm, facades are not
    bright = np.clip((mx - 0.8) / 0.17, 0, 1)
    boost = np.maximum(bright * warm, np.clip((mx - 0.93) / 0.06, 0, 1))
    boost *= (1 - sky)
    boost *= (yy < gl - 0.005)                   # not the snowy foreground
    boost = np.maximum(boost, blur(boost, 1.5) * 0.9)

    # lamps: compact clipped highlights
    core = (mx > 0.97) & (r > 0.9) & (yy < gl) & (sky < 0.5)
    comps = components(core, 3)
    lamps = []
    for cx, cy, area, w, h in sorted(comps, key=lambda c: -c[2]):
        if w > 40 or h > 30:
            continue                              # big bright patches are windows, not lamps
        lamps.append(dict(x=round(cx / W, 4), y=round(cy / H, 4), r=round(max(w, h) / 2 / H, 4), area=int(area)))

    aux = np.stack([boost, depth, sky], -1)
    Image.fromarray(np.clip(aux * 255 + 0.5, 0, 255).astype(np.uint8), 'RGB').save(os.path.join(PH, 'aux_960.png'), optimize=True)
    meta = dict(source='zug_blue_hour_3840.jpg', width=3840, height=2160, aux=[W, H],
                ground_line=[round(float(v), 4) for v in ground_y[::48]],
                lamps=lamps[:12])
    with open(os.path.join(PH, 'photo.json'), 'w') as f:
        json.dump(meta, f, indent=1)
    for fn in ('outside_2560.webp', 'outside_1600.webp', 'outside_640.jpg', 'aux_960.png'):
        print(fn, os.path.getsize(os.path.join(PH, fn)))
    print(json.dumps(lamps[:12]))
