# The Gaffar Ledger: scanner

Aabid's always-on stock scanner. While the market is open it watches his Robinhood positions and the day's biggest movers (low-priced "runners", pre-market and after-hours movers, and sudden bursts). It applies his trading rules and sends him phone pings through ntfy: setups with entry, stop and size, triggers, and sell or stop alerts on what he holds. A nightly Lab replays and grades the pings to improve the rules (its notes live in the Ledger database, not in this repo).

## How it runs

- Supabase project `peeivzvkroauhuudwmkc`, edge function **`ledger`** (verify_jwt off; each route checks its own key).
  - `scanner/index.ts`: routes, cron handlers and all I/O (database, Robinhood, news feeds, ntfy).
  - `scanner/logic.ts`: the pure rules. No I/O, unit tested.

> **Note:** since v14.1 (Nov 29) his brokerage account number lives only in `ledger.kv` (`rh_account`, read at runtime and masked from logs), so `scanner/index.ts` is in this repo. Never put the number in code, commits or issues.
- pg_cron calls it: **`ledger-scan`** every minute (`POST /scan`) and **`ledger-fast`** every 15 seconds (`POST /fast`), plus a daily `ledger-cron-cleanup`.
- Its state lives in tables in schema **`ledger`**: `kv` (config and day state), `signals` (every ping), `runs`, `seen`, `candidates`, `bursts` (v15: every burst the detector saw), `notices`, `lab_replays`, `files` and `file_history` (copies of this code), `changelog`.
- Secrets are read at runtime from Supabase Vault (`ledger_key`, `ledger_setup_key`) and `ledger.kv` (Robinhood tokens, ntfy topic). They are never in this repo.

## Endpoints

These four need the setup key from Vault (`ledger_setup_key`) as `?k=`. The cron routes `/scan` and `/fast` need the cron key (`ledger_key`) in the `x-ledger-key` header instead.

| Endpoint | What it does |
| --- | --- |
| `GET /status?k=[&refresh=1]` | Health: Robinhood connection and token expiry, market session, account, config, recent runs and signals |
| `GET /dry?k=[&pm=1\|&runners=1\|&xh=1\|&burst=1[&at=ISO time]]` | Today's setups, the pre-market list, the runner universe, (v14) the extended-hours pings, or (v15) the burst scan with every row's verdict, as they would read at a given time, without pinging |
| `GET /replay?k=&d=YYYY-MM-DD&t=A,B[&v=...]` | Replays tickers on a past day's 1-minute bars with the live rules or up to 6 rule variants |
| `GET /grade?k=&d=YYYY-MM-DD[&bursts=1][&write=1]` | Scores every setup and burst ping of a day; `write=1` saves the outcome and R to `ledger.signals`. With `bursts=1` (v15) it scores every logged burst in `ledger.bursts`, pinged or not, from its plan |

Also: `GET /connect?k=` and `/callback` (Robinhood sign-in) and `POST /test?k=` (sends a test ping).

## Test

```sh
cd scanner_tests
deno test logic_test.ts          # unit tests for logic.ts
deno check ../scanner/index.ts   # type check
```

In a Claude Code cloud session: `npm install --prefix /tmp/denoinst deno`, then run `/tmp/denoinst/node_modules/.bin/deno` with `DENO_CERT=$HOME/.ccr/ca-bundle.crt`.

## Deploy

Supabase `deploy_edge_function`: project `peeivzvkroauhuudwmkc`, name `ledger`, entrypoint `index.ts`, verify_jwt **false**, with **both** files (`scanner/index.ts` and `scanner/logic.ts`, side by side, since index.ts imports `./logic.ts`). Then confirm `list_edge_functions` shows the new version.

Since v14 the deployed copies are an esbuild build of these sources (whitespace minified, types stripped) to keep the deploy small. Test and type-check the sources here, then build and deploy.

## Safety rules

- The scanner calls only read-only Robinhood tools (positions, portfolio, quotes, scans; historicals and fundamentals for `/replay`). It never places, changes or cancels orders and never moves money.
- Aabid makes every trade himself. Pings are suggestions.
- His risk rules (risk per trade, position caps, daily buy and loss limits) never change without him.
- No secrets in code, commits or issues.

## Change process

1. Back up the live files to `ledger.file_history` (note `before vN ...`).
2. Build, then run the tests and the type check.
3. Deploy both files and confirm the new function version.
4. Save the new copies to `ledger.files` (version = function version).
5. Add a `ledger.changelog` row for the version.
6. Commit here as `vN: <summary>`, tag `vN`, push.

To undo a version, redeploy `scanner/index.ts` and `scanner/logic.ts` from the previous tag, then log it the same way.
