#!/usr/bin/env bash
# Ship fog-api (the sign-in and window store behind https://fog-api.liko.page) to the server.
# It runs as the systemd service fog-api (user work) on 127.0.0.1:8790; the Cloudflare tunnel on the
# server routes the hostname to it. First run: also creates /home/work/fog-api/.env with a fresh
# FOG_SECRET (generated on the server, never printed) and the unit file.
set -euo pipefail
cd "$(dirname "$0")"
HOST=root@104.223.27.163
DIR=/home/work/fog-api
CLIENT_ID=255954520566-29hsc7mr48n735620v3kjjgjtv91iq9m.apps.googleusercontent.com

ssh "$HOST" "mkdir -p $DIR /home/work/fog-data"
rsync -a index.js google.js hits.mjs "$HOST:$DIR/"
ssh "$HOST" bash -s <<EOF
set -e
if [ ! -f $DIR/.env ]; then
  umask 077
  { echo GOOGLE_CLIENT_ID=$CLIENT_ID
    echo FOG_SECRET=\$(openssl rand -hex 32)
    echo FOG_DATA=/home/work/fog-data
    echo PORT=8790
    echo FOG_ORIGINS=https://fog.liko.page; } > $DIR/.env
fi
chown -R work:work $DIR /home/work/fog-data
chmod 700 /home/work/fog-data
cat > /etc/systemd/system/fog-api.service <<'UNIT'
[Unit]
Description=fog-api: Google sign-in and kept windows for fog.liko.page
After=network-online.target

[Service]
User=work
WorkingDirectory=$DIR
EnvironmentFile=$DIR/.env
ExecStart=/opt/node/bin/node --no-warnings index.js
Restart=always
RestartSec=2
MemoryMax=256M
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/home/work/fog-data
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --quiet fog-api
systemctl restart fog-api
sleep 1
systemctl is-active fog-api
curl -fsS http://127.0.0.1:8790/health
EOF
