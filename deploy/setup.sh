#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 server (Oracle Cloud's free Ampere VM, or any other), then start Hisaab.
# Run from the repo:  sudo bash deploy/setup.sh hisaab.example.com
# Safe to run again: it keeps deploy/.env (the secrets) and only rebuilds and restarts.
set -euo pipefail
host="${1:?usage: sudo bash deploy/setup.sh <domain>}"
here="$(cd "$(dirname "$0")" && pwd)"

if ! command -v docker >/dev/null; then
  apt-get update
  apt-get install -y docker.io docker-compose-v2
  systemctl enable --now docker
fi

# Oracle's Ubuntu images reject everything but SSH in iptables (on top of the cloud's own security list)
if iptables -C INPUT -j REJECT --reject-with icmp-host-prohibited 2>/dev/null; then
  for port in 80 443; do
    iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || iptables -I INPUT 5 -p tcp --dport "$port" -j ACCEPT
  done
  iptables -C INPUT -p udp --dport 443 -j ACCEPT 2>/dev/null || iptables -I INPUT 5 -p udp --dport 443 -j ACCEPT
  command -v netfilter-persistent >/dev/null && netfilter-persistent save
fi

# a little swap, so building the image never runs out of memory on a small machine
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if [ ! -f "$here/.env" ]; then
  umask 077
  printf 'HISAAB_HOST=%s\nPOSTGRES_PASSWORD=%s\nHISAAB_SECRET=%s\n' "$host" "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > "$here/.env"
fi
sed -i "s/^HISAAB_HOST=.*/HISAAB_HOST=$host/" "$here/.env"

cd "$here"
docker compose up -d --build
docker compose ps
echo "Hisaab is starting at https://$host (the certificate can take a minute on the first start)"
