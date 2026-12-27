#!/bin/sh
set -eu
cd /opt/datapilot
install -m 644 deploy/datapilot-eval.service deploy/datapilot-eval.timer /etc/systemd/system/
systemctl daemon-reload
systemctl start datapilot-eval.service
systemctl enable --now datapilot-eval.timer
systemctl list-timers datapilot-eval.timer
cat /var/lib/datapilot-eval/latest.json
