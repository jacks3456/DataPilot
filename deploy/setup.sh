set -eu
cd /opt/datapilot
id datapilot >/dev/null 2>&1 || useradd --system --home /opt/datapilot --shell /usr/sbin/nologin datapilot
cat >/etc/postgresql/16/main/conf.d/datapilot.conf <<'EOF'
shared_buffers = 32MB
max_connections = 20
work_mem = 1MB
maintenance_work_mem = 16MB
jit = off
EOF
systemctl restart postgresql@16-main
if ! sudo -u postgres psql -Atc "select datname from pg_database" | grep -qx datapilot; then
 sudo -u postgres createdb datapilot
 sudo -u postgres psql -Xq -v ON_ERROR_STOP=1 -d datapilot <db/01_demo.sql
fi
if ! test -f /etc/datapilot-db.env; then
 (umask 077; echo "READER_PASSWORD=$(openssl rand -hex 32)" > /etc/datapilot-db.env)
fi
set -a
. /etc/datapilot-db.env
set +a
sudo --preserve-env=READER_PASSWORD -u postgres psql -Xq -v ON_ERROR_STOP=1 -d datapilot <db/02_reader.sql
cat >/etc/nginx/sites-available/datapilot <<'EOF'
server {
 listen 127.0.0.1:8090;
 location /api/ {
  proxy_pass http://127.0.0.1:8000;
  proxy_buffering off;
  client_max_body_size 32k;
 }
 root /opt/datapilot/web;
 location / { try_files $uri $uri/ =404; }
}
EOF
ln -sf ../sites-available/datapilot /etc/nginx/sites-enabled/datapilot
if [ "$(readlink /etc/nginx/sites-enabled/default || true)" = /etc/nginx/sites-available/default ]; then unlink /etc/nginx/sites-enabled/default; fi
nginx -t
systemctl reload nginx
cat >/etc/systemd/system/datapilot-api.service <<'EOF'
[Unit]
After=network-online.target postgresql.service nginx.service
[Service]
User=datapilot
WorkingDirectory=/opt/datapilot
EnvironmentFile=/etc/datapilot-api.env
EnvironmentFile=/etc/datapilot-db.env
Environment=PGPORT=5432
ExecStart=/opt/datapilot/venv/bin/python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000 --workers 1
Restart=always
RestartSec=10
MemoryMax=340M
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now datapilot-api
