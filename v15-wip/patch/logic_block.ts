// ---------- v15 burst detector (Nov 29 2026; spec: ledger.files 'specs/burst-detector.md') ----------
// "It's moving NOW": a ping within a minute of a runner-universe stock exploding, in any session he can trade. A burst is up burstPct
// over the last burstWindow 1-minute candles on burstVolX times its normal volume (per candle, the burstBaseCandles before the window),
// with burstMinDollarVol traded (scanner dollars), still within 30% of the window high, and the last trade within 3% of the candle close
// (bad prints: POM's 6:02 AM spike to 37.19 on Nov 27). Calibration (5 days x 217 small caps, Nov 20-27): 26 trades, 54% winners,
// +11.7R, positive 4 of 5 days. The edge is speed: a limit anchored to the signal candle kept +11.7R where a market buy a minute late
// kept +3.4R, so the ping leads with the limit (+1% regular hours, +2% pre-market and after-hours) and he must not chase.
export type BurstSess = "pre" | "reg" | "post";
export type BurstCfg = { burst: boolean; burstWindow: number; burstPct: number; burstVolX: number; burstBaseCandles: number; burstMinDollarVol: number; burstScanPct: number;
  burstScanDollarVol: number; burstMinPrice: number; burstMaxPrice: number; burstMaxFloat: number; burstNearHigh: number; burstMaxPct: number; burstLastTol: number;
  burstMaxSpread: number; burstMax: number; burstGapMin: number; burstRealertPct: number; burstNoEntryMins: number; burstPostNoEntryMins: number; burstPre: boolean;
  burstPost: boolean; burstFillMins: number; burstStopMin: number; burstStopMax: number; burstPartR: number; burstKeepR: number; burstTrailAtr: number;
  burstLimitReg: number; burstLimitExt: number; burstPerTick: number; burstHaltMins: number; burstPingPre: boolean; burstPingPost: boolean };
export const BURST_DEFAULTS: BurstCfg = { burst: true, burstWindow: 5, burstPct: 0.15, burstVolX: 10, burstBaseCandles: 30, burstMinDollarVol: 750_000, burstScanPct: 0.10,
  burstScanDollarVol: 300_000, burstMinPrice: 0.5, burstMaxPrice: 30, burstMaxFloat: RUNNER_MAX_FLOAT, burstNearHigh: 0.7, burstMaxPct: 2.0, burstLastTol: 0.03,
  burstMaxSpread: 0.02, burstMax: 8, burstGapMin: 30, burstRealertPct: 0.10, burstNoEntryMins: 20, burstPostNoEntryMins: 30, burstPre: true,
  burstPost: true, burstFillMins: 2, burstStopMin: 0.05, burstStopMax: 0.15, burstPartR: 2, burstKeepR: 0.5, burstTrailAtr: 2,
  burstLimitReg: 0.01, burstLimitExt: 0.02, burstPerTick: 3, burstHaltMins: 3, burstPingPre: false, burstPingPost: false };
// The burst keys of the merged config (ledger.kv 'config' over CFG_DEFAULTS); a value of the wrong type keeps the default.
export function burstCfgOf(cfg: Record<string, unknown> = {}): BurstCfg {
  const o: Record<string, unknown> = { ...BURST_DEFAULTS };
  for (const k of Object.keys(BURST_DEFAULTS)) {
    const v = cfg[k], d = (BURST_DEFAULTS as Record<string, unknown>)[k];
    if (typeof d === "boolean") { if (typeof v === "boolean") o[k] = v; } else { const n = num(v); if (n !== null) o[k] = n; }
  }
  return o as BurstCfg;
}
export function burstSessOf(s: { open: boolean; pre: boolean; post?: boolean }): BurstSess | null { return s.pre ? "pre" : s.open ? "reg" : s.post ? "post" : null; }
// Pre-market 6:00-8:30, regular 8:30 to the close, after-hours to 7:00 PM (4:00 PM on early-close days); null when closed.
export function burstSession(d = new Date()): BurstSess | null { return burstSessOf(session(d)); }
// Cadence (keeps Robinhood calls modest): every 15 s 8:30-9:00, every 30 s to 10:30, then every 60 s, and every 60 s in pre-market and
// after-hours. burstDue allows 3 s of timer jitter.
export function burstEvery(mins: number) { return mins >= 510 && mins < 540 ? 15 : mins >= 540 && mins < 630 ? 30 : 60; }
export function burstDue(mins: number, lastAt: number | null | undefined, now: number) { return now - (lastAt ?? 0) >= burstEvery(mins) * 1000 - 3000; }
// Whether the burst scan runs at this minute: on, a session he can trade, and after-hours only until its last burstPostNoEntryMins.
export function burstOn(o: BurstCfg, sess: BurstSess | null, mins: number, close: number) {
  if (!o.burst || !sess) return false;
  if (sess === "pre") return o.burstPre;
  if (sess === "post") return o.burstPost && mins < close + 240 - o.burstPostNoEntryMins;
  return true;
}
const cdl = (f: string, n: number) => `${f}(candleCount=${n}, candlePeriod="1m", session="all")`;
// One preview_scan per burst tick: a looser pre-filter (up burstScanPct in the window on burstScanDollarVol) so near-misses get logged;
// the exact rule runs in burstCheck. band replaces the Last filter when a cut-off result is split. Column names stay c1/c6/hi6/lo6/v5/v35
// whatever the window: c6 is the close at the window's start, v35 the window plus the baseline candles.
export function burstScan(o: BurstCfg = BURST_DEFAULTS, band?: [number, number]) {
  const w = Math.max(1, Math.round(o.burstWindow)), k = Math.max(1, Math.round(o.burstBaseCandles));
  return {
    filters: [
      { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
      { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: (band || [o.burstMinPrice, o.burstMaxPrice]).map(String) },
      { expression: `${cdl("close", 1)} >= ${(1 + o.burstScanPct).toFixed(4).replace(/0{1,2}$/, "")} * ${cdl("close", w + 1)}`, predicate: "=", values: ["True"], display_title: `Up ${Math.round(o.burstScanPct * 100)}%+ in ${w}m` },
      { expression: cdl("turnover", w), predicate: ">=", values: [String(o.burstScanDollarVol)], display_title: `$ traded ${w}m` },
    ],
    columns: [
      { display_name: "c1", expression: cdl("close", 1) },
      { display_name: "c6", expression: cdl("close", w + 1) },
      { display_name: "hi6", expression: cdl("high", w + 1) },
      { display_name: "lo6", expression: cdl("low", w + 1) },
      { display_name: "v5", expression: cdl("volume", w) },
      { display_name: "v35", expression: cdl("volume", w + k) },
      { display_name: "Float", expression: "fundamental.sharesFloat" },
      { display_name: "Spread $", expression: "quote.spread" },
      { display_name: "ATR (14, 5m)", expression: 'atr(candleCount=14, candlePeriod="5m")' },
      ...HALT_COLS,
    ],
  };
}
export type BurstRow = Row & { c1: number | null; c6: number | null; hi6: number | null; lo6: number | null; v5: number | null; v35: number | null; dollars5: number | null };
export function toBurstRow(r: any): BurstRow {
  const c = (r && r.columns) || {}, dk = Object.keys(c).find((k) => /^\$ traded/i.test(k));
  return { ...toRow(r), c1: num(c.c1), c6: num(c.c6), hi6: num(c.hi6), lo6: num(c.lo6), v5: num(c.v5), v35: num(c.v35), dollars5: dk ? num(c[dk]) : null };
}
function scanResult(res: any) { return res?.data?.result || res?.result || res?.data || res || {}; }
export function toBurstRows(res: any): BurstRow[] { const d = scanResult(res); return (Array.isArray(d.results) ? d.results : []).map(toBurstRow).filter((x: BurstRow) => x.t); }
export function scanTotal(res: any): number | null { return num(scanResult(res).total_items); }
// The scan returns at most 200 rows sorted by Last, highest first: when cut, re-run the band from its bottom up to the lowest Last returned
// (the cheapest names, the usual runners, are the ones a cut drops). uniqRows merges the pages, first copy wins.
export function burstSplit(rows: Row[], total: number | null, band: [number, number]): [number, number] | null {
  if (!(rows.length >= 200 || (total ?? 0) > 200)) return null;
  const lo = Math.min(...rows.map((x) => x.p ?? Infinity));
  return isFinite(lo) && lo > band[0] ? [band[0], lo] : null;
}
export function uniqRows<T extends { t: string }>(lists: T[][]): T[] { const m = new Map<string, T>(); for (const l of lists) for (const x of l) if (!m.has(x.t)) m.set(x.t, x); return [...m.values()]; }
// haltEndTime is a timestamp (0 when there was no halt): seconds, milliseconds or finer, returned in milliseconds.
export function haltMs(v: number | null | undefined): number | null {
  if (!v || !(v > 0)) return null;
  let x = v;
  while (x > 1e13) x /= 1000;
  return x > 1e11 ? x : x > 1e9 ? x * 1000 : null;
}
export type BurstCheck = { ok: boolean; why: string; pct: number | null; volX: number | null; dollars: number | null; base: number | null };
// The burst rule; why = the first failing rule ("" when it qualifies). A volume baseline of 0 counts as passing (a stock waking up: volX 999).
export function burstCheck(x: BurstRow, o: BurstCfg, sess: BurstSess | null, mins: number, close: number, now: number): BurstCheck {
  const c1 = x.c1, c6 = x.c6, w = Math.max(1, Math.round(o.burstWindow)), k = Math.max(1, Math.round(o.burstBaseCandles));
  const pct = c1 && c6 ? c1 / c6 - 1 : null;
  const prior = x.v5 !== null && x.v35 !== null ? Math.max(0, x.v35 - x.v5) / k : null;
  const volX = prior === null || x.v5 === null ? null : prior > 0 ? x.v5 / (w * prior) : x.v5 > 0 ? 999 : 0;
  const he = haltMs(x.haltEnd);
  const res = (why: string): BurstCheck => ({ ok: !why, why, pct, volX, dollars: x.dollars5, base: x.lo6 });
  if (noCall(x.t, x.name)) return res("nocall");
  if (!sess || (sess === "pre" && !o.burstPre) || (sess === "post" && !o.burstPost)) return res("session");
  if ((sess === "reg" && mins >= close - o.burstNoEntryMins) || (sess === "post" && mins >= close + 240 - o.burstPostNoEntryMins)) return res("late");
  if (halted(x) || (he !== null && now - he < o.burstHaltMins * 60000)) return res("halt"); // a resumption gap is not a burst
  if (!c1 || !c6 || x.hi6 === null || x.v5 === null || x.v35 === null) return res("no_data");
  if (pct === null || pct < o.burstPct) return res("pct");
  if (pct > o.burstMaxPct) return res("bad_print");
  if (volX === null || volX < o.burstVolX) return res("volx");
  if ((x.dollars5 ?? 0) < o.burstMinDollarVol) return res("dollars");
  if (c1 < o.burstMinPrice || c1 > o.burstMaxPrice) return res("price");
  if (x.float === null || x.float === undefined || x.float > o.burstMaxFloat) return res("float");
  if (c1 < o.burstNearHigh * x.hi6) return res("fading");
  if (x.p === null || Math.abs(x.p - c1) / c1 > o.burstLastTol) return res("last_mismatch");
  if (x.chg === null) return res("no_prev"); // no prior close: an IPO or new listing
  return res("");
}
// Ping-time gates on a qualifying burst: a regular-session burst waits for his 8:35 first-entry rule (logged, then pinged from 8:35 if it
// still qualifies), and nothing goes out after the daily loss limit or once his entries reach maxBuysPerDay. Pre-market and after-hours
// bursts are log-only unless burstPingPre / burstPingPost: on the Nov 30 out-of-sample day all 5 extended-hours trades lost money but
// one (-3.7R), and with the backtest the extended-hours bursts total 12 trades, -2.4R (regular hours: 19, +10.3R). Two early losses
// would also have tripped his 2-loss daily stop at 7:46 AM and silenced every regular-session setup. The Lab turns them on from graded logs.
export function burstGate(sess: BurstSess, mins: number, day: { stopped?: boolean; entries?: number }, maxBuys: number, o: BurstCfg = BURST_DEFAULTS): string | null {
  if ((sess === "pre" && !o.burstPingPre) || (sess === "post" && !o.burstPingPost)) return "log_only";
  if (sess === "reg" && mins < 515) return "before_835";
  if (day.stopped) return "daily_stop";
  if ((day.entries ?? 0) >= maxBuys) return "max_buys";
  return null;
}
export type BurstMark = { at: number; p: number };
export type BurstDay = { trades?: Record<string, unknown>; armed?: Armed[]; bursts?: Record<string, BurstMark>; burstN?: number; burstLog?: Record<string, BurstMark> };
// One ping per burst: the same ticker again only after burstGapMin and burstRealertPct above the last burst ping; never on an open
// trade, a holding, or a ticker that got a setup or plan ping within burstGapMin; at most burstMax burst pings a day.
export function burstDedupe(day: BurstDay, t: string, now: number, p: number, o: BurstCfg, held: Set<string> = new Set()): { ok: boolean; why: string } {
  const gap = o.burstGapMin * 60000;
  if (day.trades && day.trades[t]) return { ok: false, why: "open_trade" };
  if (held.has(t)) return { ok: false, why: "held" };
  if ((day.armed || []).some((a) => a.t === t && a.mode !== "burst" && now - a.at < gap)) return { ok: false, why: "recent_ping" };
  const b = day.bursts?.[t];
  if (b && now - b.at < gap) return { ok: false, why: "gap" };
  if (b && p < (1 + o.burstRealertPct) * b.p) return { ok: false, why: "not_higher" };
  if ((day.burstN ?? 0) >= o.burstMax) return { ok: false, why: "cap" };
  return { ok: true, why: "" };
}
export function burstNote(day: BurstDay, t: string, now: number, p: number) { (day.bursts ??= {})[t] = { at: now, p }; day.burstN = (day.burstN ?? 0) + 1; }
// ledger.bursts gets one row per burst: an unpinged burst is logged again only after burstGapMin and burstRealertPct higher.
export function burstLogDue(log: Record<string, BurstMark> | undefined, t: string, now: number, p: number, o: BurstCfg) {
  const b = log?.[t];
  return !b || (now - b.at >= o.burstGapMin * 60000 && p >= (1 + o.burstRealertPct) * b.p);
}
// The live quote: spread as a share of the mid (above burstMaxSpread the ping is suppressed) and whether it trades normally.
export function burstQuotes(res: any): Record<string, { bid: number | null; ask: number | null; spread: number | null; halted: boolean }> {
  const out: Record<string, { bid: number | null; ask: number | null; spread: number | null; halted: boolean }> = {};
  const list = res?.data?.results || res?.results || [];
  for (const it of Array.isArray(list) ? list : []) {
    const q = it?.quote || it, t = String(q?.symbol || "").toUpperCase();
    if (!t) continue;
    const bid = num(q.bid_price), ask = num(q.ask_price), ok = bid !== null && ask !== null && bid > 0 && ask >= bid;
    out[t] = { bid: bid || null, ask: ask || null, spread: ok ? ((ask as number) - (bid as number)) / (((ask as number) + (bid as number)) / 2) : null, halted: !!q.state && q.state !== "active" };
  }
  return out;
}
// The trade plan. Entry: a LIMIT at the signal candle's close +1% (regular hours) or +2% (pre-market, after-hours), "no higher", cancel if
// not filled in burstFillMins. Stop at the window low, clamped 5-15% under the entry. Size (his rules): low-float runner risk
// max(minRisk, cash x runnerRiskPct), x xhRiskMult in pre-market and after-hours, capped at runnerMaxPosPct of the cash and by buying power
// (no margin); when the cash is tied up in a position the size stays (on total value) and the ping says to sell that first.
export type BurstPlan = { t: string; sess: BurstSess; limit: number; stop: number; target: number; keep: number; R: number; stopPct: number; shares: number; dollars: number; riskUsd: number; tied: Tied | null; paper: boolean; short: boolean; ext: boolean };
export function burstPlan(x: BurstRow, sess: BurstSess, a: Acct, tied: Tied | null, r: Risk = DEFAULT_RISK, o: BurstCfg = BURST_DEFAULTS, mult = 0.5): BurstPlan | null {
  const c1 = x.c1;
  if (!c1 || !(c1 > 0)) return null;
  const ext = sess !== "reg", limit = rnd(c1 * (1 + (ext ? o.burstLimitExt : o.burstLimitReg)));
  const base = x.lo6 && x.lo6 > 0 ? x.lo6 : limit * (1 - o.burstStopMax);
  const dist = Math.min(Math.max(limit - base, o.burstStopMin * limit), o.burstStopMax * limit);
  const stop = rnd(limit - dist), R = rnd(limit - stop);
  if (!(R > 0) || !(stop > 0)) return null;
  const paper = isPaper(a), bp = paper ? 100 : Math.max(0, a.bp ?? 0), value = paper ? 100 : Math.max(0, a.value ?? bp);
  const size = (cash: number) => {
    const risk = Math.max(r.minRisk, cash * r.runnerRiskPct) * (ext ? mult : 1), cap = cash * r.runnerMaxPosPct;
    const n = Math.floor(Math.min(risk / R, cap / limit) + 1e-9);
    return isFinite(n) && n > 0 ? n : 0;
  };
  let sh = size(bp), tiedOut: Tied | null = null, short = false;
  if (!paper && tied && value > bp) { const full = size(value); if (full > sh && full * limit > bp + 0.005) { sh = full; tiedOut = tied; } }
  if (!tiedOut && sh * limit > bp + 0.005) { sh = Math.max(0, Math.floor(bp / limit + 1e-9)); short = true; }
  return { t: x.t, sess, limit, stop, target: rnd(limit + o.burstPartR * R), keep: rnd(limit + o.burstKeepR * R), R, stopPct: (limit - stop) / limit,
    shares: sh, dollars: sh * limit, riskUsd: sh * R, tied: tiedOut, paper, short, ext };
}
const p4 = (v: number | null | undefined) => v !== null && v !== undefined && isFinite(v) && v < 1 ? money(v, 4) : money(v);
type NewsFields = { catalyst?: string | null; catalystSrc?: string | null; catalystAge?: number | null; dilution?: string | null; newsChecked?: boolean };
// The ping leads with the limit; regular hours vs pre-market/after-hours wording (Robinhood runs no stop orders then: the SELL ping is
// the stop, and the size is his half-risk extended-hours size).
export function burstPing(x: BurstRow & NewsFields, chk: BurstCheck, pl: BurstPlan, o: BurstCfg = BURST_DEFAULTS, mult = 0.5): Ping {
  const usd = (v: number) => money(v, Math.abs(v) < 10 ? 2 : 0), w = Math.max(1, Math.round(o.burstWindow));
  const where = pl.sess === "pre" ? " (pre-market)" : pl.sess === "post" ? " (after hours)" : "";
  const title = (pl.paper ? "Paper " : "") + `BURST: ${x.t} +${Math.round((chk.pct ?? 0) * 100)}% in ${w} min at ${money(x.c1)}${where}`;
  const lead = `Buy limit ${p4(pl.limit)}, no higher${pl.ext ? " (limit orders only)" : ""}: don't chase above it, cancel if not filled in ${o.burstFillMins} minutes.`;
  const stopTxt = `Stop ${p4(pl.stop)} (-${Math.round(pl.stopPct * 100)}%)` + (pl.ext ? `: Robinhood won't run a stop order ${pl.sess === "pre" ? "in pre-market" : "after hours"}, so my SELL ping is your stop: sell the moment I ping.` : ".");
  const half = Math.abs(mult - 0.5) < 1e-9 ? "Half size" : `${Math.round(mult * 100)}% size`;
  const capped = pl.short ? ", capped by your buying power" : "";
  const size = pl.shares < 1 ? "Your buying power can't cover a share right now."
    : pl.ext ? `${half} (my extended-hours rule): about ${pl.shares} shares (${usd(pl.dollars)})${capped}, risking about ${usd(pl.riskUsd)}.`
    : `About ${pl.shares} shares (${usd(pl.dollars)})${capped}; the stop costs about ${usd(pl.riskUsd)}.`;
  const exit = `Sell half at ${p4(pl.target)} (+${fmtR(o.burstPartR)}R), then I'll trail the rest and ping you to sell.`;
  const vx = chk.volX ?? 0, vol = vx >= 999 ? "Volume out of nowhere (nothing traded in the half hour before)" : `${Math.round(vx)}x its normal volume`;
  const why = `${p4(x.c1)}${x.chg !== null ? `, up ${Math.round(x.chg * 100)}% today` : ""}. ${vol}: ${usdCompact(chk.dollars ?? 0)} traded in the last ${w} minutes.${x.float ? ` Float ${compact(x.float)}.` : ""}`;
  const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? " No fresh news found: be careful, this may be pure hype." : "";
  const warn = x.dilution ? ` Warning: recent share-offering news (${x.dilution}); offerings often cap or sink these moves.` : "";
  const tail = (pl.tied ? " " + cashLine(pl.tied) : "") + (pl.paper ? " Paper trade only: your account is under $10." : "");
  return { t: x.t, kind: "burst", priority: pl.paper ? 2 : 5, tags: ["rocket", "zap"], price: x.c1, entry: pl.limit, stop: pl.stop, target: pl.target, title,
    body: `${lead} ${stopTxt} ${size} ${exit} ${why}${news}${warn}${tail}`,
    extra: { rv: chk.volX === null ? null : Math.round(chk.volX * 10) / 10, chg: chk.pct === null ? null : Math.round(chk.pct * 10000) / 10000, dollars: chk.dollars, paper: pl.paper, mode: "burst", sess: pl.sess } };
}
// Saved with the day's armed setups (state "triggered": no breakout ping) so a fill picks up the plan through planFor(); fills count
// toward maxBuysPerDay like any entry, and the trade is managed with burstExit.
export function burstArmed(pl: BurstPlan, now: number): Armed {
  return { t: pl.t, kind: "burst", entry: pl.limit, stop: pl.stop, target: pl.target, at: now, state: "triggered", paper: pl.paper, mode: "burst", risk: pl.riskUsd, dollars: pl.dollars, shares: pl.shares };
}
// Burst exits for newTrade/dayTradeSignals: no breakeven move before the partial (be far out), half at +burstPartR, the rest's stop at
// +burstKeepR, then trailed burstTrailAtr x ATR(14, 5m) under the high from +burstPartR.
export function burstExit(o: BurstCfg = BURST_DEFAULTS): RunnerExit { return { be: 99, part: o.burstPartR, keep: o.burstKeepR, trailFrom: o.burstPartR, trailAtr: o.burstTrailAtr }; }
// Grading a burst ping or logged burst on 1-minute bars, as if he placed the limit exactly as pinged: filled when a bar in the first
// burstFillMins full minutes after the signal trades at or below the limit (at the limit, or the open if lower); the stop is checked on
// the fill bar too and before targets in every bar; half at +burstPartR, the rest kept at +burstKeepR and trailed; out 15 minutes before
// the regular close (pre-market and regular entries) or the after-hours end (after-hours entries).
export function gradeBurst(bars: Bar[], g: { entry: number; stop: number; at: number; sess?: BurstSess | null }, closeMins = 900, o: BurstCfg = BURST_DEFAULTS): PingGrade {
  if (!bars.length) return { outcome: "no_data", r: null, why: "no bars" };
  if (!(g.entry > g.stop)) return { outcome: "no_data", r: null, why: "bad levels" };
  const mm = dayClock(bars), ctHm = (at: number) => hmOf(mm(at)), pm = mm(g.at);
  const sess = g.sess ?? (pm < 510 ? "pre" : pm < closeMins ? "reg" : "post"), end = (sess === "post" ? closeMins + 240 : closeMins) - 15;
  const start = Math.floor(g.at / 60000) * 60000 + 60000, fillBy = start + Math.max(1, o.burstFillMins) * 60000, trs: number[] = [];
  let prevC: number | null = null, tr: { entry: number; r: number; hi: number; trail: number; partial: boolean; fillAt: string; fillP: number } | null = null;
  const done = (b: Bar, exitP: number, why: string): PingGrade => {
    const t = tr!, rr = (exitP - t.entry) / t.r, r = Math.round((t.partial ? 0.5 * o.burstPartR + 0.5 * rr : rr) * 100) / 100;
    return { outcome: r > 0.05 ? "win" : r < -0.05 ? "loss" : "scratch", r, why, fillAt: t.fillAt, fillP: rnd(t.fillP), exitAt: ctHm(b.at), exitP: rnd(exitP), mfeR: Math.round((t.hi - t.entry) / t.r * 100) / 100, partial: t.partial };
  };
  for (const b of bars) {
    trs.push(prevC === null ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - prevC), Math.abs(b.l - prevC))); if (trs.length > 14) trs.shift();
    prevC = b.c;
    if (b.at < start) continue;
    const m = mm(b.at), atr = Math.max(trs.reduce((a, q) => a + q, 0) / trs.length * 2.24, b.c * 0.004);
    if (!tr) {
      if (b.at >= fillBy) return { outcome: "no_fill", r: null, why: `limit not reached within ${o.burstFillMins} minutes` };
      if (b.l > g.entry) continue;
      const fillP = Math.min(g.entry, b.o);
      tr = { entry: fillP, r: fillP - g.stop, hi: fillP, trail: g.stop, partial: false, fillAt: ctHm(b.at), fillP };
      if (!(tr.r > 0)) return { outcome: "no_data", r: null, why: "filled under the stop" };
      if (b.l <= g.stop) return done(b, g.stop, "stop");
      continue;
    }
    const lvl = Math.max(g.stop, tr.trail);
    if (b.l <= lvl) return done(b, Math.min(lvl, b.o), lvl > g.stop + 1e-9 ? "trail" : "stop");
    tr.hi = Math.max(tr.hi, b.h);
    if (!tr.partial && tr.hi >= tr.entry + o.burstPartR * tr.r) tr.partial = true;
    let t = tr.trail;
    if (tr.partial) t = Math.max(t, tr.entry + o.burstKeepR * tr.r, tr.hi - o.burstTrailAtr * atr);
    tr.trail = t;
    if (m >= end) return done(b, b.c, "close");
  }
  if (tr) return done(bars[bars.length - 1], bars[bars.length - 1].c, "end of data");
  return { outcome: "no_fill", r: null, why: "no bars after the signal" };
}
