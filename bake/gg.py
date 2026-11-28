"""Gravner-Griffeath snow crystal simulator (2D mesoscopic lattice map).

J. Gravner, D. Griffeath, "Modeling snow crystal growth II: A mesoscopic lattice map with
plausible dynamics", Physica D 237 (2008). Implemented from Section 5 of the paper:

  state per site x: a (attached flag), b (boundary mass), c (crystal mass), d (diffusive mass)
  init: a=c=1 at the origin, d=rho elsewhere
  i.   diffusion on A^c, weight 1/7 on x and its 6 neighbours; for x on the boundary, terms for
       attached neighbours are replaced by d(x) (reflecting boundary)                         (1)
  ii.  freezing on dA: b += (1-kappa) d, c += kappa d, d = 0                                 (2)
  iii. attachment on dA with n = #attached neighbours:
       n in {1,2}: b >= beta                                                                  (3a)
       n == 3     : b >= 1, or (sum of d over N_x < theta and b >= alpha)                     (3b)
       n >= 4     : always                                                                    (3c)
       on attachment c = b + c, b = 0                                                         (3d)
  iv.  melting on dA: b *= (1-mu), c *= (1-gamma), d += mu b + gamma c                        (4)
  v.   noise (optional): d *= (1 +- sigma) with probability 1/2 each                          (5)

The lattice is the paper's T0: Z^2 with neighbours E, W, N, S, NE, SW, i.e. axial hex coordinates
(i, j) with neighbour offsets (+-1,0), (0,+-1), (1,1), (-1,-1). Periodic boundary on an L x L grid.
In the paper's appendix, sigma for some figures means a per-step proportional *increase* of the
vapour; that variant is supported as `vapor_growth`.
"""
import numpy as np
from numba import njit, prange

NB = np.array([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]], dtype=np.int64)


@njit(parallel=True, cache=True)
def _step(a, b, c, d, d2, n_att, att_time, t, kappa, beta, alpha, theta, mu, gamma, L):
    # (i) diffusion on non-attached sites, reflecting at the crystal
    for i in prange(L):
        im = (i - 1) % L
        ip = (i + 1) % L
        for j in range(L):
            if a[i, j]:
                d2[i, j] = 0.0
                continue
            jm = (j - 1) % L
            jp = (j + 1) % L
            dx = d[i, j]
            s = dx
            s += dx if a[ip, j] else d[ip, j]
            s += dx if a[im, j] else d[im, j]
            s += dx if a[i, jp] else d[i, jp]
            s += dx if a[i, jm] else d[i, jm]
            s += dx if a[ip, jp] else d[ip, jp]
            s += dx if a[im, jm] else d[im, jm]
            d2[i, j] = s / 7.0
    # attached-neighbour counts (boundary = not attached and n >= 1)
    for i in prange(L):
        im = (i - 1) % L
        ip = (i + 1) % L
        for j in range(L):
            jm = (j - 1) % L
            jp = (j + 1) % L
            n_att[i, j] = a[ip, j] + a[im, j] + a[i, jp] + a[i, jm] + a[ip, jp] + a[im, jm]
    # (ii) freezing on the boundary
    for i in prange(L):
        for j in range(L):
            if a[i, j] == 0 and n_att[i, j] > 0:
                v = d2[i, j]
                b[i, j] += (1.0 - kappa) * v
                c[i, j] += kappa * v
                d2[i, j] = 0.0
    # (iii) attachment; decisions use the state after freezing (a, b, d2), applied afterwards
    newly = np.zeros((L, L), dtype=np.uint8)
    for i in prange(L):
        im = (i - 1) % L
        ip = (i + 1) % L
        for j in range(L):
            if a[i, j] or n_att[i, j] == 0:
                continue
            n = n_att[i, j]
            ok = False
            if n <= 2:
                ok = b[i, j] >= beta
            elif n == 3:
                if b[i, j] >= 1.0:
                    ok = True
                elif b[i, j] >= alpha:
                    jm = (j - 1) % L
                    jp = (j + 1) % L
                    sd = (d2[i, j] + d2[ip, j] + d2[im, j] + d2[i, jp] + d2[i, jm]
                          + d2[ip, jp] + d2[im, jm])
                    ok = sd < theta
            else:
                ok = True
            if ok:
                newly[i, j] = 1
    for i in prange(L):
        for j in range(L):
            if newly[i, j]:
                a[i, j] = 1
                c[i, j] = b[i, j] + c[i, j]
                b[i, j] = 0.0
                att_time[i, j] = t
    # (iv) melting on the boundary of the updated crystal
    for i in prange(L):
        im = (i - 1) % L
        ip = (i + 1) % L
        for j in range(L):
            if a[i, j]:
                continue
            jm = (j - 1) % L
            jp = (j + 1) % L
            if a[ip, j] + a[im, j] + a[i, jp] + a[i, jm] + a[ip, jp] + a[im, jm] == 0:
                continue
            bb = b[i, j]
            cc = c[i, j]
            d2[i, j] += mu * bb + gamma * cc
            b[i, j] = (1.0 - mu) * bb
            c[i, j] = (1.0 - gamma) * cc
    for i in prange(L):
        for j in range(L):
            d[i, j] = d2[i, j]


def radius(a, L):
    """Largest hex distance from the centre among attached sites."""
    ii, jj = np.nonzero(a)
    if ii.size == 0:
        return 0
    x = ii - L // 2
    y = jj - L // 2
    # hex distance in axial coords with neighbours (1,0),(0,1),(1,1): max(|x|,|y|,|x-y|)
    return int(np.max(np.maximum(np.maximum(np.abs(x), np.abs(y)), np.abs(x - y))))


def grow(rho, beta, alpha, theta, kappa, mu, gamma, sigma=0.0, vapor_growth=0.0,
         L=601, max_steps=200000, stop_radius=None, schedule=None, seed=1, report=None):
    """Run the simulator. `schedule` = list of (step, dict of changes); a change 'vapor_scale'
    multiplies all diffusive mass (the appendix footnotes c-e)."""
    a = np.zeros((L, L), np.uint8)
    b = np.zeros((L, L), np.float64)
    c = np.zeros((L, L), np.float64)
    d = np.full((L, L), rho, np.float64)
    d2 = np.zeros_like(d)
    n_att = np.zeros((L, L), np.uint8)
    att = np.full((L, L), -1, np.int32)
    o = L // 2
    a[o, o] = 1
    c[o, o] = 1.0
    d[o, o] = 0.0
    att[o, o] = 0
    if stop_radius is None:
        stop_radius = int(L * 0.31)
    rng = np.random.default_rng(seed)
    sched = dict(schedule or [])
    t = 0
    r = 0
    for t in range(1, max_steps + 1):
        if t in sched:
            ch = sched[t]
            if 'vapor_scale' in ch:
                d *= ch['vapor_scale']
            kappa = ch.get('kappa', kappa)
        _step(a, b, c, d, d2, n_att, att, t, kappa, beta, alpha, theta, mu, gamma, L)
        if sigma:
            d *= np.where(rng.random(d.shape) < 0.5, 1 + sigma, 1 - sigma)
        if vapor_growth:
            d[a == 0] *= (1 + vapor_growth)
        if t % 200 == 0:
            r = radius(a, L)
            if report:
                report(t, r)
            if r >= stop_radius:
                break
    return dict(a=a, b=b, c=c, d=d, att=att, steps=t, radius=radius(a, L), L=L)
