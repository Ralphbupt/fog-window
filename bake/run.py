"""Grow crystals in parallel processes and save raw results (.npz) + a grey preview each.

usage:  .venv/bin/python run.py check      # reproduce paper figures 13l, 13r, 2br, 11
        .venv/bin/python run.py pool       # grow the candidate pool
        .venv/bin/python run.py sheet DIR  # contact sheet of all previews in DIR
"""
import json
import os
import sys
import time
from multiprocessing import Pool

import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

# Parameter sets from the paper's appendix (rho, beta, alpha, theta, kappa, mu, gamma).
CHECK = {
    'fig13l_simple_star': dict(rho=.65, beta=1.75, alpha=.2, theta=.026, kappa=.15, mu=.015, gamma=.0001, steps=15000),
    'fig13r_plate_dendrite_ends': dict(rho=.38, beta=1.06, alpha=.35, theta=.112, kappa=.001, mu=.14, gamma=.0006, steps=20000),
    'fig2br_stellar_dendrite': dict(rho=.64, beta=1.6, alpha=.21, theta=.0205, kappa=.07, mu=.015, gamma=.00005),
    'fig13r_gamma_text': dict(rho=.38, beta=1.06, alpha=.35, theta=.112, kappa=.001, mu=.14, gamma=.00006, steps=20000),
    'fig11_kappa_mid': dict(rho=.635, beta=1.6, alpha=.4, theta=.025, kappa=.005, mu=.015, gamma=.0005),
}

# Candidate pool: paper sets (some varied) favouring sectored stars and plates, a few dendrites.
POOL = {
    'p01_simple_star_13l': dict(rho=.65, beta=1.75, alpha=.2, theta=.026, kappa=.15, mu=.015, gamma=.0001),
    'p02_plate_ends_13m': dict(rho=.36, beta=1.09, alpha=.01, theta=.0745, kappa=.0001, mu=.14, gamma=.00001, max_steps=120000),
    'p03_plate_dendrite_ends_13r': dict(rho=.38, beta=1.06, alpha=.35, theta=.112, kappa=.001, mu=.14, gamma=.00006),  # text value; appendix .0006 is a typo
    'p04_ribs_14r': dict(rho=.37, beta=1.09, alpha=.02, theta=.09, kappa=.003, mu=.12, gamma=.000001, max_steps=120000),
    'p05_stellar_dendrite_2br': dict(rho=.64, beta=1.6, alpha=.21, theta=.0205, kappa=.07, mu=.015, gamma=.00005),
    'p06_sectored_plate_2tr': dict(rho=.8, beta=2.9, alpha=.006, theta=.004, kappa=.05, mu=.015, gamma=.0001, vapor_growth=.00002),
    'p07_sectored_15bl': dict(rho=.66, beta=1.6, alpha=.4, theta=.025, kappa=.075, mu=.015, gamma=.00005, schedule=[(4000, {'vapor_scale': .6})]),
    'p08_curved_ridges_15bm': dict(rho=.65, beta=1.75, alpha=.2, theta=.026, kappa=.15, mu=.015, gamma=.00001, schedule=[(10000, {'vapor_scale': .7, 'kappa': .01})]),
    'p09_rimmed_plate_15br': dict(rho=.6, beta=1.3, alpha=.3, theta=.1, kappa=.0001, mu=.1, gamma=.0001, schedule=[(7500, {'vapor_scale': .6})]),
    'p10_broad_beta_2_6': dict(rho=.8, beta=2.6, alpha=.006, theta=.005, kappa=.05, mu=.015, gamma=.0001),
    'p11_plate_rho_4': dict(rho=.4, beta=1.3, alpha=.08, theta=.025, kappa=.003, mu=.07, gamma=.00005, max_steps=120000),
    'p12_sectored_rho_45': dict(rho=.45, beta=1.3, alpha=.08, theta=.025, kappa=.003, mu=.07, gamma=.00005, max_steps=120000),
    'p13_stellar_plate_mu_09': dict(rho=.5, beta=1.4, alpha=.1, theta=.005, kappa=.001, mu=.09, gamma=.001),
    'p14_fern_kappa_low': dict(rho=.635, beta=1.6, alpha=.4, theta=.025, kappa=.0025, mu=.015, gamma=.0005),
    'p15_sectored_beta_2_7': dict(rho=.8, beta=2.7, alpha=.004, theta=.001, kappa=.05, mu=.015, gamma=.0001),
    'p16_dendrite_16m': dict(rho=.65, beta=1.6, alpha=.2, theta=.0245, kappa=.1, mu=.015, gamma=.00005),
    'p17_stellar_17': dict(rho=.58, beta=2.0, alpha=.08, theta=.011, kappa=.1, mu=.01, gamma=.00005),
    'p18_plate_mu_07': dict(rho=.5, beta=1.4, alpha=.1, theta=.005, kappa=.001, mu=.07, gamma=.001),
}


def job(args):
    name, p, outdir = args
    import gg
    from render import to_grey
    p = dict(p)
    steps = p.pop('steps', None)
    L = p.pop('L', int(os.environ.get('GG_L', 601)))
    max_steps = p.pop('max_steps', 80000)
    sched = p.pop('schedule', None)
    vg = p.pop('vapor_growth', 0.0)
    t0 = time.time()
    if steps:
        res = gg.grow(L=L, max_steps=steps, stop_radius=10 ** 9, schedule=sched, vapor_growth=vg, **p)
    else:
        res = gg.grow(L=L, max_steps=max_steps, schedule=sched, vapor_growth=vg, **p)
    dt = time.time() - t0
    np.savez_compressed(os.path.join(outdir, name + '.npz'), a=res['a'], c=res['c'].astype(np.float32),
                        att=res['att'], steps=res['steps'], radius=res['radius'], L=res['L'])
    Image.fromarray(to_grey(res, 400)).save(os.path.join(outdir, name + '.png'))
    info = dict(name=name, steps=res['steps'], radius=res['radius'], L=res['L'], seconds=round(dt, 1))
    print(json.dumps(info), flush=True)
    return info


def sheet(d, out, cols=4, size=300):
    files = sorted(f for f in os.listdir(d) if f.endswith('.png') and not f.startswith('_'))
    rows = (len(files) + cols - 1) // cols
    W = Image.new('L', (cols * size, rows * (size + 18)), 0)
    dr = ImageDraw.Draw(W)
    for k, f in enumerate(files):
        im = Image.open(os.path.join(d, f)).resize((size, size), Image.LANCZOS)
        x, y = (k % cols) * size, (k // cols) * (size + 18)
        W.paste(im, (x, y + 18))
        dr.text((x + 4, y + 3), f[:-4], fill=220)
    W.save(out)


if __name__ == '__main__':
    mode = sys.argv[1]
    if mode == 'sheet':
        sheet(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else os.path.join(sys.argv[2], '_sheet.png'))
        sys.exit()
    sets = CHECK if mode == 'check' else POOL
    outdir = os.path.join(HERE, 'out', mode)
    os.makedirs(outdir, exist_ok=True)
    only = sys.argv[2:]
    jobs = [(k, v, outdir) for k, v in sets.items() if not only or k in only]
    with Pool(min(len(jobs), 6)) as pool:
        infos = pool.map(job, jobs)
    with open(os.path.join(outdir, '_runs.json'), 'w') as f:
        json.dump(infos, f, indent=1)
    sheet(outdir, os.path.join(outdir, '_sheet.png'))
