"""Resample a grown crystal from the hex lattice to square images / tiles."""
import numpy as np

SQ3 = np.sqrt(3.0)


def _fill_outside(field, a):
    """Give non-attached sites next to the crystal the mean of their attached neighbours, so linear
    interpolation does not drag the mass down at the outline (coverage is stored separately)."""
    f = np.where(a == 1, field, 0.0)
    s = np.zeros_like(f)
    n = np.zeros_like(f)
    for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1)):
        s += np.roll(np.roll(f, di, 0), dj, 1)
        n += np.roll(np.roll(a.astype(np.float64), di, 0), dj, 1)
    out = f.copy()
    m = (a == 0) & (n > 0)
    out[m] = s[m] / n[m]
    return out


def resample(fields, a, extent, size, ss=3):
    """Sample lattice fields onto a size x size square image covering [-extent, extent] lattice
    units in the plane (centre at the origin site). Barycentric interpolation over the lattice's
    triangles, ss x ss supersampling. Returns a list of float arrays (rows top -> bottom)."""
    L = a.shape[0]
    o = L // 2
    n = size * ss
    g = (np.arange(n) + 0.5) / n * 2 - 1
    X, Y = np.meshgrid(g * extent, -g * extent)        # y up
    J = 2 * Y / SQ3
    I = X + J / 2
    i0 = np.floor(I).astype(np.int64)
    j0 = np.floor(J).astype(np.int64)
    fi = I - i0
    fj = J - j0
    up = fi >= fj
    # triangle (0,0),(1,0),(1,1) if fi >= fj else (0,0),(0,1),(1,1)
    w00 = np.where(up, 1 - fi, 1 - fj)
    wmid = np.where(up, fi - fj, fj - fi)
    w11 = np.where(up, fj, fi)
    mi = np.where(up, i0 + 1, i0)
    mj = np.where(up, j0, j0 + 1)

    def idx(ii, jj):
        return np.clip(ii + o, 0, L - 1), np.clip(jj + o, 0, L - 1)

    p00 = idx(i0, j0)
    pm = idx(mi, mj)
    p11 = idx(i0 + 1, j0 + 1)
    out = []
    for f in fields:
        v = f[p00] * w00 + f[pm] * wmid + f[p11] * w11
        out.append(v.reshape(size, ss, size, ss).mean(axis=(1, 3)))
    return out


def crystal_maps(res, size, fill=0.47, cnorm=None):
    """coverage, normalised crystal mass, normalised attachment time on a square tile."""
    a = res['a']
    c = res['c']
    att = res['att'].astype(np.float64)
    r = max(res['radius'], 1)
    half = (r + 1.0) / (2 * fill)                       # tile half-width in lattice units: radius at 2*fill
    cmass = _fill_outside(c, a)
    tnorm = att / max(res['steps'], 1)
    tt = _fill_outside(np.where(a == 1, tnorm, 1.0), a)
    tt = np.where((a == 0) & (tt == 0), 1.0, tt)
    cov, m, t = resample([a.astype(np.float64), cmass, tt], a, half, size)
    if cnorm is None:
        inside = c[a == 1]
        cnorm = np.percentile(inside, 99.5) if inside.size else 1.0
    m = np.clip(m / cnorm, 0, 1)
    return cov, m, np.clip(t, 0, 1), cnorm


def to_grey(res, size=400):
    """Contact-sheet rendering: crystal mass as grey (white = more mass), vapour faint outside."""
    cov, m, t, _ = crystal_maps(res, size)
    img = 0.08 + cov * (0.15 + 0.85 * m)
    return np.clip(img * 255, 0, 255).astype(np.uint8)
