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
echo "dist/ ready: $(du -sh dist | cut -f1)"
