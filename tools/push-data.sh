#!/usr/bin/env bash
# 把 out/*.enc（加密結果）推到 data 分支。main 分支不放任何結果。
set -euo pipefail
shopt -s nullglob
files=(out/*.enc)
[ ${#files[@]} -eq 0 ] && exit 0
tmp=$(mktemp -d)
cp "${files[@]}" "$tmp"/
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
for i in 1 2 3 4 5 6 7 8 9 10; do
  if git fetch -q origin data 2>/dev/null; then git checkout -q -B data origin/data; else git checkout -q --orphan data; git rm -rq --cached . || true; fi
  git clean -fdxq -e out
  mkdir -p r
  for f in "$tmp"/*.enc; do cp "$f" "r/${GITHUB_RUN_ID}-$(basename "$f")"; done
  git add r
  git commit -qm "encrypted result" || exit 0
  git push -q origin data && exit 0
  sleep $((RANDOM % 8 + 2))
done
exit 1
