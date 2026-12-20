#!/bin/sh
# Nightly encrypted borg backup of postpal's state + label PDFs (labels.json, top-ups, orders, settings; buyer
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

# state lives in a docker volume the host user can't read: copied out whole (JSON files are written by rename)
rm -rf backup
mkdir -p backup
docker cp -q postpal:/data/labels backup/labels

cd backup
borg create --compression zstd ::{now:%Y-%m-%d} labels
borg prune --keep-daily 7 --keep-weekly 4 --keep-monthly 12
borg compact
cd ..
rm -rf backup
echo "backup ok $(date -Iseconds)"
