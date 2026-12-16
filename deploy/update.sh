#!/usr/bin/env bash
# Update a running server to this repo's newest commit, in one command, from your own computer:
#   bash deploy/update.sh ubuntu@fold.example.com        (SSH_KEY=~/.ssh/key picks the key)
# It sends the committed code (never uncommitted changes or deploy/.env), backs the database up first, keeps the
# secrets (deploy/.env) and the data (Docker volumes), then rebuilds and restarts. The code it replaced stays in
# ~/fold.old on the server: to go back, swap the folders and run `sudo docker compose up -d --build` in deploy/.
set -euo pipefail
target="${1:?usage: bash deploy/update.sh user@host}"
ssh_opts=(-o BatchMode=yes)
if [ -n "${SSH_KEY:-}" ]; then ssh_opts+=(-i "$SSH_KEY"); fi

cd "$(dirname "$0")/.."
rev="$(git rev-parse --short HEAD)"
if [ -n "$(git status --porcelain)" ]; then
  echo "note: uncommitted changes stay here; only commit $rev is sent"
fi

echo "sending $rev to $target"
git archive --format=tar HEAD | ssh "${ssh_opts[@]}" "$target" 'rm -rf ~/fold.new && mkdir ~/fold.new && tar -x -C ~/fold.new'

# the steps below go over as one string, not on stdin: a command that reads stdin (docker compose exec) would eat them
ssh "${ssh_opts[@]}" "$target" "REV=$rev bash -c $(printf '%q' "$(cat <<'REMOTE'
set -euo pipefail
cd ~
test -f fold/deploy/.env || { echo "no ~/fold/deploy/.env: run deploy/setup.sh once first"; exit 1; }
sudo cp -p fold/deploy/.env fold.new/deploy/.env
echo "$REV" > fold.new/REVISION

echo "backing up the database"
(cd fold/deploy && sudo docker compose exec -T -w /hisaab/server app python -m app.backup </dev/null) \
  || echo "no backup made (the app was not running)"

sudo rm -rf fold.old
mv fold fold.old
mv fold.new fold
cd fold/deploy
echo "building and restarting (a few minutes on a small server)"
sudo docker compose up -d --build
# Caddy reads ./Caddyfile through a mount made when it started, which still points into fold.old
sudo docker compose up -d --force-recreate --no-deps caddy

app="$(sudo docker compose ps -q app)"
for _ in $(seq 1 60); do
  state="$(sudo docker inspect -f '{{.State.Health.Status}}' "$app")"
  if [ "$state" = healthy ]; then
    sudo docker image prune -f >/dev/null
    echo "Fold is updated to $REV"
    exit 0
  fi
  sleep 2
done
echo "the app is not healthy after 2 minutes: sudo docker compose logs app (the old code is in ~/fold.old)"
exit 1
REMOTE
)")"
