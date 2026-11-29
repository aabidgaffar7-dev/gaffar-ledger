// Pure logic for the Gaffar Ledger always-on scanner (no I/O). Mirrors the Ledger site's Live tab rules.

export const HOLIDAYS = ["2026-11-26", "2026-12-25", "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24"];
export const EARLY = ["2026-11-27", "2026-12-24", "2027-11-26"];
// Claude is made by Anthropic, so the desk makes no calls and sends no alerts on ANT.
export const NO_CALLS = new Set(["ANT", "ANTU"]);
// Lab v13: ANTU (a 2x ANT fund) and any company or fund whose name mentions Anthropic get no calls either.
export function noCall(t: string, name?: string | null) { return NO_CALLS.has(t) || /\banthropic\b/i.test(name || ""); }
// Leveraged ETFs he approved for same-day trades on strong market-direction days, with the index fund that sets the direction.
export const ETFS: Record<string, { dir: 1 | -1; base: string; label: string }> = {
  TQQQ: { dir: 1, base: "QQQ", label: "3x the Nasdaq-100" },
  SQQQ: { dir: -1, base: "QQQ", label: "3x the inverse of the Nasdaq-100" },
  SOXL: { dir: 1, base: "SMH", label: "3x the chip stocks" },
  SOXS: { dir: -1, base: "SMH", label: "3x the inverse of the chip stocks" },
};

const RVOL = 'dayVolume / volumeAvg(candleCount=10, candlePeriod="1d", session="all")';
const BASE_COLS = [
  { display_name: "VWAP", expression: "dayVwap" },
  { display_name: "High", expression: 'dayHighPrice(session="regular")' },
  { display_name: "Low", expression: 'dayLowPrice(session="regular")' },
  { display_name: "Spread $", expression: "quote.spread" },
  { display_name: "ATR (14, 5m)", expression: 'atr(candleCount=14, candlePeriod="5m")' },
];
const HALT_COLS = [
  { display_name: "Status", expression: "tradingStatus" },
  { display_name: "Halt end", expression: "haltEndTime" },
];
export const MOVERS = {
  filters: [
    { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
    { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: ["2", "300"] },
    { filter_type: "FILTER_TYPE_PERCENT_CHANGE_FROM_CLOSE", predicate: ">=", values: ["0.05"], interval: "1d", plot: "Close" },
    { filter_type: "FILTER_TYPE_AVERAGE_VOLUME", predicate: ">=", values: ["750000"], interval: "1d", length: 30 },
    { expression: RVOL, predicate: ">=", values: ["2"], display_title: "Rel vol (10d)" },
    { expression: "tradeAllDay.price > dayVwap", predicate: "=", values: ["True"], display_title: "Above VWAP" },
  ],
  columns: BASE_COLS.concat(HALT_COLS),
};
// Runner mode: small-float stocks spiking on heavy volume (BNAI, NRSN, ALGS, BGLC kind of days), down to $0.50.
// The scanner ANDs its filters, so the scan pulls the wide universe and the volume test runs in code (runnerQualifies):
// a runner needs ANY of 5x its 10-day volume, a third of its float traded today, or a 15-minute volume burst.
// v9 required 5x the 10-day average and $2+; that missed 16 of Nov 24-25's 20 biggest gainers.
// pbStop / boStop (optional, Lab v11): runner stop widths in ATRs. Pullbacks stop at VWAP - pbStop ATR (0.8); breakouts at most boStop ATR (2.5) under the entry.
// boMaxChg (optional, Lab v12): no breakout entries once the stock is already up this much from yesterday's close (0.5 = +50%; 0 or unset = off).
// Nov 16-25 replays: 13 runner breakouts taken after the stock had already crossed +50% won 0 and lost 9 (-8.3R); pullbacks after +50% still paid.
export type RunnerOpts = { minPrice: number; maxPrice: number; minChg: number; rvol: number; rotation: number; surge: number; minDollarVol: number; maxSpread: number; maxSpreadLow: number; pbStop?: number; boStop?: number; boMaxChg?: number };
export const RUNNER_DEFAULTS: RunnerOpts = { minPrice: 0.5, maxPrice: 30, minChg: 0.15, rvol: 5, rotation: 0.3, surge: 8, minDollarVol: 1_000_000, maxSpread: 0.012, maxSpreadLow: 0.015 };
const AVGV = 'volumeAvg(candleCount=10, candlePeriod="1d", session="all")';
// The runner universe's float ceiling (the live scan and, from Lab v13, the replay).
export const RUNNER_MAX_FLOAT = 20_000_000;
export function runnersScan(o: RunnerOpts = RUNNER_DEFAULTS) {
  return {
    filters: [
      { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
      { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: [String(o.minPrice), String(o.maxPrice)] },
      { filter_type: "FILTER_TYPE_PERCENT_CHANGE_FROM_CLOSE", predicate: ">=", values: [String(o.minChg)], interval: "1d", plot: "Close" },
      { expression: "fundamental.sharesFloat", predicate: "<=", values: [String(RUNNER_MAX_FLOAT)], display_title: "Float" },
      { expression: "dayVolume", predicate: ">=", values: ["200000"], display_title: "Day volume" },
    ],
    columns: BASE_COLS.concat([
      { display_name: "Rel vol (10d)", expression: RVOL },
      { display_name: "Vol 15m", expression: 'volume(candleCount=3, candlePeriod="5m")' },
      { display_name: "Avg day volume", expression: AVGV },
    ], HALT_COLS),
  };
}
export const RUNNERS = runnersScan();
// Pre-market runner list (8:20 AM CT) and pre-market alerts (7:00-8:15): stocks up 8%+ before the open on real volume.
// Before the open, dayVolume and dayHighPrice still hold yesterday's numbers, so pre-market volume and the
// pre-market high come from the last six hourly bars (4:00 AM ET onward at 8:20 CT).
const PM_VOL = 'volume(candleCount=6, candlePeriod="1h", session="all")';
export function premarketScan(minPrice = 0.5) {
  return {
    filters: [
      { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
      { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: [String(minPrice), "50"] },
      { filter_type: "FILTER_TYPE_PERCENT_CHANGE_FROM_CLOSE", predicate: ">=", values: ["0.08"], interval: "1d", plot: "Close" },
      { expression: PM_VOL, predicate: ">=", values: ["100000"], display_title: "PM volume" },
    ],
    columns: [
      { display_name: "PM high", expression: 'high(candleCount=6, candlePeriod="1h", session="all")' },
      { display_name: "Avg day volume", expression: AVGV },
      { display_name: "Float", expression: "fundamental.sharesFloat" },
      { display_name: "Spread $", expression: "quote.spread" },
      { display_name: "Status", expression: "tradingStatus" },
    ],
  };
}
export const PREMARKET = premarketScan();
export function watchScan(symbols: string[]) {
  return {
    filters: [{ expression: "symbol", predicate: "ANY_OF", values: symbols }],
    columns: BASE_COLS.concat([
      { display_name: "Rel vol (10d)", expression: RVOL },
      { display_name: "Prev low", expression: 'low(candleCount=1, candlePeriod="1d", session="regular")' },
    ], HALT_COLS),
  };
}

export type Row = { t: string; name: string; p: number | null; chg: number | null; rv: number | null; vwap: number | null; hi: number | null; lo: number | null; spr: number | null; atr: number | null; pl: number | null; float?: number | null; status?: string | null; haltEnd?: number | null; vol?: number | null; pmHi?: number | null; pmVol?: number | null; avgVol?: number | null; vol15?: number | null };
export function num(v: unknown): number | null { if (v === null || v === undefined || v === "") return null; const n = parseFloat(String(v)); return isFinite(n) ? n : null; }
export function toRow(r: any): Row {
  const c = (r && r.columns) || {};
  return { t: String(r?.ticker || c.Symbol || "").toUpperCase(), name: c.Name || "", p: num(c.Last), chg: num(c["% Change"]), rv: num(c["Rel vol (10d)"]), vwap: num(c.VWAP), hi: num(c.High), lo: num(c.Low), spr: num(c["Spread $"]), atr: num(c["ATR (14, 5m)"]), pl: num(c["Prev low"]),
    float: num(c.Float), status: c.Status ? String(c.Status) : null, haltEnd: num(c["Halt end"]), vol: num(c.Volume ?? c["Day volume"]), pmHi: num(c["PM high"] ?? c["Pre-market high"]), pmVol: num(c["PM volume"]), avgVol: num(c["Avg day volume"]), vol15: num(c["Vol 15m"]) };
}
export function toRows(res: any): Row[] {
  const d = res?.data?.result || res?.result || res?.data || res || {};
  return (Array.isArray(d.results) ? d.results : []).map(toRow).filter((x: Row) => x.t);
}
// Halted (or otherwise not trading normally) stocks get no buy pings.
export function halted(x: Row) { return !!x.status && /halt|suspend|paus|closed|stopped/i.test(x.status); }
export function rnd(x: number) { return x >= 1 ? Math.round(x * 100) / 100 : Math.round(x * 10000) / 10000; }
export function money(x: number | null | undefined, d = 2) { if (x === null || x === undefined || !isFinite(x)) return "—"; return (x < 0 ? "-" : "") + "$" + Math.abs(x).toFixed(d); }
function shares(n: number) { return n >= 10 ? Math.floor(n).toString() : n >= 1 ? n.toFixed(1).replace(/\.0$/, "") : n.toFixed(2); }
function compact(n: number) { return n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(Math.round(n)); }
function usdCompact(n: number) { return n >= 1e7 ? `$${Math.round(n / 1e6)}M` : n >= 1e6 ? `$${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M` : `$${Math.round(n / 1e3)}K`; }

export type Ping = { t: string; kind: string; title: string; body: string; priority: number; tags: string[]; price?: number | null; entry?: number; stop?: number; target?: number; quiet?: boolean; extra?: Record<string, unknown> };

// ---------- sizing (his rules, Nov 24 2026) ----------
// Risk is what a trade loses if its stop hits, as a share of his cash buying power. Position size = risk / (entry - stop),
// capped at his cash (half of it for low-float runners, because a halt can gap the price straight past a stop).
// On a tight stop the best setups use all of his cash; the stop still caps the loss.
export type Grade = "A" | "B" | "R";
export type Mode = "std" | "runner" | "etf";
export type Risk = { riskPct: number; riskPctA: number; runnerRiskPct: number; maxPosPct: number; runnerMaxPosPct: number; minRisk: number };
export const DEFAULT_RISK: Risk = { riskPct: 0.05, riskPctA: 0.10, runnerRiskPct: 0.05, maxPosPct: 1, runnerMaxPosPct: 0.5, minRisk: 2 };
export function sizing(grade: Grade, cash: number, r: Risk = DEFAULT_RISK) {
  const pct = grade === "A" ? r.riskPctA : grade === "R" ? r.runnerRiskPct : r.riskPct;
  return { risk: Math.max(r.minRisk, cash * pct), cap: Math.max(5, cash * (grade === "R" ? r.runnerMaxPosPct : r.maxPosPct)) };
}

// ---------- buy setups (same math as the Live tab) ----------
export type Setup = Row & { kind: string; mode: Mode; grade: Grade; entry: number; stop: number; target: number; shares: number; dollars: number; riskUsd: number; capped: boolean; score: number; why: string; catalyst?: string | null; catalystSrc?: string | null; catalystAge?: number | null; dilution?: string | null; deal?: string | null; newsChecked?: boolean };
export function resize<T extends Setup>(s: T, risk: number, cap: number): T {
  const rps = s.entry - s.stop;
  let sh = risk / rps, dol = sh * s.entry, capped = false;
  if (dol > cap) { dol = cap; sh = dol / s.entry; capped = true; }
  return { ...s, shares: sh, dollars: dol, riskUsd: sh * rps, capped };
}
export function setup(x: Row, risk: number, cap: number): Setup | null {
  const p = x.p, v = x.vwap, hi = x.hi;
  if (!(p && v && hi) || p <= v || halted(x)) return null;
  const atr = Math.max(x.atr || 0, p * 0.002), sprPct = x.spr && x.spr > 0 ? x.spr / p : 0, chg = (x.chg || 0) * 100;
  if (sprPct > 0.006) return null;
  if (x.atr !== null && x.atr < p * 0.0015) return null; // barely moving (a buyout pin, for example): nothing to trade
  const vol = x.rv !== null ? ` on ${x.rv.toFixed(1)}x normal volume` : "";
  if ((p - v) / atr > 4) return null; // stretched: don't chase
  let kind = "", entry = 0, stop = 0, target = 0, why = "";
  if (p >= hi - 0.6 * atr) {
    kind = "breakout"; entry = rnd(hi + Math.max(0.01, 0.1 * atr)); stop = rnd(Math.max(v - 0.1 * atr, entry - 2 * atr)); target = rnd(entry + 2 * (entry - stop));
    why = `Up ${chg.toFixed(1)}%${vol}, above VWAP ${money(v)} and pressing the day's high ${money(hi)}.`;
  } else if (p - v <= 1.2 * atr) {
    kind = "pullback"; entry = rnd(p); stop = rnd(v - 0.8 * atr); target = rnd(hi);
    if (!(entry > stop) || (target - entry) / (entry - stop) < 1.5) return null;
    why = `Up ${chg.toFixed(1)}%${vol} and pulling back to VWAP ${money(v)}.`;
  } else return null;
  if (!(entry - stop > 0)) return null;
  if ((entry - stop) / entry < 0.003 || (target - entry) / entry < 0.0075) return null; // stop inside the noise, or too little room to the target
  const score = (kind === "breakout" ? 3 : 2.4) + Math.min(x.rv || 1, 8) * 0.6 + Math.min(chg, 30) / 10 - sprPct * 200;
  return resize({ ...x, kind, mode: "std", grade: "B", entry, stop, target, shares: 0, dollars: 0, riskUsd: 0, capped: false, score, why }, risk, cap);
}
// The volume signals behind a runner: float rotation (share of the float traded today) and the last 15 minutes'
// volume against a normal 15 minutes (the 10-day average spread over a 390-minute session).
export function volSignals(x: Row) {
  const rot = x.vol && x.float ? x.vol / x.float : null;
  const surge = x.vol15 && x.avgVol ? x.vol15 / (x.avgVol * 15 / 390) : null;
  return { rot, surge, dvol: x.vol && x.p ? x.vol * x.p : null };
}
export function runnerQualifies(x: Row, o: RunnerOpts = RUNNER_DEFAULTS) {
  const v = volSignals(x);
  if ((x.chg ?? 0) < o.minChg) return { ok: false, reason: "chg", ...v };
  if (v.dvol === null || v.dvol < o.minDollarVol) return { ok: false, reason: "dollar_vol", ...v };
  const ok = (x.rv ?? 0) >= o.rvol || (v.rot ?? 0) >= o.rotation || (v.surge ?? 0) >= o.surge;
  return { ok, reason: ok ? "ok" : "volume", ...v };
}
function volText(x: Row, o: RunnerOpts) {
  const { rot, surge } = volSignals(x);
  if ((x.rv ?? 0) >= o.rvol) return `on ${(x.rv as number).toFixed(0)}x normal volume`;
  if (rot !== null && rot >= o.rotation) return `with ${rot >= 10 ? rot.toFixed(0) : rot.toFixed(1)}x its float traded today`;
  if (surge !== null && surge >= o.surge) return `on a volume burst (${surge.toFixed(0)}x the normal pace in the last 15 minutes)`;
  return `on ${(x.rv || 0).toFixed(1)}x normal volume`;
}
// Runner mode: wider stops, no fixed target (exits trail the move), and no buys while the stock is halted.
// Returns the reason when there's no setup, so every candidate the scanner sees can be logged and replayed.
export function runnerCheck(x: Row, risk: number, cap: number, o: RunnerOpts = RUNNER_DEFAULTS): { s: Setup | null; reason: string } {
  const p = x.p, v = x.vwap, hi = x.hi;
  if (!(p && v && hi)) return { s: null, reason: "no_data" };
  if (halted(x)) return { s: null, reason: "halted" };
  if (p <= v) return { s: null, reason: "below_vwap" };
  const atr = Math.max(x.atr || 0, p * 0.004), sprPct = x.spr && x.spr > 0 ? x.spr / p : 0, chg = (x.chg || 0) * 100;
  if (sprPct > (p < 2 ? o.maxSpreadLow : o.maxSpread)) return { s: null, reason: "spread" };
  if ((p - v) / atr > 6) return { s: null, reason: "extended" }; // too far above VWAP: wait for a pullback
  const tick = p < 1 ? 0.001 : 0.01; // stocks under $1 trade in fractions of a cent
  let kind = "", entry = 0, stop = 0;
  if (p >= hi - 0.8 * atr) { kind = "breakout"; entry = rnd(hi + Math.max(tick, 0.1 * atr)); stop = rnd(Math.max(v - 0.1 * atr, entry - (o.boStop ?? 2.5) * atr)); }
  else if (p - v <= 1.5 * atr) { kind = "pullback"; entry = rnd(p); stop = rnd(v - (o.pbStop ?? 0.8) * atr); }
  else return { s: null, reason: "no_setup" };
  if (kind === "breakout" && (o.boMaxChg ?? 0) > 0 && (x.chg ?? 0) >= (o.boMaxChg ?? 0)) return { s: null, reason: "late_breakout" }; // already up too far to chase a new high: wait for a pullback
  if (!(entry - stop > 0) || (entry - stop) / entry > 0.25 || (entry - stop) / entry < 0.005) return { s: null, reason: "stop_width" };
  const target = rnd(entry + 3 * (entry - stop)); // a marker for grading; the exit trails
  const flt = x.float ? `, ${compact(x.float)}-share float` : "";
  const why = `Up ${chg.toFixed(0)}% ${volText(x, o)}${flt}, ${kind === "breakout" ? `pressing the day's high ${money(hi)}` : `pulling back toward VWAP ${money(v)}`}.`;
  const { rot, surge } = volSignals(x);
  const score = 4 + Math.min(x.rv || 1, 20) * 0.3 + Math.min(chg, 100) / 20 + (x.float ? Math.max(0, (20e6 - x.float) / 20e6) : 0) - sprPct * 100
    + Math.min(rot ?? 0, 5) * 0.3 + Math.min(surge ?? 0, 50) / 25;
  return { s: resize({ ...x, kind, mode: "runner", grade: "R", entry, stop, target, shares: 0, dollars: 0, riskUsd: 0, capped: false, score, why }, risk, cap), reason: "ok" };
}
export function runnerSetup(x: Row, risk: number, cap: number, o: RunnerOpts = RUNNER_DEFAULTS): Setup | null { return runnerCheck(x, risk, cap, o).s; }
// Leveraged ETFs: only when the index fund behind them is clearly moving one way, and only as same-day trades.
export function etfSetup(x: Row | undefined, base: Row | undefined, dir: 1 | -1, risk: number, cap: number): Setup | null {
  if (!x || !base || !base.p || !base.vwap || base.chg === null) return null;
  const strong = dir === 1 ? base.p > base.vwap && base.chg >= 0.006 : base.p < base.vwap && base.chg <= -0.006;
  if (!strong || (x.rv ?? 0) < 1.2) return null;
  const s = setup({ ...x, rv: x.rv }, risk, cap);
  if (!s) return null;
  const e = ETFS[x.t];
  const why = `${base.t} is ${base.chg >= 0 ? "up" : "down"} ${Math.abs(base.chg * 100).toFixed(1)}% and ${dir === 1 ? "above" : "below"} its VWAP, a strong one-way day. ${x.t} moves ${e ? e.label : "3x the index"}. Same-day trade only.`;
  return { ...s, mode: "etf", why, score: s.score - 0.5 };
}
// A setups: a real news catalyst, 5x+ volume, a clean breakout, a tight spread and no share-offering news.
export function gradeOf(s: Setup): Grade {
  if (s.mode === "runner") return "R";
  if (s.mode === "std" && s.kind === "breakout" && (s.rv || 0) >= 5 && s.catalyst && !s.dilution && (!s.spr || s.spr / (s.p || 1) <= 0.004)) return "A";
  return "B";
}
export function rankScore(s: Setup) { return s.score + (s.grade === "A" ? 3 : 0) + (s.catalyst ? 1.5 : 0) - (s.dilution ? 3 : 0); }
function ago(min: number | null | undefined) { if (min === null || min === undefined) return ""; return min < 60 ? `${Math.max(1, Math.round(min))}m ago` : min < 48 * 60 ? `${Math.round(min / 60)}h ago` : `${Math.round(min / 1440)}d ago`; }
export function setupPing(x: Setup, paper: boolean, bp: number): Ping {
  const allIn = x.dollars >= bp * 0.95 && !paper;
  const sizeTxt = `Buy about ${shares(x.shares)} shares (${money(x.dollars, 0)}${allIn ? ", all your cash" : ""})`;
  const usd = (v: number) => money(v, Math.abs(v) < 10 ? 2 : 0);
  const lose = `if the stop hits you lose about ${usd(x.riskUsd)}`;
  const gain = x.mode === "runner" ? `no fixed target: I'll trail it and ping you when to sell (3R would be about +${usd(x.shares * (x.target - x.entry))})` : `at the target you make about ${usd(x.shares * (x.target - x.entry))}`;
  const label = x.mode === "runner" ? "RUNNER" : x.mode === "etf" ? "ETF BUY" : x.grade === "A" ? "A+ BUY" : "BUY setup";
  const where = x.kind === "breakout" ? `above ${money(x.entry)}` : `near ${money(x.entry)}`;
  const title = (paper ? "Paper " : "") + `${label}: ${x.t} ${where}`;
  const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? " No fresh news found: this is momentum only." : "";
  const warn = x.dilution ? ` Warning: recent share-offering news (${x.dilution}); offerings often cap or sink these moves.` : "";
  const halts = x.mode === "runner" ? " Runners can halt, and a halt can open past your stop." : "";
  const tail = paper ? ` Paper trade only: your buying power is ${money(bp)}.` : x.kind === "breakout" ? " I'll ping again the moment it breaks out." : "";
  return { t: x.t, kind: x.kind, priority: paper ? 2 : x.grade === "A" ? 5 : 4, tags: [x.mode === "runner" ? "rocket" : "chart_with_upwards_trend"], price: x.p, entry: x.entry, stop: x.stop, target: x.target, title,
    body: `${sizeTxt}. Stop ${money(x.stop)}${x.mode === "runner" ? "" : `, target ${money(x.target)}`}: ${lose}, ${gain}. ${x.why}${news}${warn}${halts}${tail}`,
    extra: { rv: x.rv, chg: x.chg, dollars: Math.round(x.dollars * 100) / 100, paper, mode: x.mode, grade: x.grade } };
}

// ---------- pre-market runner list (8:20 AM CT) ----------
export type Watch = Row & { score: number; pmRv: number | null; pmRot?: number | null; pmDv?: number | null; catalyst?: string | null; catalystSrc?: string | null; catalystAge?: number | null; dilution?: string | null; deal?: string | null; newsChecked?: boolean };
// Judged by TODAY's pre-market dollar volume and float rotation, not the stock's history: v9's 100K average-volume floor
// dropped NRSN (normally ~21K shares a day) the morning it traded 18M shares before the open and ran +330%.
export function premarketPick(rows: Row[], n = 3, minDollarVol = 500000): Watch[] {
  return rows.map((x) => ({ ...x, pmRv: x.pmVol && x.avgVol ? x.pmVol / x.avgVol : null, pmRot: x.pmVol && x.float ? x.pmVol / x.float : null, pmDv: x.pmVol && x.p ? x.pmVol * x.p : null }))
    .filter((x) => x.p && x.chg !== null && x.chg >= 0.08 && !noCall(x.t, x.name) && !halted(x) && (x.pmDv ?? 0) >= minDollarVol
      && ((x.pmRv === null && x.pmRot === null) || (x.pmRv ?? 0) >= 0.1 || (x.pmRot ?? 0) >= 0.1))
    .map((x) => ({ ...x, score: Math.min((x.chg || 0) * 100, 100) / 10 + Math.min(Math.max(x.pmRv || 0, x.pmRot || 0), 3) * 2.5 + (x.float && x.float < 20e6 ? 2 : 0) + (x.float && x.float < 5e6 ? 1 : 0)
      + Math.min(Math.max(Math.log10((x.pmDv || 1) / 1e5), 0), 3) }))
    .sort((a, b) => b.score - a.score).slice(0, n);
}
// Early heads-up (7:00-8:15 AM CT) on big pre-market runners: NRSN made its whole +330% move at 7:00 AM on Nov 25.
export function pmAlertPick(rows: Row[], minChg = 0.3, minDollarVol = 2_000_000): Watch[] {
  return premarketPick(rows, 50, minDollarVol).filter((x) => (x.chg || 0) >= minChg);
}
export function pmAlertPing(x: Watch): Ping {
  const bits: string[] = [];
  if (x.pmVol) bits.push(`${compact(x.pmVol)} shares${x.pmDv ? ` (${usdCompact(x.pmDv)})` : ""} traded since 4 AM ET`);
  if (x.float) bits.push(`${compact(x.float)}-share float`);
  const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? " No fresh news found: be careful, this may be pure hype." : "";
  const warn = x.dilution ? ` Share-offering news: ${x.dilution}.` : "";
  const lvl = x.pmHi && x.p && x.pmHi > x.p ? ` Key level: the pre-market high ${money(x.pmHi)}.` : "";
  return { t: x.t, kind: "pm_runner", priority: 4, tags: ["sunrise", "rocket"], price: x.p, title: `PRE-MARKET RUNNER: ${x.t} +${((x.chg || 0) * 100).toFixed(0)}% at ${money(x.p)}`,
    body: `${bits.join(", ")}.${news}${warn}${lvl} Pre-market is thin and fast: if you trade it before 8:30, use a limit order, keep it to half your cash at most, and know a fade can take 30% in minutes. Otherwise watch the open: I'll ping a setup after 8:35 if it holds.`,
    extra: { chg: x.chg } };
}
export function premarketPing(list: Watch[]): Ping {
  if (!list.length) return { t: "", kind: "tracking", priority: 2, tags: ["sunrise"], title: "Pre-market: no strong runners yet", body: "Nothing is up 8%+ on real volume before the open. I'll keep scanning after 8:35 and ping a setup the moment one qualifies." };
  const lines = list.map((x, i) => {
    const bits = [money(x.p), `up ${((x.chg || 0) * 100).toFixed(0)}%`];
    if (x.float) bits.push(`${compact(x.float)}-share float`);
    if (x.pmVol) bits.push(`${compact(x.pmVol)} shares traded pre-market${x.pmRv && x.pmRv >= 1 ? ` (${x.pmRv.toFixed(1)}x a normal day)` : x.pmRot && x.pmRot >= 0.2 ? ` (${x.pmRot.toFixed(1)}x its float)` : x.pmRv ? ` (${Math.round(x.pmRv * 100)}% of a normal day)` : ""}`);
    const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? " No fresh news found." : "";
    const warn = x.dilution ? ` Share-offering news: ${x.dilution}.` : "";
    const lvl = x.pmHi && x.p && x.pmHi >= x.p ? ` Key level: the pre-market high ${money(x.pmHi)}.` : "";
    return `${i + 1}) ${x.t} ${bits.join(", ")}.${news}${warn}${lvl}`;
  });
  return { t: "", kind: "tracking", priority: 3, tags: ["sunrise"], title: `Pre-market runners: ${list.map((x) => `${x.t} +${((x.chg || 0) * 100).toFixed(0)}%`).join(", ")}`,
    body: `${lines.join("\n")}\nNothing to buy yet. After 8:35 I'll ping a setup only if one breaks out on volume, with the exact amount, stop and target.` };
}

// Setups already sent: breakouts wait for price to clear the entry.
export type Armed = { t: string; kind: string; entry: number; stop: number; target: number; at: number; state: "armed" | "triggered" | "dead"; paper: boolean; mode?: Mode; risk?: number; dollars?: number; shares?: number };
export function armedSignals(a: Armed, x: Row | undefined, now: number, risk: number): Ping[] {
  if (a.state !== "armed" || !x || !x.p) return [];
  const p = x.p;
  if (p <= a.stop || now - a.at > 90 * 60000) { a.state = "dead"; return []; }
  if (p < a.entry) return [];
  a.state = "triggered";
  const size = a.dollars && a.shares ? `Buy about ${shares(a.shares)} shares (${money(a.dollars, 0)}); the stop costs about ${money(a.risk ?? risk, (a.risk ?? risk) < 10 ? 2 : 0)}.` : `Size it so the stop costs about ${money(a.risk ?? risk)}.`;
  const exit = a.mode === "runner" ? "No fixed target: I'll trail it and tell you when to sell." : `Target ${money(a.target)}. Once you buy, I'll track it and tell you when to sell.`;
  return [{ t: a.t, kind: "triggered", priority: a.paper ? 2 : 5, quiet: a.paper, tags: ["rotating_light"], price: p, entry: a.entry, stop: a.stop, target: a.target,
    title: `TRIGGERED: ${a.t} broke ${money(a.entry)}`, body: `Now ${money(p)}. Stop ${money(a.stop)}. ${size} ${exit}` }];
}

// ---------- positions ----------
export type Pos = { t: string; qty: number; today: number; avg: number | null };
// Shares carried from a previous day make it a swing position; a position opened today is a day trade.
export function isSwing(p: Pos) { return p.qty - p.today > 1e-6; }

// Sell warnings on swing positions (like NVDA). Each kind fires at most once a day per ticker (the caller dedupes).
// When the morning edition has set an exit for the holding (sell on a close below a level), the pings follow that plan:
// a heads-up when it trades under the level, and a sell ping 15 minutes before the close if it's still under.
export type DeskExit = { exit: number };
export function clock(mins: number) { const h = Math.floor(mins / 60), m = mins % 60; return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; }
export function holdSignals(p: Pos, x: Row | undefined, prevLow: number | null, lossPct: number, open: boolean, desk: DeskExit | null = null, mins = 0, closeMins = 900): Ping[] {
  if (noCall(p.t, x?.name) || !x || !x.p) return [];
  const out: Ping[] = [], price = x.p;
  const fromCost = p.avg ? (price / p.avg - 1) * 100 : null;
  const line = p.avg ? rnd(p.avg * (1 - lossPct / 100)) : null;
  const exit = desk && desk.exit > 0 ? desk.exit : null;
  const costTxt = fromCost !== null ? ` You're ${fromCost >= 0 ? "up" : "down"} ${Math.abs(fromCost).toFixed(1)}% from your ${money(p.avg)} cost.` : "";
  if (open && prevLow && x.vwap && price < prevLow && price < x.vwap) {
    out.push({ t: p.t, kind: "below_prev_low", priority: exit ? 3 : 4, tags: ["warning"], price, title: exit ? `${p.t} broke yesterday's low` : `Sell warning: ${p.t} broke yesterday's low`,
      body: `${p.t} ${money(price)} is under yesterday's low ${money(prevLow)} and below VWAP ${money(x.vwap)}, so sellers are in control.${costTxt}` +
        (exit ? ` The desk's exit is a close below ${money(exit)}.` : line && price > line ? ` If you'd rather not ride it down to your ${money(line)} loss line, this is the spot to sell.` : " Decide your exit now and don't add to it.") });
  }
  if (exit) {
    if (open && price < exit) {
      out.push({ t: p.t, kind: "loss_line", priority: 4, tags: ["warning"], price, title: `${p.t} is under the desk's ${money(exit)} exit`,
        body: `${p.t} ${money(price)}.${costTxt} The plan is to sell on a close below ${money(exit)}, not on an intraday dip. If it's still below at ${clock(closeMins - 15)}, I'll ping you to sell before the bell.` });
    }
    if (open && mins >= closeMins - 15 && price < exit) {
      out.push({ t: p.t, kind: "closeout", priority: 5, tags: ["rotating_light"], price, title: `SELL ${p.t} before the close`,
        body: `${p.t} ${money(price)} is still below the desk's ${money(exit)} exit with 15 minutes left. That's the plan's exit: sell before ${clock(closeMins)}.` });
    }
  } else if (fromCost !== null && line && fromCost <= -lossPct) {
    out.push({ t: p.t, kind: "loss_line", priority: 5, tags: ["rotating_light"], price, title: `Loss line hit: ${p.t} down ${Math.abs(fromCost).toFixed(1)}%`,
      body: `${p.t} is ${money(price)}, under your ${money(line)} loss line (${lossPct}% below your ${money(p.avg)} cost). Sell, or set a hard stop now. Don't average down.` });
  }
  if (x.chg !== null && x.chg <= -0.04) {
    out.push({ t: p.t, kind: "drop4", priority: 4, tags: ["chart_with_downwards_trend"], price, title: `${p.t} down ${Math.abs(x.chg * 100).toFixed(1)}% today`,
      body: `${p.t} ${money(price)}, ${(x.chg * 100).toFixed(1)}% vs yesterday's close.${costTxt} Check the news before you act; the hourly desk check will weigh in.` +
        (exit ? ` The desk's exit is a close below ${money(exit)}.` : line && price > line ? ` Your loss line is ${money(line)}.` : "") });
  }
  return out;
}

// Day trades: positions opened today get a stop, a breakeven move at +1R, a target (runners have none), a trailing stop
// that rides the move up, and a close-out reminder.
// Runner exits in R multiples (Lab v11, tunable through ledger.kv 'config'): stop to breakeven at +be R, sell half at +part R and keep
// the rest's stop at +keep R or better, then trail trailAtr ATR under the high from +trailFrom R. The defaults are his v10 rules.
export type RunnerExit = { be: number; part: number; keep: number; trailFrom: number; trailAtr: number };
export const RUNNER_EXIT: RunnerExit = { be: 1, part: 2, keep: 0.5, trailFrom: 1.5, trailAtr: 2.5 };
const fmtR = (n: number) => String(Math.round(n * 10) / 10);
export type Trade = { t: string; avg: number; stop: number; target: number; r1: number; be: boolean; tgtHit: boolean; done: boolean; closeWarned: boolean; src: "setup" | "auto"; mode?: Mode; hi?: number; trail?: number; atr?: number; lastTrail?: number; ex?: RunnerExit; re?: boolean };
// opts (Lab v13): a re-entry gets fresh levels from today's volatility but keeps its setup's mode (and a runner's exits).
export function newTrade(p: Pos, x: Row | undefined, plan: { stop: number; target: number; mode?: Mode } | null, ex?: RunnerExit, opts: { mode?: Mode; re?: boolean } = {}): Trade | null {
  if (!p.avg) return null;
  const avg = p.avg, atr = (x && x.atr) || 0, mode = plan?.mode || opts.mode || "std";
  if (plan && plan.stop < avg) {
    const r = avg - plan.stop, rx = mode === "runner" && ex ? { ...ex } : undefined;
    return { t: p.t, avg, stop: plan.stop, target: plan.target > avg + 0.5 * r ? plan.target : rnd(avg + 2 * r), r1: rnd(avg + (rx ? rx.be : 1) * r), be: false, tgtHit: false, done: false, closeWarned: false, src: "setup", mode, hi: avg, trail: plan.stop, atr, lastTrail: plan.stop, ...(rx ? { ex: rx } : {}) };
  }
  const a = Math.max(atr, avg * 0.002);
  const r = Math.max(2 * a, avg * 0.01), rx = mode === "runner" && ex ? { ...ex } : undefined;
  return { t: p.t, avg, stop: rnd(avg - r), target: rnd(avg + 2 * r), r1: rnd(avg + (rx ? rx.be : 1) * r), be: false, tgtHit: false, done: false, closeWarned: false, src: "auto", mode, hi: avg, trail: rnd(avg - r), atr, lastTrail: rnd(avg - r),
    ...(rx ? { ex: rx } : {}), ...(opts.re ? { re: true } : {}) };
}
// Re-entries (Lab v13): a setup armed before an earlier trade on the same ticker closed today is stale. PDC on Nov 27: the re-entry
// at $0.79 kept the 9:32 setup's $0.65 stop, an 18% risk. A re-entry gets fresh levels instead (newTrade's auto levels).
export function planFor(armed: Armed[], t: string, closedAt?: number | null): { plan: { stop: number; target: number; mode?: Mode } | null; mode?: Mode; re: boolean } {
  const a = armed.filter((z) => z.t === t).pop();
  if (!a) return { plan: null, re: false };
  if (closedAt && a.at <= closedAt) return { plan: null, mode: a.mode, re: true };
  return { plan: { stop: a.stop, target: a.target, mode: a.mode }, mode: a.mode, re: false };
}
export function trackingPing(tr: Trade): Ping {
  const exit = tr.mode === "runner" ? "No fixed target: the stop trails the move up" : `target ${money(tr.target)}, then the stop trails the move up`;
  return { t: tr.t, kind: "tracking", priority: 3, tags: ["eyes"], price: tr.avg, entry: tr.avg, stop: tr.stop, target: tr.target, title: `Tracking your ${tr.t} trade`,
    body: `You're in at ${money(tr.avg)}. Stop ${money(tr.stop)}, ${exit}${tr.re ? " (fresh levels for this re-entry, set from today's volatility: the earlier setup's stop no longer fits)" : tr.src === "auto" ? " (levels set from today's volatility)" : " (levels from the setup)"}. I'll ping you when to sell.` };
}
export function trailLevel(tr: Trade): number {
  const r = Math.max(tr.avg - tr.stop, tr.avg * 0.002), atr = Math.max(tr.atr || 0, tr.avg * 0.002), hi = tr.hi ?? tr.avg, runner = tr.mode === "runner";
  const ex = runner ? { ...RUNNER_EXIT, ...(tr.ex || {}) } : null;
  let trail = Math.max(tr.trail ?? tr.stop, tr.stop);
  if (hi >= tr.r1) trail = Math.max(trail, tr.avg);                                 // +1R (runners: +be R): never let it turn into a loss
  if (!runner && hi >= tr.target) trail = Math.max(trail, rnd(tr.avg + r));         // target: lock in +1R
  if (ex && tr.tgtHit) trail = Math.max(trail, rnd(tr.avg + ex.keep * r));          // runner sold half at +2R: the rest keeps +0.5R
  if (hi >= tr.avg + (ex ? ex.trailFrom : 1.5) * r) trail = Math.max(trail, rnd(hi - (ex ? ex.trailAtr : 2) * atr)); // then ride under the high
  return trail;
}
export function dayTradeSignals(tr: Trade, x: Row | undefined, mins: number, closeMins: number): Ping[] {
  if (!x || !x.p) return [];
  const p = x.p, out: Ping[] = [];
  if (x.atr) tr.atr = x.atr;
  tr.hi = Math.max(tr.hi ?? tr.avg, p);
  const runner = tr.mode === "runner", ex = { ...RUNNER_EXIT, ...(tr.ex || {}) };
  const r = Math.max(tr.avg - tr.stop, tr.avg * 0.002), atr = Math.max(tr.atr || 0, tr.avg * 0.002);
  const trail = tr.trail = trailLevel(tr);
  const base = { t: tr.t, price: p, entry: tr.avg, stop: trail, target: tr.target };
  const move = (q: number) => `${q >= tr.avg ? "up" : "down"} ${money(Math.abs(q - tr.avg))} a share (${q >= tr.avg ? "+" : ""}${((q / tr.avg - 1) * 100).toFixed(1)}%)`;
  if (!tr.done) {
    if (trail > tr.stop + 1e-9 && p <= trail) {
      tr.done = true;
      if (p <= tr.avg) out.push({ ...base, kind: "be_exit", priority: 5, tags: ["warning"], title: `Exit ${tr.t}: back to your entry`, body: `${tr.t} ${money(p)} came back to your ${money(tr.avg)} entry after running to ${money(tr.hi)}. Sell now so a winner doesn't turn into a loss.` });
      else out.push({ ...base, kind: "be_exit", priority: 5, tags: ["moneybag"], title: `SELL ${tr.t}: trailing stop hit`, body: `${tr.t} ${money(p)} dropped to its ${money(trail)} trailing stop after topping at ${money(tr.hi)}. You're ${move(p)} from your ${money(tr.avg)} entry. Take the profit now.` });
    } else if (p <= tr.stop) {
      tr.done = true;
      out.push({ ...base, kind: "stop", priority: 5, tags: ["rotating_light"], title: `SELL ${tr.t}: stop hit`, body: `${tr.t} ${money(p)} hit your ${money(tr.stop)} stop (you bought at ${money(tr.avg)}). Get out now: a small loss was the plan, a big one isn't.` });
    } else if (runner && !tr.tgtHit && p >= tr.avg + ex.part * r) {
      // Low-float runners spike and fade fast (NRSN gave back 60% from its high on Nov 25): bank half at +2R.
      tr.tgtHit = true; tr.be = true;
      const keep = tr.trail = trailLevel(tr);
      tr.lastTrail = keep;
      out.push({ ...base, stop: keep, kind: "target", priority: 5, tags: ["moneybag"], title: `TAKE SOME PROFIT: ${tr.t} up ${fmtR(ex.part)}R`, body: `${tr.t} ${money(p)}, ${move(p)} from your ${money(tr.avg)} entry. Sell half now to lock it in. Keep a stop at ${money(keep)} on the rest (still a winner if it hits); I'll trail it up and ping you when the move ends.` });
    } else if (!runner && !tr.tgtHit && p >= tr.target) {
      tr.tgtHit = true; tr.be = true; tr.lastTrail = trail;
      out.push({ ...base, kind: "target", priority: 5, tags: ["moneybag"], title: `TAKE PROFIT: ${tr.t} hit ${money(tr.target)}`, body: `${tr.t} ${money(p)}, ${move(p)} from your ${money(tr.avg)} entry. Sell at least half now. Keep a stop at ${money(trail)} on the rest (locks in +1R); I'll trail it up and ping you when the move ends.` });
    } else if (!tr.be && p >= tr.r1) {
      tr.be = true; tr.lastTrail = Math.max(tr.lastTrail ?? 0, tr.avg);
      out.push({ ...base, kind: "breakeven", priority: 3, tags: ["shield"], title: `${tr.t} is working: move your stop up`, body: `${tr.t} ${money(p)} is up ${runner ? fmtR(ex.be) : "1"}R. Move your stop to ${money(tr.avg)} (your entry) so this can't turn into a loss.${runner ? " No fixed target: I'll trail it from here." : ` Target ${money(tr.target)}.`}` });
    } else if ((tr.tgtHit || (runner && tr.hi >= tr.avg + ex.trailFrom * r)) && trail - (tr.lastTrail ?? tr.stop) >= Math.max(r, 1.5 * atr)) {
      tr.lastTrail = trail;
      out.push({ ...base, kind: "breakeven", priority: 3, tags: ["arrow_up"], title: `Raise your ${tr.t} stop to ${money(trail)}`, body: `${tr.t} ${money(p)}, high ${money(tr.hi)}. A stop at ${money(trail)} locks in ${money(trail - tr.avg)} a share. I'll ping you to sell if it drops there.` });
    }
  }
  if (!tr.closeWarned && mins >= closeMins - 15) {
    tr.closeWarned = true;
    out.push({ ...base, kind: "closeout", priority: 4, tags: ["alarm_clock"], title: `Close ${tr.t} before the bell`, body: `The market closes in 15 minutes. ${tr.t} is ${money(p)}, ${move(p)} from your ${money(tr.avg)} entry. Day trades shouldn't ride overnight.` });
  }
  return out;
}

// A position seen for the first time (Lab v13): one tracking ping, unless it is already through its stop (or trail), in which case
// the SELL ping goes out alone. PDC on Nov 27 got "Tracking your trade" and "SELL: stop hit" in the same minute.
export function openTradePings(tr: Trade, x: Row | undefined, mins: number, closeMins: number): Ping[] {
  const w = dayTradeSignals(tr, x, mins, closeMins);
  if (w.some((z) => z.kind === "stop" || z.kind === "be_exit")) return w;
  return [trackingPing(tr), ...w];
}

// ---------- quotes (the 15-second checks) ----------
export function quoteRows(res: any, atr: Record<string, number> = {}): Row[] {
  const list = res?.data?.results || res?.results || [];
  const out: Row[] = [];
  for (const it of Array.isArray(list) ? list : []) {
    const q = it?.quote || it;
    const t = String(q?.symbol || "").toUpperCase();
    if (!t) continue;
    const reg = num(q.last_trade_price), ext = num(q.last_non_reg_trade_price);
    const tr = Date.parse(q.venue_last_trade_time || "") || 0, te = Date.parse(q.venue_last_non_reg_trade_time || "") || 0;
    const p = ext !== null && te > tr ? ext : reg;
    const prev = num(q.adjusted_previous_close);
    out.push({ t, name: "", p, chg: p && prev ? p / prev - 1 : null, rv: null, vwap: null, hi: null, lo: null, spr: null, atr: atr[t] ?? null, pl: null, status: q.state && q.state !== "active" ? String(q.state) : null });
  }
  return out;
}

// ---------- news (headlines from public RSS feeds) ----------
export type NewsItem = { title: string; desc: string; at: number | null; src: string };
export type News = { catalyst: string | null; src: string | null; ageMin: number | null; dilution: string | null; deal: string | null };
function decode(s: string) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}
function tag(block: string, name: string) { const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i")); return m ? decode(m[1]) : ""; }
export function parseRss(xml: string, feed: string): NewsItem[] {
  const out: NewsItem[] = [];
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const b = m[1];
    let title = tag(b, "title"), src = tag(b, "source") || feed;
    const dash = title.lastIndexOf(" - ");
    if (feed === "Google News" && dash > 20) { if (!tag(b, "source")) src = title.slice(dash + 3); title = title.slice(0, dash); }
    const at = Date.parse(tag(b, "pubDate"));
    if (title || tag(b, "description")) out.push({ title, desc: tag(b, "description").slice(0, 600), at: isFinite(at) ? at : null, src });
  }
  return out;
}
const CATALYST = /\b(announc\w*|reports?|reported|results?|revenue|earnings|guidance|fda|approv\w*|clearance|trial|data|contract|award\w*|orders?|partner\w*|agreement|acquisi\w*|acquires?|merger|buyout|deal|licens\w*|patent|launch\w*|upgrade\w*|raises?|record|wins?|selected|grant\w*|soars?|surges?|jumps?)\b/i;
// Buyouts pin the target's price near the deal price, so they are never momentum trades.
const DEAL = /\b(to acquire|acquisition of|acquired by|to be acquired|agrees? to be acquired|buyout|take[- ]private|go(?:ing)?[- ]private|merger agreement|definitive (?:merger )?agreement|per share in cash|all[- ]cash (?:deal|transaction|offer)|tender offer)\b/i;
const DILUTION = /\b(public offering|registered direct|private placement|pricing of|priced at|warrants?|at-the-market|ATM program|shelf registration|dilut\w*|reverse (stock )?split|S-1|S-3|424B\d?)\b/i;
export function classifyNews(items: NewsItem[], t: string, name: string, now: number): News {
  const word = (name || "").split(/[\s,.]+/).find((w) => w.length >= 4 && !/^(the|inc|corp|holdings|group|company|technologies)$/i.test(w));
  const tickerRe = new RegExp(`\\b${t.replace(/[^A-Z0-9.]/gi, "")}\\b`);
  const rel = items.filter((i) => tickerRe.test(i.title + " " + i.desc) || (word ? new RegExp(`\\b${word.replace(/[^\w]/g, "")}\\b`, "i").test(i.title) : false))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const age = (i: NewsItem) => (i.at ? (now - i.at) / 60000 : null);
  const fresh = rel.filter((i) => i.at !== null && now - i.at <= 36 * 3600000 && now - i.at >= -3600000);
  const dil = rel.find((i) => i.at !== null && now - i.at <= 72 * 3600000 && DILUTION.test(i.title + " " + i.desc));
  const cat = fresh.find((i) => !DILUTION.test(i.title) && CATALYST.test(i.title + " " + i.desc)) || null;
  const deal = rel.find((i) => i.at !== null && now - i.at <= 72 * 3600000 && DEAL.test(i.title)) || null;
  const short = (s: string) => (s.length > 110 ? s.slice(0, 107).replace(/\s+\S*$/, "") + "…" : s);
  return { catalyst: cat ? `"${short(cat.title || cat.desc)}"` : null, src: cat ? cat.src : null, ageMin: cat ? age(cat) : null, dilution: dil ? short(dil.title || dil.desc) : null, deal: deal ? short(deal.title) : null };
}

// ---------- replay: rerun the runner rules on a past day's 1-minute bars (for the nightly Lab) ----------
// Bar-level, conservative: inside a bar the low is assumed to come before the high, so stops hit first.
export type Bar = { at: number; o: number; h: number; l: number; c: number; v: number; s: string };
export function barsFrom(res: any): Record<string, Bar[]> {
  const list = res?.data?.results || res?.results || [];
  const out: Record<string, Bar[]> = {};
  for (const r of Array.isArray(list) ? list : []) {
    const t = String(r?.symbol || "").toUpperCase();
    if (!t) continue;
    out[t] = (Array.isArray(r.bars) ? r.bars : []).filter((b: any) => !b.interpolated)
      .map((b: any) => ({ at: Date.parse(b.begins_at), o: +b.open_price, h: +b.high_price, l: +b.low_price, c: +b.close_price, v: +b.volume || 0, s: String(b.session || "") }))
      .filter((b: Bar) => isFinite(b.at) && b.h > 0);
  }
  return out;
}
// Central-time minutes for a day's bars from one offset (fast: no date formatting per bar; no DST change during market hours).
function dayClock(bars: Bar[]) {
  if (!bars.length) return (_at: number) => 0;
  const u0 = new Date(bars[0].at), off = ctNow(u0).mins - (u0.getUTCHours() * 60 + u0.getUTCMinutes());
  return (at: number) => { const u = new Date(at); return (((u.getUTCHours() * 60 + u.getUTCMinutes() + off) % 1440) + 1440) % 1440; };
}
const hmOf = (mins: number) => { const h = Math.floor(mins / 60) % 24, m = mins % 60; return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
export function replaySummary(bars: Bar[], prev: number) {
  const pre = bars.filter((b) => b.s === "pre"), reg = bars.filter((b) => b.s === "reg"), mm = dayClock(bars), ctHm = (at: number) => hmOf(mm(at));
  let pmHi = 0, pmHiAt = "", pmVol = 0, hod = 0, hodAt = "", hodIdx = -1, cum = 0;
  for (const b of pre) { pmVol += b.v; if (b.h > pmHi) { pmHi = b.h; pmHiAt = ctHm(b.at); } }
  reg.forEach((b, i) => { if (b.h > hod) { hod = b.h; hodAt = ctHm(b.at); hodIdx = i; } });
  const crosses: Record<string, { at: string; p: number; vol: number }> = {};
  for (const b of bars) {
    cum += b.v;
    for (const k of [10, 20, 30, 50, 100]) { const lvl = prev * (1 + k / 100); if (!crosses[k] && b.h >= lvl) crosses[k] = { at: ctHm(b.at), p: rnd(lvl), vol: cum }; }
  }
  return { prev, pmHi: pmHi || null, pmHiAt: pmHiAt || null, pmVol, open: reg.length ? reg[0].o : null, hod: hod || null, hodAt: hodAt || null,
    close: reg.length ? reg[reg.length - 1].c : null, lowAfterHod: hodIdx >= 0 ? Math.min(...reg.slice(hodIdx).map((b) => b.l)) : null, regVol: reg.reduce((a, b) => a + b.v, 0), crosses };
}
export type SimResult = { filled: boolean; reason?: string; detectAt?: string; detectP?: number; kind?: string; entry?: number; stop?: number; fillAt?: string; fillP?: number; exitAt?: string; exitP?: number; exitWhy?: string; r?: number; pct?: number; partial?: boolean };
// Exit and re-entry options for the Lab's A/B replays (Lab v11). The defaults are the live runner rules (RUNNER_EXIT) and one trade.
export type ExitOpts = RunnerExit & { trades: number; rearm: number };
export const EXIT_DEFAULTS: ExitOpts = { ...RUNNER_EXIT, trades: 1, rearm: 90 };
// The trades the live rules would have produced: qualify (runnerQualifies) from 8:35 to 30 minutes before the close,
// arm the runner setup (runnerCheck; breakouts wait up to 90 minutes for a fill, die at the stop), then manage it like
// dayTradeSignals (stop, breakeven at +be R, half off at +part R with the rest kept at +keep R or better, trail trailAtr ATR
// under the high from +trailFrom R, out 15 minutes before the close). With trades > 1 the same ticker can be armed again
// `rearm` minutes after the last filled setup was armed (the live scanner skips a ticker for 90 minutes after a ping).
// The ATR is estimated from 1-minute true ranges x 2.24 (about a 5-minute ATR). Always returns at least one result.
export function replayTrades(bars: Bar[], prev: number, info: { float: number | null; avgVol: number | null }, o: RunnerOpts = RUNNER_DEFAULTS, closeMins = 900, xo: Partial<ExitOpts> = {}): SimResult[] {
  const xp: ExitOpts = { ...EXIT_DEFAULTS, ...xo }, mm = dayClock(bars), ctHm = (at: number) => hmOf(mm(at));
  const maxTrades = Math.max(1, Math.min(5, Math.round(xp.trades)));
  let cumV = 0, pv = 0, hod = 0, lastArm = -1e9, prevC: number | null = null, blockTo = -1e9;
  let detectAt: string | undefined, detectP: number | undefined;
  const trs: number[] = [], recent: { m: number; v: number }[] = [], out: SimResult[] = [];
  let pending: { kind: string; entry: number; stop: number; m: number } | null = null;
  let tr: { kind: string; entry: number; stop: number; r: number; hi: number; trail: number; partial: boolean; fillAt: string; fillP: number; m: number } | null = null;
  // Records the open trade's exit; true when no more trades are allowed.
  const close = (b: Bar, exitP: number, exitWhy: string): boolean => {
    const t = tr!, rr = (exitP - t.entry) / t.r, r = t.partial ? 0.5 * xp.part + 0.5 * rr : rr;
    out.push({ filled: true, detectAt, detectP, kind: t.kind, entry: t.entry, stop: t.stop, fillAt: t.fillAt, fillP: t.fillP, exitAt: ctHm(b.at), exitP: rnd(exitP), exitWhy, r: Math.round(r * 100) / 100, pct: Math.round(r * t.r / t.entry * 1000) / 10, partial: t.partial });
    blockTo = t.m + xp.rearm; tr = null;
    return out.length >= maxTrades;
  };
  for (const b of bars) {
    const m = mm(b.at);
    cumV += b.v; pv += b.v * (b.h + b.l + b.c) / 3;
    trs.push(prevC === null ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - prevC), Math.abs(b.l - prevC))); if (trs.length > 14) trs.shift();
    prevC = b.c;
    recent.push({ m, v: b.v }); while (recent.length && recent[0].m <= m - 15) recent.shift();
    if (b.s !== "reg") continue;
    const atr = Math.max(trs.reduce((a, q) => a + q, 0) / trs.length * 2.24, b.c * 0.004);
    hod = Math.max(hod, b.h);
    if (tr) {
      const lvl = Math.max(tr.stop, tr.trail);
      if (b.l <= lvl) { if (close(b, Math.min(lvl, b.o), lvl > tr.stop + 1e-9 ? "trail" : "stop")) return out; continue; }
      tr.hi = Math.max(tr.hi, b.h);
      if (!tr.partial && tr.hi >= tr.entry + xp.part * tr.r) tr.partial = true;
      let t = tr.trail;
      if (tr.hi >= tr.entry + xp.be * tr.r) t = Math.max(t, tr.entry);
      if (tr.partial) t = Math.max(t, tr.entry + xp.keep * tr.r);
      if (tr.hi >= tr.entry + xp.trailFrom * tr.r) t = Math.max(t, tr.hi - xp.trailAtr * atr);
      tr.trail = t;
      if (m >= closeMins - 15) { close(b, b.c, "close"); return out; }
      continue;
    }
    if (pending) {
      if (b.l <= pending.stop || m - pending.m > 90) pending = null;
      else if (b.h >= pending.entry) {
        const fillP = Math.max(pending.entry, b.o);
        tr = { kind: pending.kind, entry: fillP, stop: pending.stop, r: fillP - pending.stop, hi: Math.max(fillP, b.c), trail: pending.stop, partial: false, fillAt: ctHm(b.at), fillP, m: pending.m };
        pending = null;
        continue;
      }
    }
    if (pending || m < 515 || m >= closeMins - 30) continue;
    // Lab v13: only what the live runner scan can see (price inside minPrice-maxPrice, float at most 20M; an unknown float passes).
    if (b.c < o.minPrice || b.c > o.maxPrice || (info.float !== null && info.float > RUNNER_MAX_FLOAT)) continue;
    const vwap = cumV ? pv / cumV : b.c;
    const x: Row = { t: "SIM", name: "", p: b.c, chg: b.c / prev - 1, rv: info.avgVol ? cumV / info.avgVol : null, vwap, hi: hod, lo: null, spr: 0, atr, pl: null,
      float: info.float, vol: cumV, vol15: recent.reduce((a, r) => a + r.v, 0), avgVol: info.avgVol, status: "Regular" };
    if (!runnerQualifies(x, o).ok) continue;
    if (detectAt === undefined) { detectAt = ctHm(b.at); detectP = b.c; }
    if (m - lastArm < 2 || m < blockTo) continue;
    const c = runnerCheck(x, 5, 1e9, o);
    if (!c.s) continue;
    lastArm = m;
    if (c.s.kind === "breakout") pending = { kind: "breakout", entry: c.s.entry, stop: c.s.stop, m };
    else tr = { kind: "pullback", entry: c.s.entry, stop: c.s.stop, r: c.s.entry - c.s.stop, hi: c.s.entry, trail: c.s.stop, partial: false, fillAt: ctHm(b.at), fillP: c.s.entry, m };
  }
  if (tr && bars.length) close(bars[bars.length - 1], bars[bars.length - 1].c, "end of data");
  if (!out.length) out.push({ filled: false, reason: detectAt ? "setup never filled" : "never qualified", detectAt, detectP });
  return out;
}
// The first trade only (what /replay has always reported as `sim`).
export function replaySim(bars: Bar[], prev: number, info: { float: number | null; avgVol: number | null }, o: RunnerOpts = RUNNER_DEFAULTS, closeMins = 900, xo: Partial<ExitOpts> = {}): SimResult {
  return replayTrades(bars, prev, info, o, closeMins, { ...xo, trades: 1 })[0];
}
// One summary line per rule variant: trades, wins (> +0.05R), losses (< -0.05R), total and average R, and the worst trade.
export function replayAgg(sims: SimResult[][]) {
  const rs = sims.flat().filter((s) => s.filled && typeof s.r === "number").map((s) => s.r as number);
  const total = rs.reduce((a, b) => a + b, 0);
  return { trades: rs.length, wins: rs.filter((r) => r > 0.05).length, losses: rs.filter((r) => r < -0.05).length, totalR: Math.round(total * 100) / 100,
    avgR: rs.length ? Math.round(total / rs.length * 100) / 100 : null, worst: rs.length ? Math.min(...rs) : null };
}
// ---------- grading pings (Lab v13): each setup ping scored on the day's 1-minute bars, as if he took it exactly as pinged ----------
// Breakouts fill when a bar trades through the entry within 90 minutes of the ping (not in the last 20 minutes) and die if the stop
// trades first; pullbacks fill at the ping's entry. Then the live exits: the stop, breakeven at +1R (runners +be R), half off at the
// target (runners at +part R, the rest kept at +keep R; standard setups lock +1R), a trail under the high (standard 2 ATR from +1.5R,
// runners trailAtr from +trailFrom R), out 15 minutes before the close. Conservative inside a bar: the low comes before the high.
export type PingGrade = { outcome: "win" | "loss" | "scratch" | "no_fill" | "no_data"; r: number | null; why: string; fillAt?: string; fillP?: number; exitAt?: string; exitP?: number; mfeR?: number; partial?: boolean };
export type PingToGrade = { kind: string; entry: number; stop: number; target: number | null; at: number; runner: boolean };
export function gradePing(bars: Bar[], g: PingToGrade, closeMins = 900, xo: Partial<ExitOpts> = {}): PingGrade {
  if (!bars.some((b) => b.s === "reg")) return { outcome: "no_data", r: null, why: "no bars" };
  if (!(g.entry > g.stop)) return { outcome: "no_data", r: null, why: "bad levels" };
  const xp: ExitOpts = { ...EXIT_DEFAULTS, ...xo }, mm = dayClock(bars), ctHm = (at: number) => hmOf(mm(at)), pingM = mm(g.at);
  const be = g.runner ? xp.be : 1, from = g.runner ? xp.trailFrom : 1.5, trailAtr = g.runner ? xp.trailAtr : 2;
  const start = Math.floor(g.at / 60000) * 60000 + 60000; // the first full minute after the ping
  const trs: number[] = [];
  let prevC: number | null = null, tr: { entry: number; r: number; hi: number; trail: number; partial: boolean; fillAt: string; fillP: number } | null = null;
  const done = (b: Bar, exitP: number, why: string): PingGrade => {
    const t = tr!, rr = (exitP - t.entry) / t.r, half = g.runner ? xp.part : g.target !== null ? (g.target - t.entry) / t.r : 0;
    const r = Math.round((t.partial ? 0.5 * half + 0.5 * rr : rr) * 100) / 100;
    return { outcome: r > 0.05 ? "win" : r < -0.05 ? "loss" : "scratch", r, why, fillAt: t.fillAt, fillP: rnd(t.fillP), exitAt: ctHm(b.at), exitP: rnd(exitP), mfeR: Math.round((t.hi - t.entry) / t.r * 100) / 100, partial: t.partial };
  };
  for (const b of bars) {
    trs.push(prevC === null ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - prevC), Math.abs(b.l - prevC))); if (trs.length > 14) trs.shift();
    prevC = b.c;
    if (b.s !== "reg" || b.at < start) continue;
    const m = mm(b.at), atr = Math.max(trs.reduce((a, q) => a + q, 0) / trs.length * 2.24, b.c * (g.runner ? 0.004 : 0.002));
    if (!tr) {
      if (g.kind === "breakout") {
        if (m - pingM > 90 || m >= closeMins - 20) return { outcome: "no_fill", r: null, why: "never broke out in time" };
        if (b.l <= g.stop) return { outcome: "no_fill", r: null, why: "hit the stop before breaking out" };
        if (b.h < g.entry) continue;
        const fillP = Math.max(g.entry, b.o);
        tr = { entry: fillP, r: fillP - g.stop, hi: Math.max(fillP, b.c), trail: g.stop, partial: false, fillAt: ctHm(b.at), fillP };
        continue;
      }
      tr = { entry: g.entry, r: g.entry - g.stop, hi: g.entry, trail: g.stop, partial: false, fillAt: ctHm(g.at), fillP: g.entry };
    }
    const lvl = Math.max(g.stop, tr.trail);
    if (b.l <= lvl) return done(b, Math.min(lvl, b.o), lvl > g.stop + 1e-9 ? "trail" : "stop");
    tr.hi = Math.max(tr.hi, b.h);
    if (!tr.partial && (g.runner ? tr.hi >= tr.entry + xp.part * tr.r : g.target !== null && g.target > tr.entry && tr.hi >= g.target)) tr.partial = true;
    let t = tr.trail;
    if (tr.hi >= tr.entry + be * tr.r) t = Math.max(t, tr.entry);
    if (tr.partial) t = Math.max(t, tr.entry + (g.runner ? xp.keep : 1) * tr.r);
    if (tr.hi >= tr.entry + from * tr.r) t = Math.max(t, tr.hi - trailAtr * atr);
    tr.trail = t;
    if (m >= closeMins - 15) return done(b, b.c, "close");
  }
  if (tr) return done(bars[bars.length - 1], bars[bars.length - 1].c, "end of data");
  return { outcome: "no_fill", r: null, why: "never broke out" };
}

// /replay?v=be:1.5,trailAtr:4~pbStop:1.5 → rule variants tried on top of the base rules, same tickers and day (at most 6).
// Entry keys: RunnerOpts plus pbStop/boStop/boMaxChg. Exit keys: ExitOpts. Unknown keys and non-numbers are ignored.
export function parseVariants(spec: string | null, max = 6): { name: string; ro: Partial<RunnerOpts>; xo: Partial<ExitOpts> }[] {
  if (!spec) return [];
  const rk = new Set([...Object.keys(RUNNER_DEFAULTS), "pbStop", "boStop", "boMaxChg"]), xk = new Set(Object.keys(EXIT_DEFAULTS));
  return spec.split("~").map((s) => s.trim()).filter(Boolean).slice(0, max).map((name) => {
    const ro: Record<string, number> = {}, xo: Record<string, number> = {};
    for (const kv of name.split(",")) {
      const [k, v] = kv.split(":").map((s) => s.trim()), n = num(v);
      if (!k || n === null) continue;
      if (rk.has(k)) ro[k] = n; else if (xk.has(k)) xo[k] = n;
    }
    return { name, ro: ro as Partial<RunnerOpts>, xo: xo as Partial<ExitOpts> };
  });
}

// ---------- clock ----------
let CT_FMT: Intl.DateTimeFormat | null = null;
export function ctNow(d = new Date()) {
  const f = CT_FMT ??= new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false });
  const o: Record<string, string> = {};
  for (const part of f.formatToParts(d)) o[part.type] = part.value;
  const h = parseInt(o.hour, 10) % 24, m = parseInt(o.minute, 10);
  return { date: `${o.year}-${o.month}-${o.day}`, wd: o.weekday, mins: h * 60 + m, hm: `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` };
}
// Times in minutes after midnight Central: pre-market checks 7:00–8:30, regular session 8:30–3:00 (12:00 on early-close days).
export function session(d = new Date()) {
  const c = ctNow(d);
  const close = EARLY.includes(c.date) ? 720 : 900;
  if (c.wd === "Sat" || c.wd === "Sun" || HOLIDAYS.includes(c.date)) return { open: false, pre: false, close, c };
  return { open: c.mins >= 510 && c.mins < close, pre: c.mins >= 420 && c.mins < 510, close, c };
}
