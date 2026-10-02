#!/usr/bin/env bash
# Provision the dedicated AIAS distro without restarting other WSL distros.
set -euo pipefail
SRC="${1:?usage: bootstrap.sh <app dir>}"
DEST=/opt/aias
export DEBIAN_FRONTEND=noninteractive
step() { printf '\n==> %s\n' "$*"; }

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  step "Installing Docker"
  apt-get update -q
  apt-get install -y -q docker.io docker-compose-v2 docker-buildx curl gpg ca-certificates
fi
if ! docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q nvidia; then
  step "Installing the NVIDIA container toolkit"
  keyring=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
  curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | gpg --dearmor --yes -o "$keyring"
  curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
    | sed "s#deb https://#deb [signed-by=$keyring] https://#g" > /etc/apt/sources.list.d/nvidia-container-toolkit.list
  apt-get update -q
  apt-get install -y -q nvidia-container-toolkit
  nvidia-ctk runtime configure --runtime=docker
  systemctl restart docker
fi
systemctl enable --now docker

step "Checking for active AIAS work before upgrade"
if curl -fsS http://127.0.0.1:11400/health >/dev/null 2>&1; then
  python3 - <<'PY'
import json, urllib.request
body=json.dumps({'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'status','arguments':{}}}).encode()
req=urllib.request.Request('http://127.0.0.1:11400/mcp',body,{'Content-Type':'application/json','Accept':'application/json, text/event-stream'})
reply=json.load(urllib.request.urlopen(req,timeout=10))
result=reply.get('result',{})
if result.get('isError'): raise SystemExit('Cannot inspect AIAS status. Finish current work before upgrading.')
status=json.loads(result['content'][0]['text'])
jobs=status.get('jobs',[])
if isinstance(jobs,dict): jobs=list(jobs.values())
if any(j.get('state',j.get('status')) in ('running','queued') for j in jobs): raise SystemExit('AIAS has running jobs. Wait for them before upgrading.')
if any(d.get('active_requests',0)>0 for d in status.get('deployments',[])): raise SystemExit('AIAS is serving requests. Wait for them before upgrading.')
PY
fi

step "Loading the packaged Go service and Next.js web app"
if [[ ! -f "$SRC/server-image.tar.gz" ]]; then echo 'The packaged server image is missing.' >&2; exit 1; fi
(cd "$SRC" && sha256sum -c server-image.sha256)
docker load -i "$SRC/server-image.tar.gz"
image_tag=''
if [[ -f "$SRC/server-image-tag.txt" ]]; then
  image_tag=$(tr -d '\r\n' < "$SRC/server-image-tag.txt")
  if [[ ! "$image_tag" =~ ^aias-server:sha-[a-f0-9]{40}$ ]]; then echo 'Invalid packaged image tag.' >&2; exit 1; fi
  docker image inspect "$image_tag" >/dev/null
fi
if [[ -f "$DEST/compose.yaml" ]]; then
  backup="/opt/aias.backup-$(date -u +%Y%m%dT%H%M%SZ)"
  cp -a "$DEST" "$backup"
  docker compose -f "$DEST/compose.yaml" stop
  # compose run instances are not stopped by compose stop.
  while read -r container; do
    [[ -z "$container" ]] || docker stop "$container" >/dev/null
  done < <(docker ps -q --filter label=com.docker.compose.project=aias --filter label=com.docker.compose.oneoff=True)
fi
install -d "$DEST/host"
cp "$SRC/wsl/compose.yaml" "$DEST/compose.yaml"
for worker in decoder nemo audio image; do
  install -d "$DEST/$worker"
  cp -a "$SRC/$worker/." "$DEST/$worker/"
done
# Preserve the node's domain and existing durable model/cache volumes.
if [[ -n "$image_tag" ]]; then
  touch "$DEST/.env"
  sed -i '/^AIAS_IMAGE=/d' "$DEST/.env"
  printf 'AIAS_IMAGE=%s\n' "$image_tag" >> "$DEST/.env"
fi
compose=(docker compose -f "$DEST/compose.yaml")
step "Building the isolated decoder and starting AIAS"
"${compose[@]}" build decoder
"${compose[@]}" up -d --no-build mcp
"${compose[@]}" exec -T mcp nvidia-smi -L
for _ in $(seq 1 45); do
  if curl -fsS http://127.0.0.1:11400/health | grep -q '"backend":"go"'; then
    echo 'AIAS is ready at http://127.0.0.1:11400. Model runtimes download on demand.'
    exit 0
  fi
  sleep 2
done
"${compose[@]}" logs --tail 50 mcp >&2
exit 1
