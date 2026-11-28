# Packs the Blender bake (bake/out/fire/<style>/*.npy) into the textures the page loads
# (fire/assets/styles/<style>/).
#   python3 bake/fire/pack.py [style]          (default: classic)
import json, os, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
STYLE = sys.argv[1] if len(sys.argv) > 1 else 'classic'
SRC = os.path.join(HERE, '..', 'out', 'fire', STYLE)
DST = os.path.join(HERE, '..', '..', 'fire', 'assets', 'styles', STYLE)
os.makedirs(DST, exist_ok=True)
cam = json.load(open(os.path.join(SRC, 'camera.json')))
LUM = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)


def load(n):
    return np.nan_to_num(np.load(os.path.join(SRC, n + '.npy')).astype(np.float32), posinf=0, neginf=0).clip(0, None)


def resize(a, size):
    """Box/Lanczos resize of a float image, channel by channel."""
    if a.shape[0] == size:
        return a
    ch = [np.asarray(Image.fromarray(a[..., c]).resize((size, size), Image.LANCZOS)) for c in range(a.shape[2])]
    return np.stack(ch, -1).clip(0, None)


def enc(a, scale):
    return (np.clip(a * scale, 0, 1) ** (1 / 2.2) * 255 + 0.5).astype(np.uint8)


meta = dict(cam)
names = [l['name'] for l in cam['lights']]
for old in os.listdir(DST):
    os.remove(os.path.join(DST, old))

# Two nested frames from one viewpoint: 'c' the close-up of the fire, 'w' the room around it.
# For each: the scene lit by every fire light at once, by the room alone, and each light's share.
for key, tile in (('c', 1024), ('w', 768)):
    base = load(f'{key}_base')
    s_base = 0.92 / np.percentile(base @ LUM, 99.7)
    room = load(f'{key}_room')
    s_room = 0.92 / np.percentile(room @ LUM, 99.9)
    for size in (base.shape[0], 2048):
        Image.fromarray(enc(resize(base, size), s_base)).save(os.path.join(DST, f'{key}_base_{size}.webp'), quality=92, method=6)
        if key == 'w' or size == 2048:
            Image.fromarray(enc(resize(room, size), s_room)).save(os.path.join(DST, f'{key}_room_{size}.webp'), quality=88, method=6)
    passes = [resize(load(f'{key}_pass_' + n), tile) @ LUM for n in names]
    total = np.sum(passes, 0)
    atlas = np.zeros((tile * 3, tile * 3), np.uint8)
    floor = np.percentile(total, 50) * 1e-3
    for i, p in enumerate(passes):
        share = np.where(total > floor, p / np.maximum(total, 1e-12), 1 / len(passes))
        r, c = divmod(i, 3)
        atlas[r * tile:(r + 1) * tile, c * tile:(c + 1) * tile] = (np.clip(share, 0, 1) * 255 + 0.5).astype(np.uint8)
    Image.fromarray(atlas, 'L').save(os.path.join(DST, f'{key}_share.jpg'), quality=90)
    meta[key] = dict(base_scale=float(s_base), room_scale=float(s_room), share_tile=tile, base_sizes=[int(base.shape[0]), 2048])
TILE = 1024

# view depth, 8 bit over the range that matters (the firebox)
depth = load('depth')[..., 0]            # 0..1 over z_near..z_far
z = cam['z_near'] + depth * (cam['z_far'] - cam['z_near'])
D0, D1 = 3.00, 3.80
d8 = (np.clip((z - D0) / (D1 - D0), 0, 1) * 255 + 0.5).astype(np.uint8)
Image.fromarray(d8, 'L').resize((TILE, TILE), Image.BILINEAR).save(os.path.join(DST, 'depth_1024.png'), optimize=True)
meta['depth_range'] = [D0, D1]

# coal glow mask, cropped to where the coals are
mask = load('coalmask')
ys, xs = np.nonzero(mask[..., 1] > 0.004)
n = mask.shape[0]
pad = 6
x0, x1, y0, y1 = max(xs.min() - pad, 0), min(xs.max() + pad, n), max(ys.min() - pad, 0), min(ys.max() + pad, n)
crop = (np.clip(mask[y0:y1, x0:x1], 0, 1) * 255 + 0.5).astype(np.uint8)
Image.fromarray(crop).save(os.path.join(DST, 'coals.png'), optimize=True)
meta['coal_rect'] = [x0 / n, y0 / n, x1 / n, y1 / n]      # uv, y down

json.dump(meta, open(os.path.join(DST, 'hearth.json'), 'w'), indent=1)
for f in sorted(os.listdir(DST)):
    print(f'{os.path.getsize(os.path.join(DST, f)) / 1024:8.0f} KB  {f}')
