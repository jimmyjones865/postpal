#!/bin/sh
# Nightly encrypted borg backup of postpal's state + label PDFs (postpal.db, top-ups, orders, settings; buyer
# addresses) to the Hetzner Storage Box. Passphrase in .backup.env (not .env: that one goes into the container);
# repokey = passphrase alone restores.
set -eu
umask 077
cd "$(dirname "$0")"
. ./.backup.env
export BORG_PASSPHRASE

export BORG_REPO="ssh://$HETZNER_USER@$HETZNER_URL:23/./postpal"
export BORG_REMOTE_PATH=borg-1.4
export BORG_RSH='ssh -o BatchMode=yes'

# container down (deploy, crash) → no DB in tonight's archive, the rest still goes
docker exec postpal sh -c "rm -f /data/labels/snapshot.db && node -e \"new (require('node:sqlite').DatabaseSync)('/data/labels/postpal.db', { readOnly: true }).exec(\\\"VACUUM INTO '/data/labels/snapshot.db'\\\")\"" ||
  echo "backup: DB snapshot failed $(date -Iseconds)"

# state lives in a docker volume the host user can't read: copied out whole (JSON files are written by rename)
rm -rf backup
mkdir -p backup
docker cp -q postpal:/data/labels backup/labels

docker exec postpal rm -f /data/labels/snapshot.db || true
rm -f backup/labels/postpal.db*
[ ! -f backup/labels/snapshot.db ] || mv backup/labels/snapshot.db backup/labels/postpal.db

cd backup
borg create --compression zstd ::{now:%Y-%m-%d} labels
borg prune --keep-daily 7 --keep-weekly 4 --keep-monthly 12
borg compact
cd ..
rm -rf backup
echo "backup ok $(date -Iseconds)"
