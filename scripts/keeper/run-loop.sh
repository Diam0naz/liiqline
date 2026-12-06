#!/usr/bin/env bash
# One keeper run: the watcher for RUN_MINUTES (restarted if it stops), and every
# 10 minutes create today's market and settle ended ones. Used by .github/workflows/keeper.yml.
set -u
run_minutes=${RUN_MINUTES:-330}
end=$((SECONDS + run_minutes * 60))
disagreed=0
watcher=""

start_watcher() {
  left=$(((end - SECONDS) / 60))
  [ "$left" -lt 1 ] && return
  WATCH_MINUTES=$left node --import tsx scripts/keeper/watch-touches.ts &
  watcher=$!
}

start_watcher
while [ $SECONDS -lt $end ]; do
  node --import tsx scripts/keeper/create-markets.ts || echo "::warning::creating a market failed; trying again in 10 minutes"
  node --import tsx scripts/keeper/resolve-markets.ts
  rc=$?
  if [ $rc -eq 2 ]; then disagreed=1; echo "::error::CoinGecko and Pyth disagree on a market; it was not settled"; fi
  if [ $rc -ne 0 ] && [ $rc -ne 2 ]; then echo "::warning::settling failed; trying again in 10 minutes"; fi
  # Check on the watcher every 10 s for 10 minutes; restart it if it stopped.
  for _ in $(seq 60); do
    [ $SECONDS -ge $end ] && break
    if [ -n "$watcher" ] && ! kill -0 "$watcher" 2>/dev/null; then
      wait "$watcher"; echo "::warning::the watcher stopped (exit $?); restarting it"
      start_watcher
    fi
    sleep 10
  done
done
[ -n "$watcher" ] && wait "$watcher"
exit $disagreed
