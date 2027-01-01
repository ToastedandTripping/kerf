#!/bin/sh
# Records the whole job: a drawing and a picture, from the import window to the lines sent.
#
#   sh src-tauri/tests/whole_job/record.sh
#
#   requests.json  what the app asks the engine for      (wholeJob.test.tsx)
#   replies.json   what the engine answers               (whole_job_record_replies, gcode.rs)
#   job.gcode      the program the app makes of them     (wholeJob.test.tsx)
#
# It never writes over a recording. To record again, for a change that alters the job on
# purpose, delete the three files first, then read the difference before it is committed.
#
# The first recording is what later changes are judged against, so it is made only on the
# product code of BASE, before any of them is joined. Tests may differ from BASE.
set -eu
cd "$(dirname "$0")/../../.."
for name in requests.json replies.json job.gcode; do
  if [ -e "src-tauri/tests/whole_job/$name" ]; then
    echo "src-tauri/tests/whole_job/$name exists: delete all three first to record again" >&2
    exit 1
  fi
done
BASE=c4ef30ef2852d4e531e02f0acdb4aa31a030d021
ENGINE=src-tauri/src/commands/gcode.rs
product_part() { sed '/^mod golden_tests {/,$d'; }
if ! git cat-file -e HEAD:src-tauri/tests/whole_job/requests.json 2>/dev/null; then
  changed=$(git diff --name-only "$BASE" -- src src-tauri/src src-tauri/Cargo.toml \
    src-tauri/Cargo.lock package.json package-lock.json \
    ':(exclude)*/__tests__/*' ":(exclude)$ENGINE")
  if [ "$(git show "$BASE:$ENGINE" | product_part)" != "$(product_part <"$ENGINE")" ]; then
    changed="$changed $ENGINE"
  fi
  if [ -n "$changed" ]; then
    echo "The first recording is made on the product code of $BASE. Changed since:" $changed >&2
    exit 1
  fi
fi
TEST=src/lib/machine/__tests__/wholeJob.test.tsx
RECORD_WHOLE_JOB=requests npx vitest run --maxWorkers=1 "$TEST"
cargo test --manifest-path src-tauri/Cargo.toml --features sim whole_job_record_replies -- --ignored
RECORD_WHOLE_JOB=job npx vitest run --maxWorkers=1 "$TEST"
