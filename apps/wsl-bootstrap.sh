#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v dockerd >/dev/null; then
  apt-get update -q
  apt-get install -y -q docker.io ca-certificates
fi
systemctl enable --now docker
docker info --format '{{.ServerVersion}}'
