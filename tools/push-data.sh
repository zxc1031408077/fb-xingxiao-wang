#!/usr/bin/env bash
# 把 out/*.enc（加密結果）推到 data 分支。main 分支不放任何結果。
# 不下載 data 分支的檔案內容（只拿目錄結構），直接在最新一版上加新檔案，所以很快。
set -euo pipefail
shopt -s nullglob
files=(out/*.enc)
[ ${#files[@]} -eq 0 ] && exit 0
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git config remote.origin.promisor true
git config remote.origin.partialclonefilter blob:none
export GIT_INDEX_FILE="$(mktemp -u)"
for i in 1 2 3 4 5 6 7 8 9 10; do
  rm -f "$GIT_INDEX_FILE"
  if git fetch -q --depth=1 --filter=blob:none origin data 2>/dev/null; then
    base=$(git rev-parse FETCH_HEAD); git read-tree "$base"; parent=(-p "$base")
  else
    git read-tree --empty; parent=()
  fi
  for f in "${files[@]}"; do
    b=$(git hash-object -w "$f")
    git update-index --add --cacheinfo "100644,$b,r/${GITHUB_RUN_ID}-$(basename "$f")"
  done
  tree=$(git write-tree --missing-ok)
  c=$(git commit-tree "$tree" "${parent[@]}" -m "encrypted result")
  git push -q origin "$c:refs/heads/data" && exit 0
  sleep $((RANDOM % 8 + 2))
done
exit 1
