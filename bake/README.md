# Offline snow-crystal bake

Grows the landed snow crystals with the Gravner–Griffeath model and packs them into
`assets/crystals/atlas.png` (+ `manifest.json`), which the page loads. Nothing in this folder
is shipped to the browser.

Model: J. Gravner, D. Griffeath, "Modeling snow crystal growth II: A mesoscopic lattice map
with plausible dynamics", Physica D 237 (2008), Section 5, steps (1)–(5). Implemented in
`gg.py` (numba, CPU), deterministic (σ = 0) unless a figure needs the appendix's
"vapour increase" variant. Total mass is conserved exactly without noise (checked).

## Rerun

```sh
cd bake
python3 -m venv .venv && .venv/bin/pip install numpy numba pillow
NUMBA_NUM_THREADS=2 .venv/bin/python run.py check          # reproduce paper figures, out/check/
GG_L=301 NUMBA_NUM_THREADS=2 .venv/bin/python run.py pool  # candidate pool, out/pool/
.venv/bin/python export.py                                 # pack the chosen 12 into assets/crystals/
```

`run.py` runs up to 6 crystals in parallel processes. `out/` (raw `.npz` + previews) is scratch.

## Correctness check (L = 601)

| figure | ρ β α θ κ μ γ | steps | time | matches paper? |
|---|---|---|---|---|
| 13 left, simple star | .65 1.75 .2 .026 .15 .015 .0001 | 15000 | 29 s | yes |
| 13 right, plate with dendrite ends | .38 1.06 .35 .112 .001 .14 **.00006** | 20000 | 23 s | yes, with γ from the text |
| 2 bottom right, stellar dendrite | .64 1.6 .21 .0205 .07 .015 .00005 | 5000 (to radius 192) | 10 s | plausibly (fern-like stellar dendrite) |
| 11, κ series | .635 1.6 .4 .025 .005 .015 .0005 | 4000 | 8 s | plausibly |

The appendix lists γ = .0006 for Fig. 13r; that grows a blocky broad-armed crystal. The text
of Section 6 gives γ = .00006, which reproduces the figure (central hexagonal plate, plate
segments, dendritic ends), so the appendix value is a typo.

## Pool (L = 301, stop at radius ≈ 93 cells; 256² tiles)

Chosen 12 (see `pool_contact_sheet.png`; crystal mass as grey, white = more mass):
13r plate with dendrite ends, 14r ribbed plate, 2br stellar dendrite, 2tr sectored plate
(with vapour increase 2e-5/step), 15bl sectored dendrite (vapour −40 % at step 4000),
15br rimmed plate (−40 % at 7500), β = 2.6 broad branches, ρ = .45 sectored, μ = .09 stellar
plate, κ = .0025 fern, β = 2.7 sectored plate, Fig. 17 stellar. Parameters are in `run.py`.

Each grows in 2–15 s (a full pool of 18 candidates took about 40 s on this Mac with 6 processes).

## Output

`assets/crystals/atlas.png`: 1024 × 768 RGB, 4 × 3 tiles of 256², 471 KB.
R = ice coverage (3×3 supersampled from the hex lattice by barycentric interpolation over the
lattice triangles), G = crystal mass c / 99.5th percentile, B = attachment time / total steps
(the page melts the last-attached cells first).
