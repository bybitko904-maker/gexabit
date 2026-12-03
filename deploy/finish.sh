#!/usr/bin/env bash
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "нужен root"; exit 1; }

apt-get update -y
apt-get install -y nginx certbot python3-certbot-nginx ufw fail2ban curl rsync

if ! command -v node >/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

if ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

id -u gexa >/dev/null 2>&1 || useradd -r -m -d /opt/gexabit -s /usr/sbin/nologin gexa
mkdir -p /opt/gexabit/public /opt/gexabit/tools
chown -R gexa:gexa /opt/gexabit
chmod 700 /opt/gexabit

echo "→ залей код, затем: bash /opt/gexabit/deploy/finish.sh"