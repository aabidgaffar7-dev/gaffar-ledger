
// ---------- v15 burst detector ----------
import { BURST_DEFAULTS, burstArmed, burstCfgOf, burstCheck, burstDedupe, burstDue, burstEvery, burstExit, burstGate, burstLogDue, burstNote, burstOn, burstPing, burstPlan, burstQuotes, burstScan, burstSession, burstSplit, freshPrice, gradeBurst, haltMs, rnd, scanTotal, toBurstRow, toBurstRows, uniqRows, type BurstRow } from "../scanner/logic.ts";

// Scanner-like rows built from the research's Robinhood 1-minute bars at each backtest signal minute (volumes x1.5: scanner volume
// runs 1.3-2.4x the minute bars; float assumed 5M): [ticker, day, CT minutes, c1, c6, hi6, lo6, v5, v35, $ traded 5m, day change].
const FX: [string, string, number, number, number, number, number, number, number, number, number | null][] = __FX__;
const brow = (o: Partial<BurstRow>): BurstRow => ({ t: "XYZ", name: "", p: null, chg: 0.5, rv: null, vwap: null, hi: null, lo: null, spr: 0.01, atr: 0.02, pl: null, float: 5e6, status: "Regular", haltEnd: 0, c1: null, c6: null, hi6: null, lo6: null, v5: null, v35: null, dollars5: null, ...o });
const fxRow = (f: typeof FX[number]) => brow({ t: f[0], p: f[3], chg: f[10], c1: f[3], c6: f[4], hi6: f[5], lo6: f[6], v5: f[7], v35: f[8], dollars5: f[9] });
const closeOf = (d: string) => d === "2026-11-27" ? 720 : 900;
const sessAt = (d: string, m: number) => m < 510 ? "pre" as const : m < closeOf(d) ? "reg" as const : "post" as const;
const dcxRow = () => fxRow(FX.find((f) => f[0] === "DCX")!);
// DCX on Nov 27 from 8:30 AM CT: [minute after 8:30, open, high, low, close, volume]; the gaps are halts.
const DCX: number[][] = __DCX__;
const dcxBars = (): Bar[] => DCX.map(([m, o, h, l, c, v]) => ({ at: Date.parse("2026-11-27T14:30:00Z") + m * 60000, o, h, l, c, v, s: "reg" }));

Deno.test("burstScan: one preview_scan exactly as spec section 3; a band replaces only the Last filter", () => {
  const q = burstScan();
  assertEquals(q.filters, [
    { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
    { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: ["0.5", "30"] },
    { expression: 'close(candleCount=1, candlePeriod="1m", session="all") >= 1.10 * close(candleCount=6, candlePeriod="1m", session="all")', predicate: "=", values: ["True"], display_title: "Up 10%+ in 5m" },
    { expression: 'turnover(candleCount=5, candlePeriod="1m", session="all")', predicate: ">=", values: ["300000"], display_title: "$ traded 5m" },
  ]);
  assertEquals(q.columns.map((c) => `${c.display_name}: ${c.expression}`), [
    'c1: close(candleCount=1, candlePeriod="1m", session="all")', 'c6: close(candleCount=6, candlePeriod="1m", session="all")',
    'hi6: high(candleCount=6, candlePeriod="1m", session="all")', 'lo6: low(candleCount=6, candlePeriod="1m", session="all")',
    'v5: volume(candleCount=5, candlePeriod="1m", session="all")', 'v35: volume(candleCount=35, candlePeriod="1m", session="all")',
    "Float: fundamental.sharesFloat", "Spread $: quote.spread", 'ATR (14, 5m): atr(candleCount=14, candlePeriod="5m")', "Status: tradingStatus", "Halt end: haltEndTime"]);
  const b = burstScan(BURST_DEFAULTS, [0.5, 2.31]);
  assertEquals(b.filters[1].values, ["0.5", "2.31"]);
  assertEquals([b.filters[0], ...b.filters.slice(2), b.columns], [q.filters[0], ...q.filters.slice(2), q.columns], "only the Last filter changes");
  assertEquals(burstScan({ ...BURST_DEFAULTS, burstScanPct: 0.125, burstWindow: 4 }).filters[2].expression, 'close(candleCount=1, candlePeriod="1m", session="all") >= 1.125 * close(candleCount=5, candlePeriod="1m", session="all")');
});

Deno.test("toBurstRow: scanner columns to numbers, empty strings to null (XCBE on Sunday)", () => {
  const res = { data: { result: { total_items: 1, results: [{ ticker: "XCBE", columns: { "$ traded 5m": "1.53968609e+06", "% Change": "", "ATR (14, 5m)": "", Float: "1.6875e+07", "Halt end": "0", Last: "11.09", Name: "X3 Acquisition Corp Ltd", "Spread $": "0.04", Status: "Regular", Symbol: "XCBE", Volume: "0", c1: "11.09", c6: "10.03", hi6: "11.09", lo6: "10.03", v35: "411892", v5: "152901" } }] } } };
  const [x] = toBurstRows(res);
  assertEquals([x.t, x.p, x.chg, x.c1, x.c6, x.hi6, x.lo6, x.v5, x.v35, x.dollars5, x.float, x.spr, x.atr, x.status, x.haltEnd], ["XCBE", 11.09, null, 11.09, 10.03, 11.09, 10.03, 152901, 411892, 1539686.09, 16875000, 0.04, null, "Regular", 0]);
  assertEquals(scanTotal(res), 1);
  const y = toBurstRow({ ticker: "abc", columns: { c1: "", v5: "x", "$ traded 4m": "500000" } });
  assertEquals([y.t, y.c1, y.v5, y.dollars5], ["ABC", null, null, 500000]);
  assertEquals(toBurstRows({}), []);
});

Deno.test("burstCheck: the backtest's big movers qualify at their signal minutes (research 1-minute bars)", () => {
  const movers = FX.filter((f) => f[0] !== "POM");
  assertEquals(movers.length, 10);
  for (const f of movers) {
    const k = burstCheck(fxRow(f), BURST_DEFAULTS, sessAt(f[1], f[2]), f[2], closeOf(f[1]), Date.parse(f[1] + "T20:00:00Z"));
    assertEquals([f[0], k.ok, k.why], [f[0], true, ""]);
  }
  assertEquals(movers.map((f) => sessAt(f[1], f[2])).join(","), "reg,reg,reg,reg,post,reg,reg,pre,reg,reg", "pre-market UFG and after-hours SVRE included");
  const k = burstCheck(dcxRow(), BURST_DEFAULTS, "reg", 520, 720, Date.parse("2026-11-27T14:41:00Z"));
  assertEquals([Math.round(k.pct! * 1000) / 1000, Math.round(k.volX!), k.dollars, k.base], [0.167, 36, 2380531, 0.5875]);
  const spec = brow({ t: "DCX", p: 0.75, c1: 0.7468, c6: 0.6399, hi6: 0.764, lo6: 0.5875, v5: 1.4e6, v35: 1.8e6, dollars5: 1.6e6 });
  assert(burstCheck(spec, BURST_DEFAULTS, "reg", 520, 900, 0).ok, "the spec's DCX-like row");
});

Deno.test("burstCheck: each rule fails with its own why", () => {
  const ok = brow({ t: "OKAY", p: 2.3, c1: 2.3, c6: 1.9, hi6: 2.35, lo6: 1.85, v5: 1.5e6, v35: 1.8e6, dollars5: 3e6 });
  const now = Date.parse("2026-11-30T16:00:00Z");
  const why = (o: Partial<BurstRow>, sess: "pre" | "reg" | "post" | null = "reg", mins = 600, close = 900, cfg = BURST_DEFAULTS) => burstCheck({ ...ok, ...o }, cfg, sess, mins, close, now).why;
  assertEquals(why({}), "");
  assertEquals(why({ c1: 2.128, p: 2.128 }), "pct", "+12%");
  assertEquals(why({ c1: 6.65, p: 6.65, hi6: 6.65 }), "bad_print", "+250% in 5 minutes");
  assertEquals(why({ v5: 1.2e6, v35: 2.1e6 }), "volx", "8x");
  assertEquals(why({ dollars5: 600000 }), "dollars", "$600K");
  assertEquals(why({ c1: 0.45, p: 0.45, c6: 0.38, hi6: 0.46, lo6: 0.37 }), "price", "$0.45");
  assertEquals(why({ c1: 31, p: 31, c6: 26, hi6: 31.2, lo6: 25.5 }), "price", "$31");
  assertEquals(why({ hi6: 3.4 }), "fading", "under 0.7x the window high");
  assertEquals(why({ p: 2.3805 }), "last_mismatch", "Last 3.5% off the candle");
  assertEquals(why({ p: 2.36 }), "", "Last 2.6% off is fine");
  assertEquals(why({ status: "Halted" }), "halt");
  assertEquals(why({ haltEnd: now - 120000 }), "halt", "resumed 2 minutes ago (ms)");
  assertEquals(why({ haltEnd: Math.floor((now - 120000) / 1000) }), "halt", "resumed 2 minutes ago (seconds)");
  assertEquals(why({ haltEnd: now - 600000 }), "", "resumed 10 minutes ago");
  for (const t of ["ANT", "ANTU"]) assertEquals(why({ t }), "nocall");
  assertEquals(why({ name: "Anthropic Growth Fund" }), "nocall");
  assertEquals(why({}, "reg", 885), "late", "2:45 PM");
  assertEquals(why({}, "post", 1125), "late", "6:45 PM after hours");
  assertEquals(why({}, "reg", 705, 720), "late", "11:45 AM on a half day");
  assertEquals(why({}, "post", 1105), "", "6:25 PM after hours");
  assertEquals(why({}, null), "session");
  assertEquals(why({}, "pre", 400, 900, { ...BURST_DEFAULTS, burstPre: false }), "session");
  assertEquals(why({ float: 25e6 }), "float");
  assertEquals(why({ float: null }), "float", "unknown float: not the runner universe");
  assertEquals(why({ chg: null }), "no_prev", "no prior close (a new listing like XCBE)");
  assertEquals(why({ c6: null }), "no_data");
});

Deno.test("burstCheck: POM's erratic 6:02 AM prints on Nov 27 never fire", () => {
  const pom = FX.filter((f) => f[0] === "POM");
  assertEquals(pom.map((f) => [f[2], burstCheck(fxRow(f), BURST_DEFAULTS, "pre", f[2], 720, Date.parse("2026-11-27T12:10:00Z")).why]), [[362, "bad_print"], [363, "volx"], [369, "volx"]]);
  const big = { v5: 3e6, v35: 3.3e6, dollars5: 5e6 }; // the spec's rows, with ample volume
  assertEquals(burstCheck(brow({ t: "POM", p: 13.04, c1: 13.04, c6: 3.2, hi6: 37.19, lo6: 3.09, ...big }), BURST_DEFAULTS, "pre", 362, 720, 0).why, "bad_print");
  assertEquals(burstCheck(brow({ t: "POM", p: 4.5, c1: 4.5, c6: 3.23, hi6: 37.19, lo6: 3.09, ...big }), BURST_DEFAULTS, "pre", 363, 720, 0).why, "fading");
});

Deno.test("burstCheck: no volume in the baseline counts as passing (a stock waking up) but still needs the dollar floor", () => {
  const w = brow({ t: "WAKE", p: 1.2, c1: 1.2, c6: 1.0, hi6: 1.21, lo6: 0.99, v5: 800000, v35: 800000, dollars5: 900000 });
  const k = burstCheck(w, BURST_DEFAULTS, "reg", 600, 900, 0);
  assertEquals([k.ok, k.volX], [true, 999]);
  assertEquals(burstCheck({ ...w, dollars5: 500000 }, BURST_DEFAULTS, "reg", 600, 900, 0).why, "dollars");
});

Deno.test("burstPlan: limit +1%/+2%, stop at the window low clamped 5-15%, his runner risk (half in extended hours), caps", () => {
  const a = { value: 1000, bp: 1000 }, x = brow({ t: "DCX", p: 0.7468, c1: 0.7468, lo6: 0.5875 });
  const pl = burstPlan(x, "reg", a, null)!; // window low 22% under: clamps to 15%
  assertEquals([pl.limit, pl.stop, pl.target, pl.keep, pl.R, pl.shares, Math.round(pl.dollars), Math.round(pl.riskUsd), Math.round(pl.stopPct * 100)], [0.7543, 0.6412, 0.9805, 0.8109, 0.1131, 442, 333, 50, 15]);
  const tight = burstPlan(brow({ t: "T", c1: 20, lo6: 19.8 }), "reg", a, null)!; // 2% under: clamps to 5%
  assertEquals([tight.limit, tight.stop, Math.round(tight.stopPct * 100), tight.shares], [20.2, 19.19, 5, 24], "capped at runnerMaxPosPct (half the cash)");
  const pre = burstPlan(x, "pre", a, null)!;
  assertEquals([pre.limit, pre.stop, pre.shares, Math.round(pre.riskUsd), pre.ext], [0.7617, 0.6474, 218, 25, true], "x1.02 and half risk in pre-market");
  assertEquals(burstPlan(x, "post", a, null)!.limit, 0.7617);
  assertEquals(burstPlan(x, "pre", a, null, DEFAULT_RISK, BURST_DEFAULTS, 1)!.shares, 437, "the multiplier is his xhRiskMult");
  for (const acct of [{ value: 0, bp: 0 }, { value: null, bp: null }, { value: 50, bp: -5 }, {}]) {
    const z = burstPlan(x, "reg", acct, null)!;
    assert(Number.isInteger(z.shares) && z.shares >= 0 && isFinite(z.dollars) && isFinite(z.riskUsd), JSON.stringify(z));
  }
  const tied = burstPlan(x, "reg", { value: 316, bp: 16 }, { t: "PDC", p: 0.8, avg: 0.75 })!;
  assertEquals([tied.shares, tied.tied?.t, tied.short], [139, "PDC", false], "cash tied up in PDC: the size stays (on total value)");
  const paper = burstPlan(x, "reg", { value: 5, bp: 5 }, null)!;
  assertEquals([paper.paper, paper.shares], [true, 44], "paper: sized as if $100");
  assertEquals(burstPlan(brow({ c1: null }), "reg", a, null), null);
});

Deno.test("burstPing: leads with the limit; volume multiple, dollars, float, stop and size; extended-hours wording; paper prefix", () => {
  const x = { ...dcxRow(), float: 2.3e6, newsChecked: true }, k = burstCheck(x, BURST_DEFAULTS, "reg", 520, 720, 0), a = { value: 1000, bp: 1000 };
  const w = burstPing(x, k, burstPlan(x, "reg", a, null)!);
  assertEquals(w.title, "BURST: DCX +17% in 5 min at $0.75");
  assertEquals([w.kind, w.priority, w.tags, w.entry, w.stop, w.target, w.price], ["burst", 5, ["rocket", "zap"], 0.7543, 0.6412, 0.9805, 0.7468]);
  assert(w.body.startsWith("Buy limit $0.7543, no higher: don't chase above it, cancel if not filled in 2 minutes."), w.body);
  for (const s of ["36x its normal volume", "$2.4M traded in the last 5 minutes", "Float 2.3M", "Stop $0.6412 (-15%).", "About 442 shares ($333); the stop costs about $50.", "Sell half at $0.9805 (+2R)", "up 55% today", "No fresh news found: be careful"]) assert(w.body.includes(s), s + " | " + w.body);
  assert(!w.body.includes("won't run a stop order") && !w.body.includes("Half size"), "regular hours: a real stop order works, full size");
  assertEquals(w.extra, { rv: 36.2, chg: 0.1671, dollars: 2380531, paper: false, mode: "burst", sess: "reg" });
  const pre = burstPing(x, k, burstPlan(x, "pre", a, null)!);
  assertEquals(pre.title, "BURST: DCX +17% in 5 min at $0.75 (pre-market)");
  for (const s of ["Buy limit $0.7617, no higher (limit orders only)", "Robinhood won't run a stop order in pre-market, so my SELL ping is your stop: sell the moment I ping.", "Half size (my extended-hours rule): about 218 shares ($166), risking about $25."]) assert(pre.body.includes(s), s + " | " + pre.body);
  const post = burstPing(x, k, burstPlan(x, "post", a, null)!);
  assert(post.title.endsWith("(after hours)") && post.body.includes("won't run a stop order after hours"), post.body);
  const pap = burstPing(x, k, burstPlan(x, "reg", { value: 5, bp: 5 }, null)!);
  assert(pap.title.startsWith("Paper BURST: DCX") && pap.priority === 2 && pap.body.includes("Paper trade only"), pap.title);
  assert(burstPing(x, k, burstPlan(x, "reg", { value: 316, bp: 16 }, { t: "PDC", p: 0.8, avg: 0.75 })!).body.includes("Your cash is in PDC"));
  assert(burstPing({ ...x, dilution: "registered direct offering" }, k, burstPlan(x, "reg", a, null)!).body.includes("share-offering news"));
  assert(burstPing(x, k, burstPlan(x, "reg", { value: 20, bp: 0 }, null)!).body.includes("Your buying power can't cover a share right now."));
});

Deno.test("burstSession: pre-market 6:00-8:30, regular to the close, after-hours to 7:00 PM (4:00 PM on half days), closed otherwise", () => {
  const at = (iso: string) => burstSession(new Date(iso));
  assertEquals(["2026-11-30T11:59:00Z", "2026-11-30T12:00:00Z", "2026-11-30T14:29:00Z", "2026-11-30T14:30:00Z", "2026-11-30T20:59:00Z", "2026-11-30T21:00:00Z", "2026-12-01T00:59:00Z", "2026-12-01T01:00:00Z"].map(at),
    [null, "pre", "pre", "reg", "reg", "post", "post", null], "Monday 5:59, 6:00, 8:29, 8:30, 2:59, 3:00, 6:59, 7:00");
  assertEquals(["2026-11-27T17:59:00Z", "2026-11-27T18:00:00Z", "2026-11-27T21:59:00Z", "2026-11-27T22:00:00Z"].map(at), ["reg", "post", "post", null], "Nov 27 half day");
  assertEquals([at("2026-11-28T16:00:00Z"), at("2026-11-26T16:00:00Z")], [null, null], "Saturday and Thanksgiving");
});

Deno.test("burstDedupe and burstGate: one ping per burst, re-alerts after 30 minutes and 10% higher, no dupes, 8 a day, his 8:35 rule", () => {
  const o = BURST_DEFAULTS, t0 = Date.parse("2026-11-30T15:00:00Z"), min = 60000;
  const day: { trades: Record<string, unknown>; armed: Armed[]; bursts?: Record<string, { at: number; p: number }>; burstN?: number } = { trades: {}, armed: [] };
  assert(burstDedupe(day, "DCX", t0, 1.0, o).ok);
  burstNote(day, "DCX", t0, 1.0);
  assertEquals(burstDedupe(day, "DCX", t0 + 20 * min, 1.3, o).why, "gap", "20 minutes later");
  assertEquals(burstDedupe(day, "DCX", t0 + 35 * min, 1.05, o).why, "not_higher", "35 minutes later at +5%");
  assert(burstDedupe(day, "DCX", t0 + 35 * min, 1.12, o).ok, "35 minutes later at +12%");
  assertEquals(burstDedupe({ ...day, trades: { RETO: {} } }, "RETO", t0, 5, o).why, "open_trade");
  assertEquals(burstDedupe(day, "PDC", t0, 1, o, new Set(["PDC"])).why, "held");
  const setupPing = (at: number): Armed => ({ t: "AEHL", kind: "breakout", entry: 3, stop: 2.7, target: 3.6, at, state: "armed", paper: false, mode: "runner" });
  assertEquals(burstDedupe({ ...day, armed: [setupPing(t0 - 10 * min)] }, "AEHL", t0, 3, o).why, "recent_ping");
  assert(burstDedupe({ ...day, armed: [setupPing(t0 - 40 * min)] }, "AEHL", t0, 3, o).ok, "a setup ping 40 minutes ago doesn't block");
  for (const t of ["A", "B", "C", "D", "E", "F", "G"]) burstNote(day, t, t0, 1);
  assertEquals(day.burstN, 8);
  assertEquals(burstDedupe(day, "NINTH", t0, 1, o).why, "cap", "the 9th burst ping of the day");
  const xh = { ...o, burstPingPre: true, burstPingPost: true };
  assertEquals([burstGate("pre", 400, {}, 8), burstGate("post", 950, {}, 8)], ["log_only", "log_only"], "extended-hours bursts are log-only by default (Nov 30 out-of-sample)");
  assertEquals([burstGate("reg", 514, {}, 8), burstGate("reg", 515, {}, 8), burstGate("pre", 400, {}, 8, xh)], ["before_835", null, null], "his 8:35 rule is for the regular session");
  assertEquals([burstGate("reg", 600, { stopped: true }, 8), burstGate("post", 950, { entries: 8 }, 8, xh), burstGate("post", 950, { entries: 7 }, 8, xh)], ["daily_stop", "max_buys", null]);
  const log = { DCX: { at: t0, p: 1 } };
  assertEquals([burstLogDue(log, "DCX", t0 + 5 * min, 1.2, o), burstLogDue(log, "DCX", t0 + 40 * min, 1.05, o), burstLogDue(log, "DCX", t0 + 40 * min, 1.11, o), burstLogDue(log, "RETO", t0, 5, o), burstLogDue(undefined, "X", t0, 1, o)],
    [false, false, true, true, true], "one ledger.bursts row per burst");
});

Deno.test("burst cadence: 15 s at the open, 30 s to 10:30, then every minute; scans stop 30 minutes before after-hours ends; config keys", () => {
  assertEquals([520, 555, 660, 390, 960, 510, 539, 540, 629, 630].map(burstEvery), [15, 30, 60, 60, 60, 15, 15, 30, 30, 60], "8:40, 9:15, 11:00, 6:30 AM, 4:00 PM and the edges");
  const t = 1.8e12;
  assert(burstDue(520, t - 13000, t) && !burstDue(520, t - 10000, t), "15 s, with 3 s of timer jitter");
  assert(burstDue(555, t - 28000, t) && !burstDue(555, t - 15000, t), "30 s");
  assert(burstDue(660, t - 58000, t) && !burstDue(660, t - 30000, t) && burstDue(660, undefined, t), "60 s");
  const o = BURST_DEFAULTS;
  assert(burstOn(o, "pre", 360, 900) && burstOn(o, "reg", 899, 900) && burstOn(o, "post", 1109, 900) && !burstOn(o, "post", 1110, 900) && !burstOn(o, null, 600, 900));
  assert(!burstOn({ ...o, burst: false }, "reg", 600, 900) && !burstOn({ ...o, burstPre: false }, "pre", 400, 900) && !burstOn({ ...o, burstPost: false }, "post", 950, 900), "the on/off flags");
  assert(burstOn(o, "post", 929, 720) && !burstOn(o, "post", 930, 720), "half day: after-hours ends at 4:00 PM, scans stop at 3:30");
  const c = burstCfgOf({ burst: false, burstPct: 0.18, burstMinDollarVol: "1000000", burstPre: "yes", burstPingPost: true, other: 1 });
  assertEquals([c.burst, c.burstPct, c.burstMinDollarVol, c.burstPre, c.burstVolX, c.burstMax, c.burstPingPre, c.burstPingPost], [false, 0.18, 1000000, true, 10, 8, false, true]);
  assertEquals(burstCfgOf({}), BURST_DEFAULTS);
});

Deno.test("burst scan truncation: 200 rows split the band at the lowest Last; the merged result has no duplicates", () => {
  const rows = Array.from({ length: 200 }, (_, i) => row({ t: "S" + i, p: 30 - i * 0.1 }));
  assertEquals(burstSplit(rows, 201, [0.5, 30]), [0.5, Math.min(...rows.map((x) => x.p as number))]);
  assertEquals(burstSplit(rows.slice(0, 120), 120, [0.5, 30]), null, "not cut");
  assertEquals(burstSplit(rows.slice(0, 150), 260, [0.5, 30])?.[0], 0.5, "total_items over 200 also splits");
  assertEquals(burstSplit(rows.map((x) => ({ ...x, p: 0.5 })), 250, [0.5, 30]), null, "nothing left under the band's floor");
  const page2 = [row({ t: "S199", p: 10.1 }), row({ t: "LOW1", p: 0.9 }), row({ t: "LOW2", p: 0.6 })];
  const all = uniqRows([rows, page2]);
  assertEquals([all.length, new Set(all.map((x) => x.t)).size, all[199].t, all[201].t], [202, 202, "S199", "LOW2"]);
});

Deno.test("gradeBurst: DCX Nov 27 from the 8:40 signal fills at 8:41, sells half at +2R, then trails; stop beats target in one bar; no fill after 2 minutes", () => {
  const pl = burstPlan(dcxRow(), "reg", { value: 1000, bp: 1000 }, null)!;
  const g = gradeBurst(dcxBars(), { entry: pl.limit, stop: pl.stop, at: Date.parse("2026-11-27T14:40:59Z") }, 720);
  assertEquals([g.outcome, g.r, g.why, g.fillAt, g.fillP, g.exitAt, g.exitP, g.partial], ["win", 3.13, "trail", "8:41 AM", 0.7469, "9:52 AM", 1.2, true]);
  const b0 = Date.parse("2026-11-30T16:00:00Z"), mk = (a: number[][]): Bar[] => a.map(([m, o, h, l, c]) => ({ at: b0 + m * 60000, o, h, l, c, v: 1e5, s: "reg" }));
  const both = gradeBurst(mk([[0, 1.0, 1.02, 0.99, 1.0], [1, 1.0, 1.01, 0.995, 1.0], [2, 1.0, 1.4, 0.8, 1.0]]), { entry: 1.01, stop: 0.86, at: b0 + 30000 }, 900);
  assertEquals([both.outcome, both.r, both.why, both.fillP], ["loss", -1, "stop", 1.0], "a bar through both the stop and +2R counts as the stop");
  const runaway = gradeBurst(mk([[1, 1.05, 1.1, 1.03, 1.08], [2, 1.08, 1.2, 1.06, 1.18], [3, 1.0, 1.0, 0.95, 0.98]]), { entry: 1.01, stop: 0.86, at: b0 + 30000 }, 900);
  assertEquals([runaway.outcome, runaway.r], ["no_fill", null], "a limit not reached within 2 minutes is a no_fill");
  const late = gradeBurst(mk([[1, 1.0, 1.01, 0.99, 1.0], [2, 1.0, 1.1, 1.0, 1.05]]), { entry: 1.01, stop: 0.86, at: b0 + 30000, sess: "post" }, 900);
  assertEquals([late.why, late.outcome], ["end of data", "win"]);
  assertEquals(gradeBurst([], { entry: 1, stop: 0.9, at: b0 }).outcome, "no_data");
});

Deno.test("burst trades: the fill takes the burst plan and its exits (no breakeven before +2R, half at +2R, the rest kept at +0.5R)", () => {
  const pl = burstPlan(brow({ t: "RETO", p: 5.89, c1: 5.89, lo6: 4.96 }), "reg", { value: 1000, bp: 1000 }, null)!;
  const a = burstArmed(pl, Date.parse("2026-11-27T16:21:00Z"));
  assertEquals([a.mode, a.state, a.kind, a.entry, a.stop, a.target], ["burst", "triggered", "burst", pl.limit, pl.stop, pl.target]);
  assertEquals(armedSignals(a, row({ t: "RETO", p: 6.5 }), a.at + 60000, 5), [], "no TRIGGERED ping: the burst ping was the buy");
  const pf = planFor([a], "RETO");
  const tr = newTrade({ t: "RETO", qty: 10, today: 10, avg: pl.limit }, row({ atr: 0.8 }), pf.plan, burstExit(), { mode: pf.mode, re: pf.re })!;
  assertEquals([tr.mode, tr.burst, tr.stop, tr.ex], ["runner", true, pl.stop, { be: 99, part: 2, keep: 0.5, trailFrom: 2, trailAtr: 2 }]);
  const R = tr.avg - tr.stop;
  assert(trackingPing(tr).body.includes(`sell half at $${rnd(tr.avg + 2 * R).toFixed(2)} (+2R), then the rest's stop moves to +0.5R`) && trackingPing(tr).body.includes("(levels from the burst ping)"), trackingPing(tr).body);
  assertEquals(dayTradeSignals(tr, row({ p: rnd(tr.avg + 1.9 * R), atr: 0.8 }), 640, 720), [], "no breakeven move at +1.9R");
  const w = dayTradeSignals(tr, row({ p: rnd(tr.avg + 2.05 * R), atr: 0.8 }), 641, 720);
  assertEquals([w.map((z) => z.kind), w[0].stop], [["target"], rnd(tr.avg + 0.5 * R)], "half at +2R; the rest's stop at +0.5R");
  const out = dayTradeSignals(tr, row({ p: rnd(tr.avg + 0.4 * R), atr: 0.8 }), 650, 720);
  assertEquals(out.map((z) => z.kind), ["be_exit"], "the rest sells at its +0.5R stop");
});

Deno.test("hasDayPlan (v14 backlog 00): only a regular-session plan blocks the 8:35 watch-list plan; planFor takes the later plan", () => {
  const xh: Armed = { t: "POM", kind: "limit", entry: 4.34, stop: 4.1, target: 5.06, at: 1, state: "triggered", paper: false, mode: "xh" };
  const std: Armed = { ...xh, kind: "breakout", entry: 5, stop: 4.6, target: 5.8, at: 2, state: "armed", mode: "std" };
  const bu: Armed = { ...xh, kind: "burst", mode: "burst" };
  assertEquals([hasDayPlan([xh], "POM"), hasDayPlan([bu], "POM"), hasDayPlan([xh, std], "POM"), hasDayPlan([std], "DCX")], [false, false, true, false]);
  assertEquals(planFor([xh, std], "POM").plan, { stop: 4.6, target: 5.8, mode: "std" });
});

Deno.test("burstQuotes and haltMs: the live spread vs the mid, the state, and halt timestamps in any unit", () => {
  const q = burstQuotes({ data: { results: [{ quote: { symbol: "DCX", bid_price: "0.7450", ask_price: "0.7550", state: "active" } }, { quote: { symbol: "XCBE", bid_price: "9.13", ask_price: "11.01", state: "active" } }, { quote: { symbol: "HLT", bid_price: "0", ask_price: "0", state: "halted" } }] } });
  assertEquals([Math.round(q.DCX.spread! * 10000), q.DCX.halted, Math.round(q.XCBE.spread! * 100), q.HLT.spread, q.HLT.halted], [133, false, 19, null, true]);
  const ms = 1795994400000;
  assertEquals([haltMs(0), haltMs(null), haltMs(ms / 1000), haltMs(ms), haltMs(ms * 1000), haltMs(12345)], [null, null, ms, ms, ms, null]);
});

Deno.test("planFor v15: a burst plan applies only near its entry, in its own session, within 20 minutes; noCall covers 2X ANT funds", () => {
  const at = Date.parse("2026-11-30T15:00:00Z"); // 9:00 AM CT
  const b: Armed = { t: "RETO", kind: "burst", entry: 5.95, stop: 5.06, target: 7.73, at, state: "triggered", paper: false, mode: "burst" };
  assertEquals(planFor([b], "RETO", null, { open: true, fill: 5.9, now: at + 3 * 60000 }).plan, { stop: 5.06, target: 7.73, mode: "burst" });
  assertEquals(planFor([b], "RETO", null, { open: true, fill: 6.4, now: at + 3 * 60000 }), { plan: null, mode: "burst", re: false }, "7.5% from the limit: fresh levels, burst exits");
  assertEquals(planFor([b], "RETO", null, { open: true, fill: 5.9, now: at + 25 * 60000 }).plan, null, "25 minutes after the ping");
  const pre: Armed = { ...b, at: Date.parse("2026-11-30T14:20:00Z") }; // an 8:20 AM pre-market burst plan
  assertEquals(planFor([pre], "RETO", null, { open: true, fill: 5.9, now: Date.parse("2026-11-30T14:32:00Z") }).plan, null, "a pre-market burst plan doesn't carry into regular hours");
  const std: Armed = { ...b, kind: "pullback", entry: 5.5, stop: 5.2, target: 6.1, mode: "runner", at: at - 60 * 60000 };
  assertEquals(planFor([std, pre], "RETO", null, { open: true, fill: 5.6, now: Date.parse("2026-11-30T14:32:00Z") }).plan, { stop: 5.2, target: 6.1, mode: "runner" }, "an earlier setup plan still applies");
  assertEquals(planFor([b], "RETO").plan, { stop: 5.06, target: 7.73, mode: "burst" }, "no fill or time given: the plan");
  assert(noCall("ANTC", "Defiance 2X ANT Long Daily ETF") && noCall("ANTO", "Direxion Daily Anthropic Bull 2X ETF") && noCall("ANTU") && !noCall("AEHL", "Antelope Enterprise"));
});

Deno.test("Lab Nov 30 stale-price guard: an extended-hours price outside its 15-minute range is dropped (AEHL $19.52 at 3:00 PM); 2x ANT funds are no-calls", () => {
  const ah = (o: Partial<Row>) => row({ t: "AEHL", name: "Antelope Enterprise", p: 19.52, ahChg: 0.52, ahVol: 2.4e6, float: 16.5e6, spr: 0.02, low15: 13.2, high15: 14.01, status: "Regular", ...o });
  const opts = { minPrice: 0.5, maxPrice: 30, minChg: 0.2, minDollarVol: 1_000_000, maxSpread: 0.012, maxSpreadLow: 0.015 };
  assertEquals(ahAlertPick([ah({})], opts).length, 0, "52% above its 15-minute high: a stale after-hours price");
  assertEquals(ahAlertPick([ah({ p: 14.5 })], opts).map((x) => x.t), ["AEHL"], "inside the band");
  assertEquals(ahAlertPick([ah({ p: 14.5, high15: undefined, low15: undefined })], opts).length, 1, "no 15-minute range returned: not judged");
  const pm = (o: Partial<Row>) => row({ t: "NRSN", p: 3.0, chg: 0.5, pmVol: 2e6, avgVol: 1e6, float: 5e6, low15: 2.8, high15: 3.1, status: "Regular", ...o });
  assertEquals(pmAlertPick([pm({})], 0.3, 2e6).map((x) => x.t), ["NRSN"]);
  assertEquals(pmAlertPick([pm({ p: 4.5 })], 0.3, 2e6).length, 0, "45% over the 15-minute high");
  assertEquals(pmAlertPick([pm({ p: 2.4 })], 0.3, 2e6).length, 0, "more than 10% under the 15-minute low");
  assert(freshPrice(pm({})) && !freshPrice(pm({ p: 4.5 })) && !freshPrice(pm({ p: null })));
  assertEquals(toRows({ data: { result: { results: [{ ticker: "AEHL", columns: { Last: "19.52", "Low 15m": "13.2", "High 15m": "14.01" } }] } } })[0].high15, 14.01);
  for (const t of ["ANT", "ANTU", "ANTC", "ANTO", "AIL"]) assert(noCall(t), t);
  assert(noCall("ANTC", "Defiance 2X ANT Long Daily ETF"));
});
