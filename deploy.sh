#!/usr/bin/env bash
# Build dist/ and upload it to the Cloudflare Pages project "fog-window" (https://fog.liko.page).
# Needs a logged-in wrangler (`npx wrangler login`).
set -euo pipefail
cd "$(dirname "$0")"
./build.sh
npx wrangler pages deploy dist --project-name fog-window --branch main --commit-dirty=true
