#!/usr/bin/env bash
# End-to-end QA against a running API: uploads every fixture, waits for the worker, prints verdicts.
set -euo pipefail
API=${API:-http://localhost:4000}
cd "$(dirname "$0")/../test/fixtures"

# Poll instead of sleeping a fixed time: remote S3/DB (AWS, Neon) is much slower than local docker.
wait_for_queue() {
  for _ in $(seq 1 90); do
    local n
    n=$(curl -sf "$API/api/images?status=processing&limit=100" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8")).data.length)')
    [ "$n" = 0 ] && return 0
    sleep 2
  done
  echo "timed out waiting for processing to finish" >&2
  return 1
}

args=()
for f in valid-1.jpg valid-2.heic blurry-face.jpg low-resolution.jpg multiple-faces.jpg face-too-small.jpg no-face.jpg wrong-format.webp fake-image.png; do
  args+=(-F "files=@$f")
done
curl -sf "${args[@]}" "$API/api/images" > /dev/null
wait_for_queue
curl -sf -F files=@similar-to-valid-1.jpg "$API/api/images" > /dev/null # near-duplicate of an accepted photo
wait_for_queue
curl -sf "$API/api/images?limit=20" | node -e '
  const { data, meta } = JSON.parse(require("fs").readFileSync(0, "utf8"));
  for (const d of data) console.log(d.originalName.padEnd(24), d.status.padEnd(10), d.reasons.map((r) => r.message).join("; "));
  console.log(meta.counts);'
