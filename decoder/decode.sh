#!/bin/sh
# decode.sh <input> <max seconds> <max wav bytes> <max address space>
# Writes 16 kHz mono s16 WAV to stdout; the decoder cannot write any file
# outside its small tmpfs. Status lines for the MCP server go to stderr with
# an "aias:" prefix. Exits 3 if the probed duration is over the limit. -t and
# -fs bound the output even when the container's duration is missing or
# wrong (the MCP server enforces the byte limit again), RLIMIT_AS bounds
# memory and RLIMIT_FSIZE any file written to the tmpfs.
set -u
in=$1 max=$2 fs=$3 as=$4
dur=$(prlimit --as="$as" -- ffprobe -v error -show_entries format=duration -of csv=p=0 "$in" 2>/dev/null)
echo "aias:duration=$dur" >&2
case "$dur" in
  ''|N/A) ;;
  *) if awk -v d="$dur" -v m="$max" 'BEGIN { exit !(d > m) }'; then exit 3; fi ;;
esac
exec prlimit --fsize="$fs" --as="$as" -- \
  ffmpeg -nostdin -loglevel error -i "$in" -t $((max + 1)) -fs "$fs" \
  -ac 1 -ar 16000 -c:a pcm_s16le -f wav pipe:1
