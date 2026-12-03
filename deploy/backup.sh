#!/usr/bin/env bash
set -euo pipefail
D=/opt/gexabit-backups
mkdir -p "$D"
cp /opt/gexabit/db.json "$D/db-$(date +%F-%H%M).json"
find "$D" -name 'db-*.json' -mtime +14 -delete