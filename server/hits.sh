#!/usr/bin/env bash
# The visit counts from fog-api, summed up on the server: ./server/hits.sh [days=7]
set -euo pipefail
ssh root@104.223.27.163 "cd /home/work/fog-api && /opt/node/bin/node hits.mjs ${1:-7}"
