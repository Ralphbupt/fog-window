"""Pack the chosen pool crystals into the page's atlas.

  assets/crystals/atlas.png   4 x 3 tiles of 256^2, RGB8: R = ice coverage (supersampled),
                              G = crystal mass (normalised per crystal), B = attachment time (0..1)
  assets/crystals/manifest.json
usage: .venv/bin/python export.py
"""
import json
import os
import sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from render import crystal_maps  # noqa: E402

CHOSEN = [
    'p03_plate_dendrite_ends_13r', 'p04_ribs_14r', 'p05_stellar_dendrite_2br', 'p06_sectored_plate_2tr',
    'p07_sectored_15bl', 'p09_rimmed_plate_15br', 'p10_broad_beta_2_6', 'p12_sectored_rho_45',
    'p13_stellar_plate_mu_09', 'p14_fern_kappa_low', 'p15_sectored_beta_2_7', 'p17_stellar_17',
]
TILE, COLS, ROWS = 256, 4, 3

if __name__ == '__main__':
    src = os.path.join(HERE, 'out', 'pool')
    dst = os.path.join(HERE, '..', 'assets', 'crystals')
    os.makedirs(dst, exist_ok=True)
    atlas = np.zeros((ROWS * TILE, COLS * TILE, 3), np.uint8)
    meta = []
    for k, name in enumerate(CHOSEN):
        z = np.load(os.path.join(src, name + '.npz'))
        res = dict(a=z['a'], c=z['c'].astype(np.float64), att=z['att'], steps=int(z['steps']), radius=int(z['radius']))
        cov, m, t, cn = crystal_maps(res, TILE)
        tile = np.stack([cov, m, t], -1)
        r, c = divmod(k, COLS)
        atlas[r * TILE:(r + 1) * TILE, c * TILE:(c + 1) * TILE] = np.clip(tile * 255 + 0.5, 0, 255).astype(np.uint8)
        meta.append(dict(tile=k, name=name, steps=res['steps'], radius_cells=res['radius'], mass_norm=round(float(cn), 4)))
    out = os.path.join(dst, 'atlas.png')
    Image.fromarray(atlas, 'RGB').save(out, optimize=True)
    with open(os.path.join(dst, 'manifest.json'), 'w') as f:
        json.dump(dict(tile=TILE, cols=COLS, rows=ROWS, count=len(CHOSEN),
                       channels='R coverage, G crystal mass (normalised), B attachment time (0..1)',
                       crystals=meta), f, indent=1)
    print(out, os.path.getsize(out), 'bytes')
