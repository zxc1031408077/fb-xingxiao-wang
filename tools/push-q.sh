#!/usr/bin/env bash
# 把 out/queue.enc、out/done.txt 放到 data 分支的 q/ 下（覆蓋），不下載其他檔案內容。
set -euo pipefail
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git config remote.origin.promisor true
git config remote.origin.partialclonefilter blob:none
export GIT_INDEX_FILE="$(mktemp -u)"
for i in 1 2 3 4 5 6 7 8 9 10; do
  rm -f "$GIT_INDEX_FILE"
  git fetch -q --depth=1 --filter=blob:none origin data
  base=$(git rev-parse FETCH_HEAD); git read-tree "$base"
  n=0
  for f in queue.enc done.txt; do
    [ -f "out/$f" ] || continue
    b=$(git hash-object -w "out/$f"); git update-index --add --cacheinfo "100644,$b,q/$f"; n=$((n+1))
  done
  [ $n -eq 0 ] && exit 0
  tree=$(git write-tree --missing-ok)
  [ "$tree" = "$(git rev-parse "$base^{tree}")" ] && exit 0
  c=$(git commit-tree "$tree" -p "$base" -m "queue update")
  git push -q origin "$c:refs/heads/data" && exit 0
  sleep $((RANDOM % 8 + 2))
done
exit 1
