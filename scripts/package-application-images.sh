#!/bin/bash
# Build the CPU and CUDA application images of the checked-out commit and package them.
#   out/runtime-image.tar.gz, .sha256, runtime-image-tag.txt   the CPU image, for installer/payload/apps
#   out/runtime-image-cuda.json                                the CUDA manifest, for installer/payload/apps
#   out/aias-apps-<commit>-cuda.tar.gz.partNN                  release assets, each under 2 GiB
# An MSI cabinet holds at most 2 GB, so the CUDA image (about 4.5 GB compressed) stays out of the MSI.
# Usage: scripts/package-application-images.sh <release tag, e.g. v0.4.0-dev.3> <out dir>
set -euo pipefail
release=$1 out=$2
cd "$(git rev-parse --show-toplevel)"
git diff --quiet HEAD || { echo "Commit first: the image tag names the commit." >&2; exit 1; }
commit=$(git rev-parse HEAD)
cpu="aias-apps:sha-$commit-cpu" cuda="aias-apps:sha-$commit"
docker build -f apps/Dockerfile --build-arg VARIANT=cpu -t "$cpu" .
docker build -f apps/Dockerfile --build-arg VARIANT=cuda -t "$cuda" .
mkdir -p "$out"
rm -f "$out/aias-apps-$commit-cuda.tar.gz.part"*
docker save "$cpu" | gzip -1 > "$out/runtime-image.tar.gz"
(cd "$out" && sha256sum runtime-image.tar.gz > runtime-image.sha256)
printf '%s\n' "$cpu" > "$out/runtime-image-tag.txt"
docker save "$cuda" | gzip -1 | split -b 1900M -d -a 2 - "$out/aias-apps-$commit-cuda.tar.gz.part"
python3 - "$out" "$cuda" "https://github.com/zyx1121/aias/releases/download/$release" "$commit" <<'PY'
import hashlib, json, pathlib, sys
out, image, base, commit = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
parts = []
for path in sorted(out.glob(f"aias-apps-{commit}-cuda.tar.gz.part*")):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    parts.append({"name": path.name, "size": path.stat().st_size, "sha256": digest.hexdigest()})
(out / "runtime-image-cuda.json").write_text(json.dumps({"image": image, "base": base, "parts": parts}, indent=2) + "\n")
PY
ls -l "$out"
