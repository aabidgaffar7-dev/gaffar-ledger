# v15 burst detector: work in progress (Nov 30 2026, 7:10 PM CT)

State: v15 on v14.1 + Lab Nov 30 addendum items 1-2 (stale-price guard freshPrice, NO_CALLS ANTC/ANTO/AIL). 72 tests pass, deno check clean. Lab finished 7:34 PM, shipped no code.
(ledger.files index.ts/logic.ts version 15, logic_test.ts version 6). 71 tests pass (54 v14.1 + 17 burst), deno check clean. NOT deployed.

Rebuild from v14.1 if the base changes (e.g. the nightly Lab ships a new version):
  python3 -I v15-wip/patch/apply_logic.py <base logic.ts> <out logic.ts>      (logic_block.ts = the burst section appended)
  python3 -I v15-wip/patch/apply_index.py <base index.ts> /tmp/p1.ts && python3 -I v15-wip/patch/apply_index2.py /tmp/p1.ts <out index.ts>
  tests: base logic_test.ts + v15-wip/tests/burst_tests.tpl with __FX__ <- tests/fx.txt and __DCX__ <- tests/dcx_trim.txt
Done already: ledger.bursts table (migration ledger_bursts_v15); ledger.kv 'rh_account' existed before v14.1 used it.

Out-of-sample Nov 30 (oos/replay.ts on oos/nov30.json.gz, 74 names = candidates + signals + FMP gainers, live rules):
6 pings, 5 filled, -3.73R (HCAI 7:29a pre -1, BOXL 7:45a pre -1, APUS 8:40 no fill, GOSS 3:05p post -1.12, PWCM 3:20p post -1,
FCUV 3:42p post +0.39); with the 2-loss stop -2R, and that stop (7:46 AM) would have blocked every regular-session setup.
With the backtest: regular hours 19 trades +10.3R; pre-market 7 trades -0.25R; after-hours 5 trades -2.1R.
Decision: regular-session burst pings ON; pre-market/after-hours bursts LOG-ONLY (config burstPingPre/burstPingPost false).

Remaining: wait for the nightly Lab (LAB_NOTES 2026-11-30 run-log line or changelog lab-2026-11-30); re-check deployed version and
ledger.files; save file_history 'before v15 burst detector'; esbuild build (minifyWhitespace, esm) of both files; deploy (name ledger,
verify_jwt false) before 6:45 AM CT; verify md5 via get_edge_function and routes (/status, /dry runners, /dry xh at=2026-11-30T12:05Z,
/dry burst at=2026-11-30T14:45Z, /replay d=2026-11-27 t=DCX); rollback = redeploy v14.1 build if anything fails; save ledger.files
(index.ts/logic.ts 16, logic_test.ts 7), changelog 'v15', LAB_NOTES (docs/*.md, keep under ~15 KB), book/rules entries+exits,
commit to main and push main:claude/scanner-history, ntfy line.
