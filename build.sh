#!/usr/bin/env bash
# Cloudflare Pages build: copy only what the browser needs into dist/ (output directory).
# The offline bake scripts and the full-size source photo are not deployed.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf dist
mkdir -p dist/assets/photo dist/assets/crystals dist/assets/views
cp index.html _headers dist/
cp -R src dist/
cp assets/views/*.webp assets/views/views.json assets/views/LICENSE.txt dist/assets/views/
cp assets/crystals/atlas.png assets/crystals/manifest.json dist/assets/crystals/
cp assets/photo/outside_3840.webp assets/photo/outside_2560.webp assets/photo/outside_1600.webp assets/photo/outside_640.jpg \
   assets/photo/aux_960.png assets/photo/photo.json assets/photo/LICENSE.txt dist/assets/photo/
# the fireplace (fire/): page, modules and baked hearth textures
mkdir -p dist/fire
cp -R fire/index.html fire/src fire/assets dist/fire/
cp LICENSE dist/
# every deploy loads one consistent set of modules: stamp each module URL with this build's version,
# so a browser (or a CDN that caches longer than _headers asks) can never mix old and new files
V=$(date +%s)
perl -pi -e "s/((?:from|import)\s*\(?\s*'[^']+\.js)'/\$1?v=$V'/g" dist/src/*.js dist/fire/src/*.js
# The pages' revalidate-then-start loader is only for local editing (python -m http.server sends no
# Cache-Control). Deployed, URLs are versioned, so start at once and fetch every module in parallel
# (modulepreload) instead of one import level after another.
python3 - "$V" dist/index.html dist/fire/index.html <<'PY'
import re, sys
v = sys.argv[1]
for path in sys.argv[2:]:
    s = open(path).read()
    m = re.search(r"<script>\s*// python -m http\.server.*?</script>", s, re.S)
    files = re.findall(r"'([^']+)'", re.search(r"var files = \[(.*?)\]", m.group(0)).group(1))
    pre = '' if path.endswith('fire/index.html') else 'src/'
    links = ''.join(f'<link rel="modulepreload" href="{pre}{f}.js?v={v}">\n' for f in files)
    s = s[:m.start()] + f'<script type="module" src="src/main.js?v={v}"></script>' + s[m.end():]
    if pre:   # the window also needs these before it can show anything
        links += ''.join(f'<link rel="preload" href="{u}" as="fetch" crossorigin>\n' for u in
                         ['assets/views/views.json', 'assets/crystals/manifest.json', 'assets/crystals/atlas.png'])
    s = s.replace('</head>', links + '</head>', 1)
    open(path, 'w').write(s)
PY
echo "dist/ ready: $(du -sh dist | cut -f1)"
