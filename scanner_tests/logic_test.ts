import nodeAssert from "node:assert/strict";
const assert = (c: unknown, msg?: string) => nodeAssert.ok(c, msg);
const assertEquals = (a: unknown, b: unknown, msg?: string) => nodeAssert.deepStrictEqual(a, b, msg);
import { session, setup, setupPing, holdSignals, dayTradeSignals, armedSignals, newTrade, toRows, isSwing, runnerSetup, etfSetup, gradeOf, sizing, resize, parseRss, classifyNews, quoteRows, rankScore, premarketPick, premarketPing, runnerQualifies, runnerCheck, pmAlertPick, pmAlertPing, barsFrom, replaySummary, replaySim, RUNNER_DEFAULTS, replayTrades, replayAgg, parseVariants, RUNNER_EXIT, EXIT_DEFAULTS, noCall, openTradePings, planFor, gradePing, trackingPing, RUNNER_MAX_FLOAT, type Row, type Armed, type Bar } from "../scanner/logic.ts";

const row = (o: Partial<Row>): Row => ({ t: "XYZ", name: "", p: null, chg: null, rv: null, vwap: null, hi: null, lo: null, spr: null, atr: null, pl: null, ...o });

Deno.test("session: Central time windows, holidays, early close", () => {
  const fri840 = session(new Date("2026-11-20T14:40:00Z"));
  assertEquals([fri840.open, fri840.pre, fri840.close, fri840.c.mins], [true, false, 900, 520]);
  const fri705 = session(new Date("2026-11-20T13:05:00Z"));
  assertEquals([fri705.open, fri705.pre], [false, true]);
  const fri300 = session(new Date("2026-11-20T21:00:00Z"));
  assertEquals([fri300.open, fri300.pre], [false, false]);
  assertEquals(session(new Date("2026-11-26T16:00:00Z")).open, false); // Thanksgiving
  const blackFriday = session(new Date("2026-11-27T18:30:00Z")); // 12:30 CT, early close at 12:00
  assertEquals([blackFriday.open, blackFriday.close], [false, 720]);
  assertEquals(session(new Date("2026-11-27T17:30:00Z")).open, true); // 11:30 CT
  assertEquals(session(new Date("2026-11-21T16:00:00Z")).open, false); // Saturday
});

Deno.test("setup: breakout, pullback and the no-trade cases", () => {
  const b = setup(row({ p: 10.95, vwap: 10.4, hi: 11.0, lo: 9.8, atr: 0.15, rv: 3.2, chg: 0.12, spr: 0.01 }), 4, 95)!;
  assertEquals(b.kind, "breakout");
  assertEquals(b.entry, 11.02);
  assert(b.stop < b.entry && b.target > b.entry);
  assertEquals(Math.round((b.target - b.entry) / (b.entry - b.stop) * 10) / 10, 2);
  assert(b.dollars <= 95);
  const pb = setup(row({ p: 10.5, vwap: 10.4, hi: 11.4, lo: 9.8, atr: 0.15, rv: 2.5, chg: 0.08, spr: 0.01 }), 4, 95)!;
  assertEquals(pb?.kind, "pullback");
  assertEquals(setup(row({ p: 10.3, vwap: 10.4, hi: 11, atr: 0.15 }), 4, 95), null, "below VWAP");
  assertEquals(setup(row({ p: 12, vwap: 10.4, hi: 12.05, atr: 0.15, chg: 0.2 }), 4, 95), null, "stretched");
  assertEquals(setup(row({ p: 10.95, vwap: 10.4, hi: 11, atr: 0.15, spr: 0.2 }), 4, 95), null, "wide spread");
  const paper = setupPing(b, true, 0.49);
  assert(paper.title.startsWith("Paper BUY setup: XYZ above $11.02"), paper.title);
  assertEquals(paper.priority, 2);
  assertEquals(setupPing(b, false, 60).priority, 4);
});

Deno.test("holdSignals: NVDA loss line, yesterday's low, big drop; ANT gets nothing", () => {
  const nvda = { t: "NVDA", qty: 0.69432, today: 0, avg: 152.36 };
  assert(isSwing(nvda));
  const loss = holdSignals(nvda, row({ t: "NVDA", p: 139.9, vwap: 141, lo: 139.5, chg: -0.02 }), 145.71, 8, true);
  assertEquals(loss.map((w) => w.kind), ["below_prev_low", "loss_line"]);
  assert(loss[1].body.includes("$140.17"), loss[1].body);
  const early = holdSignals(nvda, row({ t: "NVDA", p: 143, vwap: 146, lo: 142.8, chg: -0.021 }), 145.71, 8, true);
  assertEquals(early.map((w) => w.kind), ["below_prev_low"]);
  const gap = holdSignals(nvda, row({ t: "NVDA", p: 139.5, chg: -0.045 }), 145.71, 8, false); // pre-market: no VWAP rule
  assertEquals(gap.map((w) => w.kind), ["loss_line", "drop4"]);
  assertEquals(holdSignals(nvda, row({ t: "NVDA", p: 150, vwap: 149, lo: 148, chg: 0.01 }), 145.71, 8, true), []);
  assertEquals(holdSignals({ t: "ANT", qty: 1, today: 0, avg: 101.4 }, row({ t: "ANT", p: 80, chg: -0.1 }), 95, 8, true), []);
});

Deno.test("day trades: breakeven, target, give-back exit, close-out", () => {
  const pos = { t: "XYZ", qty: 3, today: 3, avg: 10 };
  assert(!isSwing(pos));
  const tr = newTrade(pos, row({ atr: 0.05 }), { stop: 9.8, target: 10.4 })!;
  assertEquals([tr.stop, tr.target, tr.r1, tr.src], [9.8, 10.4, 10.2, "setup"]);
  assertEquals(dayTradeSignals(tr, row({ p: 10.1 }), 600, 900), []);
  assertEquals(dayTradeSignals(tr, row({ p: 10.25 }), 601, 900).map((w) => w.kind), ["breakeven"]);
  const tgt = dayTradeSignals(tr, row({ p: 10.45 }), 602, 900);
  assertEquals(tgt.map((w) => w.kind), ["target"]);
  assert(tgt[0].body.includes("Keep a stop at $10.35"), tgt[0].body);
  assertEquals(dayTradeSignals(tr, row({ p: 10.38 }), 603, 900), [], "still above the trailing stop");
  const trailExit = dayTradeSignals(tr, row({ p: 10.3 }), 604, 900);
  assertEquals(trailExit.map((w) => w.kind), ["be_exit"], "trailing stop hit locks in the profit");
  assert(trailExit[0].title === "SELL XYZ: trailing stop hit" && trailExit[0].body.includes("up $0.30 a share"), trailExit[0].body);
  // v16.3: the exit ping never repeats; still holding 1R+ below it gets the still-in SELL ping instead (then nothing more here).
  assertEquals(dayTradeSignals(tr, row({ p: 9.5 }), 605, 900).map((w) => w.kind), ["still_in"], "no repeat of the exit ping");
  assertEquals(dayTradeSignals(tr, row({ p: 9.5 }), 606, 900), [], "no repeats after the exit ping");
  assertEquals(dayTradeSignals(tr, row({ p: 9.9 }), 885, 900).map((w) => w.kind), ["closeout"]);
  const loser = newTrade(pos, row({ atr: 0.05 }), null)!;
  assertEquals([loser.stop, loser.target, loser.src], [9.9, 10.2, "auto"]);
  assertEquals(dayTradeSignals(loser, row({ p: 9.88 }), 610, 900).map((w) => w.kind), ["stop"]);
});

Deno.test("armed breakouts trigger once, die below the stop or after 90 minutes", () => {
  const t0 = Date.now();
  const a: Armed = { t: "XYZ", kind: "breakout", entry: 11.02, stop: 10.4, target: 12.26, at: t0, state: "armed", paper: false };
  assertEquals(armedSignals(a, row({ p: 10.9 }), t0 + 60000, 4), []);
  const hit = armedSignals(a, row({ p: 11.05 }), t0 + 120000, 4);
  assertEquals([hit.length, hit[0].kind, hit[0].priority, a.state], [1, "triggered", 5, "triggered"]);
  assertEquals(armedSignals(a, row({ p: 11.3 }), t0 + 180000, 4), []);
  const b: Armed = { ...a, state: "armed" };
  assertEquals(armedSignals(b, row({ p: 10.3 }), t0 + 60000, 4), []);
  assertEquals(b.state, "dead");
  const c: Armed = { ...a, state: "armed" };
  armedSignals(c, row({ p: 10.9 }), t0 + 91 * 60000, 4);
  assertEquals(c.state, "dead");
  const paper: Armed = { ...a, state: "armed", paper: true };
  assertEquals(armedSignals(paper, row({ p: 11.1 }), t0 + 60000, 4)[0].quiet, true);
});

Deno.test("toRows parses a real preview_scan response", () => {
  const res = { data: { result: { total_items: 2, results: [
    { ticker: "SPY", columns: { "% Change": "-0.004428178300529368", Last: "712.7", Low: "715.65", VWAP: "722.594426620857", "Prev low": "715.65" } },
    { ticker: "NVDA", columns: { "% Change": "-0.018358679271132886", Last: "143.3", Low: "145.71", VWAP: "150.580906133485", "Prev low": "145.71", "Spread $": "" } },
  ] } }, guide: "..." };
  const rows = toRows(res);
  assertEquals(rows.map((r) => r.t), ["SPY", "NVDA"]);
  assertEquals([rows[1].p, rows[1].lo, rows[1].pl, rows[1].spr], [143.3, 145.71, 145.71, null]);
});

Deno.test("desk exit: NVDA follows the plan's close rule instead of the generic loss line", () => {
  const nvda = { t: "NVDA", qty: 0.69432, today: 0, avg: 152.36 };
  const desk = { exit: 140 };
  const dip = holdSignals(nvda, row({ t: "NVDA", p: 139.5, vwap: 141.2, lo: 139.4, chg: -0.035 }), 145.71, 8, true, desk, 560, 900);
  assertEquals(dip.map((w) => w.kind), ["below_prev_low", "loss_line"]);
  assert(dip[1].title === "NVDA is under the desk's $140.00 exit", dip[1].title);
  assert(dip[1].body.includes("2:45 PM"), dip[1].body);
  assertEquals(dip[0].priority, 3);
  const late = holdSignals(nvda, row({ t: "NVDA", p: 139.2, vwap: 141, lo: 139, chg: -0.046 }), 145.71, 8, true, desk, 886, 900);
  assertEquals(late.map((w) => w.kind), ["below_prev_low", "loss_line", "closeout", "drop4"]);
  assert(late[2].body.includes("sell before 3:00 PM"), late[2].body);
  const above = holdSignals(nvda, row({ t: "NVDA", p: 141.1, vwap: 142, lo: 139.8, chg: -0.03 }), 145.71, 8, true, desk, 886, 900);
  assertEquals(above.map((w) => w.kind), ["below_prev_low"], "back above the exit at 2:46: no sell ping");
  const pre = holdSignals(nvda, row({ t: "NVDA", p: 139.0, chg: -0.048 }), 145.71, 8, false, desk, 450, 900);
  assertEquals(pre.map((w) => w.kind), ["drop4"], "pre-market: no exit pings, just the big-drop heads-up");
  const early = holdSignals(nvda, row({ t: "NVDA", p: 139.0, vwap: 140, lo: 138.9, chg: -0.02 }), 145.71, 8, true, desk, 706, 720);
  assert(early.find((w) => w.kind === "closeout")!.body.includes("sell before 12:00 PM"));
});

Deno.test("sizing: his Nov 24 rules (bigger on A setups, runners capped at half the cash)", () => {
  assertEquals(sizing("A", 100), { risk: 10, cap: 100 });
  assertEquals(sizing("B", 100), { risk: 5, cap: 100 });
  assertEquals(sizing("R", 100), { risk: 5, cap: 50 });
  assertEquals(sizing("B", 20), { risk: 2, cap: 20 });
});

Deno.test("runner mode: BNAI-style breakout, halts and wide spreads skipped", () => {
  const bnai = row({ t: "BNAI", p: 5.08, vwap: 4.75, hi: 5.13, lo: 3.445, atr: 0.5, rv: 12, chg: 0.51, float: 5.1e6, spr: 0.02, status: "Regular" });
  const { risk, cap } = sizing("R", 100);
  const r = runnerSetup(bnai, risk, cap)!;
  assertEquals([r.mode, r.grade, r.kind, r.entry, r.stop, r.target], ["runner", "R", "breakout", 5.18, 4.7, 6.62]);
  assert(r.capped && Math.abs(r.dollars - 50) < 1e-9, "half the cash at most");
  assert(r.riskUsd < 5);
  assertEquals(runnerSetup({ ...bnai, status: "Halted" }, risk, cap), null, "halted");
  assertEquals(runnerSetup({ ...bnai, spr: 0.1 }, risk, cap), null, "spread too wide");
  const ping = setupPing(r, false, 100);
  assert(ping.title === "RUNNER: BNAI above $5.18", ping.title);
  assert(ping.body.includes("no fixed target") && ping.body.includes("halt"), ping.body);
  assertEquals(ping.tags, ["rocket"]);
});

Deno.test("A setups: catalyst + 5x volume can use all the cash; the stop still caps the loss", () => {
  const x = row({ t: "ABCD", name: "Abcd Therapeutics", p: 5.08, vwap: 4.75, hi: 5.13, atr: 0.24, rv: 6, chg: 0.18, spr: 0.01 });
  const b = setup(x, 5, 100)!;
  assertEquals([b.grade, b.mode, b.kind], ["B", "std", "breakout"]);
  const withNews = { ...b, catalyst: '"Abcd wins FDA approval"', catalystSrc: "Reuters", catalystAge: 30, newsChecked: true };
  assertEquals(gradeOf(withNews), "A");
  assertEquals(gradeOf({ ...withNews, dilution: "Abcd prices $5M registered direct offering" }), "B", "offering news blocks A");
  assertEquals(gradeOf({ ...withNews, rv: 3 }), "B");
  const sz = sizing("A", 100);
  const a = { ...resize(withNews, sz.risk, sz.cap), grade: "A" as const };
  assert(a.capped && Math.abs(a.dollars - 100) < 1e-9, "all $100");
  assert(a.riskUsd <= 10 + 1e-9, "loss capped near $10");
  assert(rankScore(a) > rankScore(b));
  const ping = setupPing(a, false, 100);
  assert(ping.title === "A+ BUY: ABCD above $5.15", ping.title);
  assert(ping.body.includes("all your cash") && ping.body.includes("lose about $") && ping.body.includes("make about $") && ping.body.includes("Reuters, 30m ago"), ping.body);
  assertEquals(ping.priority, 5);
  const noNews = setupPing({ ...b, newsChecked: true }, false, 100);
  assert(noNews.body.includes("momentum only"), noNews.body);
});

Deno.test("leveraged ETFs only on strong one-way days", () => {
  const tqqq = row({ t: "TQQQ", p: 80, vwap: 79.5, hi: 80.1, atr: 0.3, rv: 1.5, chg: 0.03, spr: 0.01 });
  const strongUp = row({ t: "QQQ", p: 500, vwap: 495, chg: 0.009 });
  const s = etfSetup(tqqq, strongUp, 1, 5, 100)!;
  assertEquals([s.mode, s.kind, s.entry], ["etf", "breakout", 80.13]);
  assert(s.why.includes("Same-day trade only"), s.why);
  assertEquals(etfSetup(tqqq, row({ t: "QQQ", p: 500, vwap: 499, chg: 0.002 }), 1, 5, 100), null, "QQQ only up 0.2%");
  assertEquals(etfSetup(tqqq, strongUp, -1, 5, 100), null, "SQQQ needs a down day");
  assertEquals(setupPing(s, false, 100).title, "ETF BUY: TQQQ above $80.13");
});

Deno.test("runner trades trail the move: no target ping, raise-stop pings, exit on the pullback", () => {
  const pos = { t: "BNAI", qty: 9, today: 9, avg: 5.2 };
  const tr = newTrade(pos, row({ atr: 0.5 }), { stop: 4.7, target: 6.62, mode: "runner" })!;
  assertEquals([tr.mode, tr.r1], ["runner", 5.7]);
  assertEquals(dayTradeSignals(tr, row({ p: 5.5 }), 560, 900), []);
  const be = dayTradeSignals(tr, row({ p: 5.75 }), 561, 900);
  assertEquals(be.map((w) => w.kind), ["breakeven"]);
  assert(be[0].body.includes("No fixed target"), be[0].body);
  const half = dayTradeSignals(tr, row({ p: 6.6 }), 562, 900);
  assertEquals(half.map((w) => w.kind), ["target"], "+2R: sell half");
  const up = dayTradeSignals(tr, row({ p: 7.5 }), 600, 900);
  assertEquals(up.map((w) => w.kind), ["breakeven"]);
  assert(up[0].title === "Raise your BNAI stop to $6.25", up[0].title);
  const out = dayTradeSignals(tr, row({ p: 6.2 }), 620, 900);
  assertEquals(out.map((w) => w.kind), ["be_exit"]);
  assert(out[0].body.includes("up $1.00 a share") && out[0].body.includes("$7.50"), out[0].body);
});

Deno.test("news: RSS parsing, catalyst picking and share-offering warnings", () => {
  const google = `<rss><channel><item><title>BNAI stock soars after Brand Engagement Network posts sharp Q3 revenue growth - Quiver Quantitative</title><link>https://news.google.com/x</link><pubDate>Mon, 23 Nov 2026 15:40:00 GMT</pubDate><description>&lt;a href="x"&gt;BNAI stock soars&lt;/a&gt;</description><source url="https://www.quiverquant.com">Quiver Quantitative</source></item>
  <item><title>12 Information Technology Stocks Moving In Monday's Intraday Session - Benzinga</title><pubDate>Mon, 23 Nov 2026 17:00:00 GMT</pubDate><source url="https://www.benzinga.com">Benzinga</source></item></channel></rss>`;
  const yahoo = `<rss><channel><item>
    <description>Brand Engagement Network Inc. (Nasdaq: BNAI) today reported results for the third quarter ended September 30, 2026. Revenue increased to $1.96 million from $60,000 a year earlier.</description>
    <link>https://finance.yahoo.com/a</link><pubDate>Mon, 23 Nov 2026 13:30:00 +0000</pubDate><title>Brand Engagement Network Reports Third Quarter 2026 Results</title></item>
    <item><description>Brand Engagement Network (BNAI) entered into a securities purchase agreement for a $1,051,025 private placement of common stock priced at $8.50 per share.</description><pubDate>Tue, 22 Sep 2026 13:27:00 +0000</pubDate><title>Brand Engagement Network Secures $1 Million</title></item></channel></rss>`;
  const items = [...parseRss(yahoo, "Yahoo Finance"), ...parseRss(google, "Google News")];
  assertEquals(items.length, 4);
  const g = items.find((i) => i.src === "Quiver Quantitative")!;
  assertEquals(g.title, "BNAI stock soars after Brand Engagement Network posts sharp Q3 revenue growth");
  const now = Date.parse("2026-11-23T16:00:00Z");
  const n = classifyNews(items, "BNAI", "Brand Engagement Network", now);
  assertEquals([n.catalyst, n.src, Math.round(n.ageMin!)], ['"BNAI stock soars after Brand Engagement Network posts sharp Q3 revenue growth"', "Quiver Quantitative", 20]);
  assertEquals(n.dilution, null, "the September placement is too old to matter");
  const fresh = parseRss(`<item><title>BNAI announces pricing of $5 million registered direct offering</title><pubDate>Mon, 23 Nov 2026 15:50:00 GMT</pubDate></item>`, "Yahoo Finance");
  const n2 = classifyNews([...items, ...fresh], "BNAI", "Brand Engagement Network", now);
  assert(n2.dilution && n2.dilution.includes("registered direct offering"), String(n2.dilution));
  assertEquals(n2.catalyst, n.catalyst, "the offering headline is never the catalyst");
  assertEquals(classifyNews(items, "BNAI", "Brand Engagement Network", Date.parse("2026-11-26T16:00:00Z")).catalyst, null, "stale news");
});

Deno.test("quoteRows: the 15-second checks read Robinhood quotes", () => {
  const res = { data: { results: [{ quote: { symbol: "NVDA", last_trade_price: "139.965200", venue_last_trade_time: "2026-11-20T14:47:23.804Z", last_non_reg_trade_price: null, venue_last_non_reg_trade_time: null, adjusted_previous_close: "145.98", state: "active" } }] } };
  const [q] = quoteRows(res, { NVDA: 0.4 });
  assertEquals([q.t, q.p, q.atr, q.status], ["NVDA", 139.9652, 0.4, null]);
  assert(Math.abs(q.chg! + 0.0412) < 0.001);
});

Deno.test("pre-market runner list: ranks gappers by move, pre-market volume and float; formats one ping", () => {
  const rows = toRows({ data: { result: { results: [
    { ticker: "APUS", columns: { "% Change": "0.3533", Last: "2.03", Float: "1.144451e+06", "PM high": "2.33", "PM volume": "3.89195e+06", "Avg day volume": "387025.29", Volume: "3.925998210694e+06", Status: "Regular", Name: "Apimeds Pharmaceuticals US" } },
    { ticker: "FLNC", columns: { "% Change": "0.1816", Last: "4.49", Float: "7.6302331e+07", "PM high": "4.67", "PM volume": "1.354564680256e+06", "Avg day volume": "7.3874907403866e+06", Status: "Regular" } },
    { ticker: "AKAN", columns: { "% Change": "0.236", Last: "3.19", Float: "2.385036e+06", "PM high": "3.71", "PM volume": "2.394023e+06", "Avg day volume": "3.885806837060641e+07", Status: "Regular" } },
    { ticker: "ANT", columns: { "% Change": "0.30", Last: "70", "PM volume": "900000", "Avg day volume": "1000000", Status: "Regular" } },
    { ticker: "HALT", columns: { "% Change": "0.90", Last: "5", "PM volume": "900000", "Avg day volume": "1000000", Status: "Halted" } },
    { ticker: "EMBC", columns: { "% Change": "0.0879", Last: "6.25", Float: "4.7118438e+07", "PM high": "6.64", "PM volume": "372138", "Avg day volume": "822208", Status: "Regular" } },
    { ticker: "VECA", columns: { "% Change": "0.287", Last: "13", "PM high": "10.11", "PM volume": "1129342", "Avg day volume": "201188", Status: "Regular" } },
  ] } } });
  assertEquals([rows[0].pmVol, rows[0].pmHi, rows[0].avgVol, rows[0].float], [3891950, 2.33, 387025.29, 1144451]);
  const list = premarketPick(rows, 3);
  assertEquals(list.map((x) => x.t), ["APUS", "VECA", "AKAN"], "AKAN traded its whole float pre-market (it closed +101%); ANT and the halted stock are skipped");
  const three = premarketPick(rows, 5).filter((x) => x.t !== "AKAN").slice(0, 3);
  three[0].catalyst = '"Apimeds wins FDA clearance"'; three[0].catalystSrc = "Benzinga"; three[0].catalystAge = 45; three[0].newsChecked = true;
  three[1].newsChecked = true;
  const p = premarketPing(three);
  assertEquals(p.title, "Pre-market runners: APUS +35%, VECA +29%, FLNC +18%");
  assert(p.body.startsWith("1) APUS $2.03, up 35%, 1.1M-share float, 3.9M shares traded pre-market (10.1x a normal day). News: \"Apimeds wins FDA clearance\" (Benzinga, 45m ago). Key level: the pre-market high $2.33."), p.body);
  assert(p.body.includes("2) VECA $13.00, up 29%, 1.1M shares traded pre-market (5.6x a normal day). No fresh news found.") && !p.body.includes("$10.11"), "a pre-market high below the price is left out: " + p.body);
  assert(p.body.includes("3) FLNC $4.49, up 18%, 76.3M-share float, 1.4M shares traded pre-market (18% of a normal day). Key level: the pre-market high $4.67.") && p.body.endsWith("with the exact amount, stop and target."), p.body);
  assertEquals([p.kind, p.t], ["tracking", ""]);
  assertEquals(premarketPing([]).title, "Pre-market: no strong runners yet");
});

Deno.test("no buy pings on pinned stocks (buyouts) or setups with no room to move", () => {
  // INSM on Nov 24 2026: up 14% on Sanofi's buyout, pinned in a few cents around VWAP.
  const insm = row({ t: "INSM", p: 170.5, vwap: 170.45, hi: 170.55, lo: 170.2, atr: 0.06, rv: 7, chg: 0.143, spr: 0.02 });
  assertEquals(setup(insm, 5, 50), null, "barely moving: no setup");
  assertEquals(setup({ ...insm, atr: 0.4 }, 5, 50), null, "stop inside the noise and almost no room to the target");
  const items = parseRss(`<item><title>Sanofi to acquire Insmed for $172 per share in cash</title><pubDate>Tue, 24 Nov 2026 12:05:00 GMT</pubDate></item>`, "Yahoo Finance");
  const n = classifyNews(items, "INSM", "Insmed Incorporated", Date.parse("2026-11-24T14:47:00Z"));
  assert(n.deal && n.deal.includes("Sanofi to acquire Insmed"), String(n.deal));
  assertEquals(classifyNews([], "INSM", "Insmed", Date.now()).deal, null);
  const small = setup(row({ t: "ABCD", p: 5.08, vwap: 4.75, hi: 5.13, atr: 0.24, rv: 3, chg: 0.18, spr: 0.01 }), 0.3, 2)!;
  const ping = setupPing(small, false, 2);
  assert(/lose about \$0\.\d\d/.test(ping.body) && /make about \$0\.\d\d/.test(ping.body), ping.body);
});

Deno.test("pre-market list skips stocks with little pre-market dollar volume", () => {
  const rows = toRows({ data: { result: { results: [
    { ticker: "THIN", columns: { "% Change": "0.30", Last: "2.10", "PM volume": "40000", "Avg day volume": "36727", Status: "Regular" } },
    { ticker: "VECA", columns: { "% Change": "0.287", Last: "13", "PM volume": "1129342", "Avg day volume": "201188", Status: "Regular" } },
  ] } } });
  assertEquals(premarketPick(rows, 3).map((x) => x.t), ["VECA"], "THIN traded only $84K before the open");
});

// ---------- v10: catching the runners the v9 filters missed (Nov 24-25 2026) ----------
Deno.test("runner volume test: 5x volume, float rotation or a 15-minute burst, plus a dollar-volume floor", () => {
  // Real end-of-day rows from Nov 25 2026.
  const fcuv = row({ t: "FCUV", p: 5.48, chg: 0.485, rv: 0.73, vol: 9006271, float: 880143, vol15: 44931, avgVol: 12372564 });
  const q = runnerQualifies(fcuv);
  assert(q.ok && q.rot! > 10, "FCUV failed v9's 5x rule (its 10-day average was inflated) but traded its float 10 times");
  const nrsn = row({ t: "NRSN", p: 1.89, chg: 0.718, rv: 3885, vol: 80839079, float: 2088261, vol15: 580659, avgVol: 20804 });
  assert(runnerQualifies(nrsn).ok);
  const burst = row({ t: "BRST", p: 4, chg: 0.2, rv: 1.5, vol: 600000, float: 15e6, vol15: 400000, avgVol: 1e6 });
  const b = runnerQualifies(burst);
  assert(b.ok && b.surge! > 10, "15-minute burst: 400K shares in 15 minutes vs ~38K at a normal pace");
  const cue = row({ t: "CUE", p: 8.185, chg: 0.195, rv: 0.28, vol: 954541, float: 8013609, vol15: 19825, avgVol: 3365276 });
  assertEquals(runnerQualifies(cue).reason, "volume", "up 19% on light volume: not a runner");
  const prfx = row({ t: "PRFX", p: 0.9098, chg: 0.28, rv: 4.2, vol: 511960, float: 3499054, vol15: 11147, avgVol: 120828 });
  assertEquals(runnerQualifies(prfx).reason, "dollar_vol", "$466K traded: too thin");
  assertEquals(runnerQualifies(row({ ...nrsn, chg: 0.1 })).reason, "chg");
});

Deno.test("sub-$2 runners: tick-sized entries, a 1.5% spread limit, and reasons when there's no setup", () => {
  const { risk, cap } = sizing("R", 100);
  const bglc = row({ t: "BGLC", p: 1.25, chg: 1.12, rv: 4262, vol: 47e6, float: 3.1e6, vwap: 1.10, hi: 1.26, atr: 0.03, spr: 0.01, status: "Regular" });
  const c = runnerCheck(bglc, risk, cap);
  assertEquals([c.reason, c.s?.kind], ["ok", "breakout"]);
  assertEquals(c.s!.entry, 1.27, "one cent above the high (stocks over $1 trade in whole cents)");
  assertEquals(runnerCheck({ ...bglc, spr: 0.025 }, risk, cap).reason, "spread", "2% spread is too wide even under $2");
  assertEquals(runnerCheck({ ...bglc, p: 3.0, vwap: 2.7, hi: 3.02, atr: 0.06, spr: 0.04 }, risk, cap).reason, "spread", "1.3% is too wide at $2+");
  assertEquals(runnerCheck({ ...bglc, p: 1.05 }, risk, cap).reason, "below_vwap");
  assertEquals(runnerCheck({ ...bglc, status: "Halted" }, risk, cap).reason, "halted");
  assertEquals(runnerCheck({ ...bglc, p: 1.6, hi: 1.63 }, risk, cap).reason, "extended");
  const fcuv = runnerCheck(row({ t: "FCUV", p: 6.4, chg: 0.77, rv: 0.6, vol: 2.6e6, float: 880143, vwap: 6.0, hi: 6.45, atr: 0.2, spr: 0.03, status: "Regular" }), risk, cap);
  assert(fcuv.s && fcuv.s.why.includes("float"), "the why names the float rotation, not '0x normal volume': " + fcuv.s?.why);
  const toppish = runnerCheck(row({ t: "TOPP", p: 0.582, chg: 0.84, rv: 813, vol: 127e6, float: 3.02e6, vwap: 0.53, hi: 0.585, atr: 0.012, spr: 0.0024, status: "Regular" }), risk, cap);
  assert(toppish.s && toppish.s.entry > 0.585 && toppish.s.entry < 0.587, "sub-$1 entries stay a fraction of a cent above the high: " + toppish.s?.entry);
  assertEquals(runnerCheck(row({ t: "TOPP", p: 0.56, chg: 0.8, vwap: 0.53, hi: 0.59, atr: 0.012, spr: 0.0024, status: "Regular" }), risk, cap).reason, "no_setup", "between the high and VWAP: wait");
});

Deno.test("pre-market list is judged by today's pre-market dollar volume, not the stock's history (NRSN on Nov 25)", () => {
  const rows = toRows({ data: { result: { results: [
    // NRSN at 8:20 AM: up ~100% on 18M shares; it normally trades ~21K shares a day. v9 dropped it for that tiny average.
    { ticker: "NRSN", columns: { "% Change": "1.02", Last: "2.17", Float: "2.088261e+06", "PM high": "4.63", "PM volume": "1.79e+07", "Avg day volume": "20804", Status: "Regular" } },
    { ticker: "OMH", columns: { "% Change": "0.23", Last: "4.58", Float: "2.1e+06", "PM volume": "900000", "Avg day volume": "700000", Status: "Regular" } },
  ] } } });
  const list = premarketPick(rows, 3);
  assertEquals(list.map((x) => x.t), ["NRSN", "OMH"]);
  const p = premarketPing(list);
  assert(p.body.includes("Key level: the pre-market high $4.63"), p.body);
});

Deno.test("pre-market alerts: big runners before the open get one early heads-up each", () => {
  const rows = toRows({ data: { result: { results: [
    { ticker: "NRSN", name: "NeuroSense", columns: { "% Change": "1.80", Last: "3.02", Float: "2.088261e+06", "PM high": "4.63", "PM volume": "1.5e+07", "Avg day volume": "20804", Status: "Regular", Name: "NeuroSense Therapeutics" } },
    { ticker: "SMAL", columns: { "% Change": "0.45", Last: "1.20", "PM volume": "900000", "Avg day volume": "50000", Status: "Regular" } },
    { ticker: "MILD", columns: { "% Change": "0.18", Last: "6.00", "PM volume": "2000000", "Avg day volume": "900000", Status: "Regular" } },
    { ticker: "ANT", columns: { "% Change": "0.40", Last: "90", "PM volume": "900000", Status: "Regular" } },
  ] } } });
  const list = pmAlertPick(rows);
  assertEquals(list.map((x) => x.t), ["NRSN"], "SMAL traded $1.1M (under $2M), MILD is up only 18%, ANT is never called");
  list[0].catalyst = '"NeuroSense announces PrimeC data"'; list[0].catalystSrc = "GlobeNewswire"; list[0].catalystAge = 3; list[0].newsChecked = true;
  const w = pmAlertPing(list[0]);
  assertEquals(w.title, "PRE-MARKET RUNNER: NRSN +180% at $3.02");
  assert(w.body.includes("15M shares") && w.body.includes("$45M") && w.body.includes("2.1M-share float") && w.body.includes("GlobeNewswire, 3m ago") && w.body.includes("limit order") && w.body.includes("pre-market high $4.63"), w.body);
  assertEquals([w.t, w.kind, w.priority], ["NRSN", "pm_runner", 4]);
});

Deno.test("runner trades: sell half at +2R, then the rest's stop never drops below +0.5R", () => {
  const pos = { t: "ALGS", qty: 12, today: 12, avg: 2.0 };
  const tr = newTrade(pos, row({ atr: 0.15 }), { stop: 1.8, target: 2.6, mode: "runner" })!; // r = 0.20
  assertEquals(dayTradeSignals(tr, row({ p: 2.21 }), 541, 900).map((w) => w.kind), ["breakeven"]);
  const half = dayTradeSignals(tr, row({ p: 2.45 }), 545, 900);
  assertEquals(half.map((w) => w.kind), ["target"]);
  assert(half[0].title === "TAKE SOME PROFIT: ALGS up 2R" && half[0].body.includes("Sell half now") && half[0].body.includes("$2.10"), half[0].title + " | " + half[0].body);
  assertEquals(dayTradeSignals(tr, row({ p: 2.47 }), 546, 900), [], "no second take-profit ping");
  const out = dayTradeSignals(tr, row({ p: 2.09 }), 560, 900);
  assertEquals(out.map((w) => w.kind), ["be_exit"], "the rest exits at its +0.5R stop, still a winner");
});

// Synthetic 1-minute bars in Central time on Wed Nov 25 2026 (UTC-6).
function bar(hhmm: string, o: number, h: number, l: number, c: number, v: number, s = "reg"): Bar {
  const [hh, mm] = hhmm.split(":").map(Number);
  return { at: Date.UTC(2026, 10, 25, hh + 6, mm), o, h, l, c, v, s };
}
function minutes(from: string, n: number, f: (i: number) => [number, number, number, number, number]): Bar[] {
  const [hh, mm] = from.split(":").map(Number);
  return Array.from({ length: n }, (_, i) => { const t = hh * 60 + mm + i; const [o, h, l, c, v] = f(i); return bar(`${Math.floor(t / 60)}:${t % 60}`, o, h, l, c, v); });
}

Deno.test("replay: parses Robinhood bars and summarizes the day (pre-market high, high of day, when it crossed +20%)", () => {
  const res = { data: { results: [{ symbol: "XYZ", bars: [
    { begins_at: "2026-11-25T13:00:00Z", open_price: "1.0", high_price: "1.0", low_price: "1.0", close_price: "1.0", volume: 0, session: "pre", interpolated: true },
    { begins_at: "2026-11-25T13:01:00Z", open_price: "1.0", high_price: "1.4", low_price: "1.0", close_price: "1.3", volume: 50000, session: "pre" },
    { begins_at: "2026-11-25T14:30:00Z", open_price: "1.3", high_price: "1.48", low_price: "1.25", close_price: "1.45", volume: 90000, session: "reg" },
    { begins_at: "2026-11-25T14:31:00Z", open_price: "1.45", high_price: "1.6", low_price: "1.2", close_price: "1.25", volume: 70000, session: "reg" },
  ] }] } };
  const bars = barsFrom(res).XYZ;
  assertEquals(bars.length, 3, "interpolated gap-fill bars are dropped");
  const sum = replaySummary(bars, 1.0);
  assertEquals([sum.pmHi, sum.pmVol, sum.open, sum.hod, sum.close], [1.4, 50000, 1.3, 1.6, 1.25]);
  assertEquals([sum.pmHiAt, sum.hodAt], ["7:01 AM", "8:31 AM"]);
  assertEquals(sum.crosses["20"].at, "7:01 AM", "first crossed +20% pre-market");
  assertEquals(sum.crosses["50"].at, "8:31 AM");
  assertEquals(sum.lowAfterHod, 1.2);
});

Deno.test("replay: a runner that breaks out and trails is a winner; one that fades is a 1R loss", () => {
  const info = { float: 2e6, avgVol: 50000 };
  // Opens +10%, climbs to +60% by 9:05, then fades: the trail should bank most of it.
  const up = [
    ...minutes("8:30", 5, (i) => { const p = 1.10 + i * 0.01; return [p, p + 0.01, p - 0.01, p + 0.005, 60000]; }),
    ...minutes("8:35", 30, (i) => { const p = 1.15 + i * 0.015; return [p, p + 0.02, p - 0.005, p + 0.012, 120000]; }),
    ...minutes("9:05", 30, (i) => { const p = 1.60 - i * 0.012; return [p, p + 0.005, p - 0.015, p - 0.01, 40000]; }),
  ];
  const win = replaySim(up, 1.0, info);
  assert(win.filled, JSON.stringify(win));
  assert(win.r! > 1.5, "banked more than 1.5R: " + JSON.stringify(win));
  assert(win.partial === true, "sold half at +2R");
  // Pops to +27%, triggers the breakout at 8:36, then collapses: stopped out for about -1R.
  const fade = [
    ...minutes("8:30", 6, (i) => { const p = 1.15 + i * 0.02; return [p, p + 0.02, p - 0.005, p + 0.015, 150000]; }),
    bar("8:36", 1.27, 1.30, 1.26, 1.27, 120000),
    ...minutes("8:37", 30, (i) => { const p = 1.26 - i * 0.02; return [p, p + 0.005, p - 0.02, p - 0.015, 90000]; }),
  ];
  const loss = replaySim(fade, 1.0, info);
  assert(loss.filled && loss.r! <= -0.9 && loss.r! >= -1.6 && loss.exitWhy === "stop", "a fade costs about 1R: " + JSON.stringify(loss));
  const none = replaySim(up.map((b) => ({ ...b, v: 100 })), 1.0, info);
  assertEquals([none.filled, none.reason], [false, "never qualified"], "no volume, no trade");
});

Deno.test("v16.4: no TRIGGERED buy ping once the price ran past the target or over 1R above the trigger (DOCU Dec 4)", () => {
  const t0 = Date.now();
  const docu: Armed = { t: "DOCU", kind: "breakout", entry: 83.6, stop: 82.2, target: 86.4, at: t0, state: "armed", paper: false, mode: "std", risk: 1.19, dollars: 70.87, shares: 0.85 };
  const w = armedSignals(docu, row({ p: 90.73 }), t0 + 60000, 4);
  assertEquals([w.length, w[0].kind, docu.state], [1, "ran_past", "dead"]);
  assertEquals([w[0].entry, w[0].stop, w[0].target], [undefined, undefined, undefined]);
  assert(w[0].title.startsWith("SKIP: DOCU"), w[0].title);
  assert(w[0].body.includes("past the $86.40 target"), w[0].body);
  assertEquals(armedSignals(docu, row({ p: 84 }), t0 + 120000, 4), []); // dead: no buy ping when it comes back
  const a: Armed = { t: "XYZ", kind: "breakout", entry: 11.02, stop: 10.4, target: 13.5, at: t0, state: "armed", paper: false };
  const over = armedSignals(a, row({ p: 11.7 }), t0 + 60000, 4); // 1.10R over the trigger, under the target
  assertEquals([over[0].kind, a.state], ["ran_past", "dead"]);
  assert(over[0].body.includes("1.1R over the trigger"), over[0].body);
  const ok: Armed = { ...a, state: "armed" };
  const hit = armedSignals(ok, row({ p: 11.6 }), t0 + 60000, 4); // 0.94R over: still a normal trigger
  assertEquals([hit[0].kind, hit[0].entry, ok.state], ["triggered", 11.02, "triggered"]);
  const runner: Armed = { ...a, state: "armed", mode: "runner", target: 0 };
  assertEquals(armedSignals(runner, row({ p: 12 }), t0 + 60000, 4)[0].kind, "ran_past"); // no target: the 1R test alone
});
// ---------- Lab v11 (Nov 25 2026): tunable runner stops and exits, multi-variant replays ----------
Deno.test("triggered pings show cents when the stop costs under $10 (CTRI said 'about $0' on Nov 25)", () => {
  const t0 = Date.now();
  const a: Armed = { t: "CTRI", kind: "breakout", entry: 22, stop: 21.68, target: 22.64, at: t0, state: "armed", paper: false, mode: "std", risk: 0.16, dollars: 11.27, shares: 0.51 };
  const w = armedSignals(a, row({ p: 22 }), t0 + 60000, 2);
  assert(w[0].body.includes("the stop costs about $0.16"), w[0].body);
  const big: Armed = { ...a, state: "armed", risk: 12.5, dollars: 125, shares: 5.7 };
  assert(armedSignals(big, row({ p: 22 }), t0 + 60000, 2)[0].body.includes("the stop costs about $13"), "whole dollars from $10 up");
});

Deno.test("runner stop widths are tunable; the defaults keep the v10 stops", () => {
  const { risk, cap } = sizing("R", 100);
  const pb = row({ t: "ALGS", p: 2.01, chg: 0.35, rv: 11, vol: 9e6, float: 5.3e6, vwap: 1.94, hi: 2.4, atr: 0.08, spr: 0.01, status: "Regular" });
  const base = runnerCheck(pb, risk, cap).s!;
  assertEquals([base.kind, base.stop], ["pullback", 1.88], "VWAP 1.94 - 0.8 ATR");
  assertEquals(runnerCheck(pb, risk, cap, { ...RUNNER_DEFAULTS, pbStop: 0.8 }).s!.stop, 1.88);
  const wide = runnerCheck(pb, risk, cap, { ...RUNNER_DEFAULTS, pbStop: 1.5 }).s!;
  assertEquals(wide.stop, 1.82, "VWAP 1.94 - 1.5 ATR");
  const nb = runnerCheck(pb, 5, 1e9).s!, nw = runnerCheck(pb, 5, 1e9, { ...RUNNER_DEFAULTS, pbStop: 1.5 }).s!;
  assert(Math.abs(nw.riskUsd - nb.riskUsd) < 1e-9 && nw.shares < nb.shares, "uncapped, a wider stop buys fewer shares for the same risk");
  const bo = row({ t: "BNAI", p: 5.08, vwap: 4.75, hi: 5.13, atr: 0.5, rv: 12, chg: 0.51, float: 5.1e6, spr: 0.02, status: "Regular" });
  assertEquals(runnerCheck(bo, risk, cap).s!.stop, 4.7);
  assertEquals(runnerCheck(bo, risk, cap, { ...RUNNER_DEFAULTS, boStop: 0.5 }).s!.stop, 4.93, "a tighter cap: at most 0.5 ATR under the 5.18 entry");
});

Deno.test("runner exits are tunable per trade: later breakeven, later half-off, wider trail", () => {
  const pos = { t: "ALGS", qty: 12, today: 12, avg: 2.0 };
  const ex = { ...RUNNER_EXIT, be: 1.5, part: 3, trailFrom: 2, trailAtr: 4 };
  const tr = newTrade(pos, row({ atr: 0.05 }), { stop: 1.8, target: 2.6, mode: "runner" }, ex)!; // r = 0.20
  assertEquals([tr.r1, tr.ex?.be, tr.ex?.part], [2.3, 1.5, 3]);
  assertEquals(dayTradeSignals(tr, row({ p: 2.21 }), 541, 900), [], "+1R: no breakeven move yet");
  const be = dayTradeSignals(tr, row({ p: 2.31 }), 542, 900);
  assertEquals(be.map((w) => w.kind), ["breakeven"]);
  assert(be[0].body.includes("is up 1.5R"), be[0].body);
  const raise = dayTradeSignals(tr, row({ p: 2.45 }), 543, 900);
  assert(raise.length === 1 && raise[0].title === "Raise your ALGS stop to $2.25", "+2.25R: a raise-stop ping (4 ATR under the high), no half-off until +3R: " + JSON.stringify(raise.map((w) => w.title)));
  const half = dayTradeSignals(tr, row({ p: 2.61 }), 544, 900);
  assertEquals(half.map((w) => w.kind), ["target"]);
  assert(half[0].title === "TAKE SOME PROFIT: ALGS up 3R", half[0].title);
  assertEquals(dayTradeSignals(tr, row({ p: 2.42 }), 560, 900), [], "4 ATR trail (2.41) still holds at 2.42");
  assertEquals(dayTradeSignals(tr, row({ p: 2.4 }), 561, 900).map((w) => w.kind), ["be_exit"]);
  const std = newTrade({ t: "LI", qty: 8, today: 8, avg: 11.53 }, row({ atr: 0.1 }), { stop: 11.36, target: 11.93 }, ex)!;
  assertEquals([std.r1, std.ex], [11.7, undefined], "standard setups keep the +1R breakeven and ignore runner exits");
  const old = newTrade(pos, row({ atr: 0.05 }), { stop: 1.8, target: 2.6, mode: "runner" })!;
  assertEquals([old.r1, old.ex], [2.2, undefined], "no exit options: the v10 runner rules");
});

Deno.test("replayTrades: defaults match replaySim; exit variants and re-entries change the result", () => {
  const info = { float: 2e6, avgVol: 50000 };
  const up = [
    ...minutes("8:30", 5, (i) => { const p = 1.10 + i * 0.01; return [p, p + 0.01, p - 0.01, p + 0.005, 60000]; }),
    ...minutes("8:35", 30, (i) => { const p = 1.15 + i * 0.015; return [p, p + 0.02, p - 0.005, p + 0.012, 120000]; }),
    ...minutes("9:05", 30, (i) => { const p = 1.60 - i * 0.012; return [p, p + 0.005, p - 0.015, p - 0.01, 40000]; }),
  ];
  const one = replaySim(up, 1.0, info);
  assertEquals(replayTrades(up, 1.0, info)[0], one, "same first trade");
  assertEquals(replayTrades(up, 1.0, info, RUNNER_DEFAULTS, 900, EXIT_DEFAULTS).length, 1);
  const noHalf = replaySim(up, 1.0, info, RUNNER_DEFAULTS, 900, { part: 99 });
  assert(noHalf.filled && noHalf.partial === false, JSON.stringify(noHalf));
  // A fade that stops out, a quiet hour, then a second surge from 10:20.
  const fade = [
    ...minutes("8:30", 6, (i) => { const p = 1.15 + i * 0.02; return [p, p + 0.02, p - 0.005, p + 0.015, 150000]; }),
    bar("8:36", 1.27, 1.30, 1.26, 1.27, 120000),
    ...minutes("8:37", 30, (i) => { const p = 1.26 - i * 0.02; return [p, p + 0.005, p - 0.02, p - 0.015, 90000]; }),
    ...minutes("9:07", 73, () => [0.70, 0.705, 0.695, 0.70, 20000]),
    ...minutes("10:20", 40, (i) => { const p = 0.70 + i * 0.03; return [p, p + 0.03, p - 0.005, p + 0.025, 150000]; }),
    ...minutes("11:00", 20, (i) => { const p = 1.90 - i * 0.04; return [p, p + 0.005, p - 0.04, p - 0.035, 80000]; }),
  ];
  const single = replayTrades(fade, 1.0, info);
  assertEquals(single.length, 1);
  assertEquals(single[0].exitWhy, "stop");
  const two = replayTrades(fade, 1.0, info, RUNNER_DEFAULTS, 900, { trades: 2 });
  assertEquals(two.length, 2, JSON.stringify(two));
  assertEquals(two[0], single[0], "the first trade is unchanged");
  assert(two[1].fillAt! >= "10:20", "the re-entry comes with the second surge: " + JSON.stringify(two[1]));
  assertEquals(replayTrades(fade, 1.0, info, RUNNER_DEFAULTS, 900, { trades: 2, rearm: 200 }).length, 1, "blocked for 200 minutes after the first arm");
});

Deno.test("replayAgg and parseVariants: the Lab's one-call A/B summaries", () => {
  const agg = replayAgg([[{ filled: true, r: 2 }, { filled: true, r: -1 }], [{ filled: false, reason: "never qualified" }], [{ filled: true, r: 0 }]]);
  assertEquals(agg, { trades: 3, wins: 1, losses: 1, totalR: 1, avgR: 0.33, worst: -1 });
  assertEquals(replayAgg([[{ filled: false }]]), { trades: 0, wins: 0, losses: 0, totalR: 0, avgR: null, worst: null });
  const v = parseVariants("be:1.5,trailAtr:4~pbStop:1.5,minDollarVol:500000~bogus:1,trades:x");
  assertEquals(v.map((x) => x.name), ["be:1.5,trailAtr:4", "pbStop:1.5,minDollarVol:500000", "bogus:1,trades:x"]);
  assertEquals([v[0].ro, v[0].xo], [{}, { be: 1.5, trailAtr: 4 }]);
  assertEquals([v[1].ro, v[1].xo], [{ pbStop: 1.5, minDollarVol: 500000 }, {}]);
  assertEquals([v[2].ro, v[2].xo], [{}, {}]);
  assertEquals(parseVariants(null), []);
  assertEquals(parseVariants("a:1~b:2~c:3~d:4~e:5~f:6~g:7").length, 6, "at most 6 variants a call");
});

// ---------- Lab v12 (Nov 26 2026): no chasing breakouts on runners already up 50%+ ----------
Deno.test("late breakouts: boMaxChg blocks new-high entries once a runner is already up that much; pullbacks still qualify", () => {
  const { risk, cap } = sizing("R", 100);
  assertEquals(RUNNER_DEFAULTS.boMaxChg, undefined, "off by default: the live rules are unchanged until config sets it");
  const bnai = row({ t: "BNAI", p: 5.08, vwap: 4.75, hi: 5.13, atr: 0.5, rv: 12, chg: 0.51, float: 5.1e6, spr: 0.02, status: "Regular" });
  assertEquals(runnerCheck(bnai, risk, cap).s!.kind, "breakout");
  const late = runnerCheck(bnai, risk, cap, { ...RUNNER_DEFAULTS, boMaxChg: 0.5 });
  assertEquals([late.s, late.reason], [null, "late_breakout"], "up 51%: no breakout entry");
  assertEquals(runnerCheck({ ...bnai, chg: 0.45 }, risk, cap, { ...RUNNER_DEFAULTS, boMaxChg: 0.5 }).s!.kind, "breakout", "up 45%: still allowed");
  assertEquals(runnerCheck(bnai, risk, cap, { ...RUNNER_DEFAULTS, boMaxChg: 0 }).s!.kind, "breakout", "0 means off");
  const pb = row({ t: "ALGS", p: 2.01, chg: 0.8, rv: 11, vol: 9e6, float: 5.3e6, vwap: 1.94, hi: 2.4, atr: 0.08, spr: 0.01, status: "Regular" });
  const p = runnerCheck(pb, risk, cap, { ...RUNNER_DEFAULTS, boMaxChg: 0.5 });
  assertEquals([p.reason, p.s?.kind], ["ok", "pullback"], "a pullback toward VWAP on a stock up 80% is still a setup");
  assertEquals(runnerCheck({ ...bnai, p: 4.7 }, risk, cap, { ...RUNNER_DEFAULTS, boMaxChg: 0.5 }).reason, "below_vwap", "the earlier checks still come first");
});

Deno.test("late breakouts in replays: boMaxChg is a /replay variant key and leaves early breakouts alone", () => {
  assertEquals(parseVariants("boMaxChg:0.5,be:1.5").map((v) => [v.ro, v.xo]), [[{ boMaxChg: 0.5 }, { be: 1.5 }]]);
  const info = { float: 2e6, avgVol: 50000 };
  const up = [
    ...minutes("8:30", 5, (i) => { const p = 1.10 + i * 0.01; return [p, p + 0.01, p - 0.01, p + 0.005, 60000]; }),
    ...minutes("8:35", 30, (i) => { const p = 1.15 + i * 0.015; return [p, p + 0.02, p - 0.005, p + 0.012, 120000]; }),
    ...minutes("9:05", 30, (i) => { const p = 1.60 - i * 0.012; return [p, p + 0.005, p - 0.015, p - 0.01, 40000]; }),
  ];
  assertEquals(replaySim(up, 1.0, info, { ...RUNNER_DEFAULTS, boMaxChg: 0.5 }), replaySim(up, 1.0, info), "the breakout came at +16%: same trade");
  const fade = [
    ...minutes("8:30", 6, (i) => { const p = 1.15 + i * 0.02; return [p, p + 0.02, p - 0.005, p + 0.015, 150000]; }),
    bar("8:36", 1.27, 1.30, 1.26, 1.27, 120000),
    ...minutes("8:37", 30, (i) => { const p = 1.26 - i * 0.02; return [p, p + 0.005, p - 0.02, p - 0.015, 90000]; }),
  ];
  assertEquals(replaySim(fade, 1.0, info).kind, "breakout", "base rules buy the +27% breakout that fades");
  const capped = replaySim(fade, 1.0, info, { ...RUNNER_DEFAULTS, boMaxChg: 0.2 });
  assert(!capped.filled || capped.kind === "pullback", "with a +20% cap the late breakout is skipped: " + JSON.stringify(capped));
});

// ---------- Lab v13 (Nov 28 2026): ANTU, the replay universe, one SELL ping, fresh re-entry stops, 1-minute ping grading ----------
const upBars = () => [
  ...minutes("8:30", 5, (i) => { const p = 1.10 + i * 0.01; return [p, p + 0.01, p - 0.01, p + 0.005, 60000]; }),
  ...minutes("8:35", 30, (i) => { const p = 1.15 + i * 0.015; return [p, p + 0.02, p - 0.005, p + 0.012, 120000]; }),
  ...minutes("9:05", 30, (i) => { const p = 1.60 - i * 0.012; return [p, p + 0.005, p - 0.015, p - 0.01, 40000]; }),
] as Bar[];
const fadeBars = () => [
  ...minutes("8:30", 6, (i) => { const p = 1.15 + i * 0.02; return [p, p + 0.02, p - 0.005, p + 0.015, 150000]; }),
  bar("8:36", 1.27, 1.30, 1.26, 1.27, 120000),
  ...minutes("8:37", 30, (i) => { const p = 1.26 - i * 0.02; return [p, p + 0.005, p - 0.02, p - 0.015, 90000]; }),
] as Bar[];

Deno.test("no calls on ANTU or on anything named after Anthropic", () => {
  assert(noCall("ANT") && noCall("ANTU") && noCall("ZZZZ", "Anthropic Leveraged Fund"), "ANT, ANTU and Anthropic-named funds");
  assert(!noCall("ANTX", "Antero Resources") && !noCall("XYZ", "Anthropology Learning Inc"), "other names are fine");
  const rows = toRows({ data: { result: { results: [
    { ticker: "ANTU", columns: { "% Change": "0.40", Last: "30", "PM volume": "900000", "Avg day volume": "1000000", Status: "Regular", Name: "Tradr 2X Long ANT Daily ETF" } },
    { ticker: "ZZZZ", columns: { "% Change": "0.35", Last: "12", "PM volume": "900000", "Avg day volume": "1000000", Status: "Regular", Name: "Anthropic Leveraged Fund" } },
    { ticker: "VECA", columns: { "% Change": "0.287", Last: "13", "PM volume": "1129342", "Avg day volume": "201188", Status: "Regular" } },
  ] } } });
  assertEquals(premarketPick(rows, 5).map((x) => x.t), ["VECA"]);
  assertEquals(pmAlertPick(rows, 0.3, 1e6).map((x) => x.t), [], "no pre-market alert on ANTU either");
  assertEquals(holdSignals({ t: "ANTU", qty: 1, today: 0, avg: 40 }, row({ t: "ANTU", p: 30, chg: -0.1 }), 35, 8, true), []);
  assertEquals(holdSignals({ t: "ZZZZ", qty: 1, today: 0, avg: 40 }, row({ t: "ZZZZ", name: "Anthropic Leveraged Fund", p: 30, chg: -0.1 }), 35, 8, true), []);
});

Deno.test("replay universe: only the prices and floats the live runner scan can see", () => {
  const info = { float: 2e6, avgVol: 50000 }, up = upBars();
  const scale = (k: number) => up.map((b) => ({ ...b, o: b.o * k, h: b.h * k, l: b.l * k, c: b.c * k }));
  assertEquals(RUNNER_MAX_FLOAT, 20_000_000);
  assert(replaySim(up, 1.0, info).filled, "the base trade");
  assertEquals(replaySim(scale(0.3), 0.3, info).reason, "never qualified", "under the $0.50 floor");
  assert(replaySim(scale(0.3), 0.3, info, { ...RUNNER_DEFAULTS, minPrice: 0.2, minDollarVol: 300000 }).filled, "a lower minPrice override trades it");
  assertEquals(replaySim(scale(40), 40, info).reason, "never qualified", "over $30");
  assert(replaySim(scale(40), 40, info, { ...RUNNER_DEFAULTS, maxPrice: 100 }).filled, "a higher maxPrice override trades it");
  assertEquals(replaySim(up, 1.0, { float: 25e6, avgVol: 50000 }).reason, "never qualified", "a 25M float is outside the universe");
  assert(replaySim(up, 1.0, { float: null, avgVol: 50000 }).filled, "an unknown float passes, like the live scan");
});

Deno.test("a new position already through its stop gets the SELL ping alone (PDC, Nov 27)", () => {
  const ex = { ...RUNNER_EXIT, be: 1.5 };
  const mk = () => newTrade({ t: "PDC", qty: 60, today: 60, avg: 0.71 }, row({ atr: 0.01 }), { stop: 0.6514, target: 0.888, mode: "runner" }, ex)!;
  assertEquals(openTradePings(mk(), row({ p: 0.6245 }), 576, 720).map((w) => w.kind), ["stop"]);
  assertEquals(openTradePings(mk(), row({ p: 0.72 }), 576, 720).map((w) => w.kind), ["tracking"]);
  assertEquals(openTradePings(mk(), undefined, 576, 720).map((w) => w.kind), ["tracking"]);
  assertEquals(openTradePings(mk(), row({ p: 0.72 }), 706, 720).map((w) => w.kind), ["tracking", "closeout"]);
});

Deno.test("re-entries get fresh stops, not the morning setup's (PDC re-entry at $0.79 kept a $0.65 stop on Nov 27)", () => {
  const t0 = Date.UTC(2026, 10, 27, 15, 32);
  const armed: Armed[] = [{ t: "PDC", kind: "pullback", entry: 0.71, stop: 0.6514, target: 0.888, at: t0, state: "triggered", paper: false, mode: "runner" }];
  const first = planFor(armed, "PDC", undefined);
  assertEquals([first.re, first.plan?.stop], [false, 0.6514], "the first entry uses the setup");
  const again = planFor(armed, "PDC", t0 + 4 * 60000);
  assertEquals([again.re, again.plan, again.mode], [true, null, "runner"], "that setup was armed before the 9:36 stop-out");
  const tr = newTrade({ t: "PDC", qty: 60, today: 60, avg: 0.79 }, row({ atr: 0.02 }), again.plan, { ...RUNNER_EXIT, be: 1.5 }, { mode: again.mode, re: again.re })!;
  assertEquals([tr.stop, tr.src, tr.mode, tr.re, tr.ex?.be, tr.r1], [0.75, "auto", "runner", true, 1.5, 0.85], "2 ATR under the re-entry (5% risk, not 18%); breakeven at +1.5R");
  assert(trackingPing(tr).body.includes("fresh levels for this re-entry"), trackingPing(tr).body);
  const newer = planFor([...armed, { ...armed[0], entry: 0.8, stop: 0.76, at: t0 + 30 * 60000 }], "PDC", t0 + 4 * 60000);
  assertEquals([newer.re, newer.plan?.stop], [false, 0.76], "a setup armed after the stop-out is fresh");
  assertEquals(planFor(armed, "XYZ", null), { plan: null, re: false }, "no setup: auto levels as before");
  const auto = newTrade({ t: "XYZ", qty: 3, today: 3, avg: 10 }, row({ atr: 0.05 }), null)!;
  assertEquals([auto.stop, auto.r1, auto.re, auto.ex], [9.9, 10.1, undefined, undefined], "first-time auto levels are unchanged");
});

Deno.test("gradePing: a setup ping scored on 1-minute bars as if he took it exactly as pinged", () => {
  const at = (hhmm: string) => bar(hhmm, 1, 1, 1, 1, 0).at;
  const win = gradePing(upBars(), { kind: "breakout", entry: 1.2, stop: 1.1, target: 1.5, at: at("8:35") + 20000, runner: true });
  assert(win.outcome === "win" && win.partial === true && win.r! > 1.5 && win.fillAt === "8:37 AM" && win.why === "trail", JSON.stringify(win));
  const pb = gradePing(fadeBars(), { kind: "pullback", entry: 1.27, stop: 1.2, target: 1.48, at: at("8:36") + 5000, runner: true });
  assertEquals([pb.outcome, pb.r, pb.why, pb.exitAt], ["loss", -1, "stop", "8:39 AM"]);
  const dead = gradePing(fadeBars(), { kind: "breakout", entry: 1.35, stop: 1.25, target: 1.65, at: at("8:40"), runner: true });
  assertEquals([dead.outcome, dead.r, dead.why], ["no_fill", null, "hit the stop before breaking out"]);
  const flat = minutes("9:00", 120, () => [10, 10.02, 9.99, 10, 50000]);
  assertEquals(gradePing(flat, { kind: "breakout", entry: 10.2, stop: 9.9, target: 10.8, at: at("9:00"), runner: false }).why, "never broke out in time");
  const std = [
    ...minutes("9:01", 8, (i) => { const p = 10 + 0.06 * i; return [p, p + 0.02, p - 0.02, p + 0.01, 50000]; }),
    ...minutes("9:09", 10, (i) => { const p = 10.44 - 0.04 * i; return [p, p + 0.01, p - 0.05, p - 0.02, 50000]; }),
  ];
  const s = gradePing(std, { kind: "pullback", entry: 10, stop: 9.8, target: 10.4, at: at("9:00") + 30000, runner: false });
  assertEquals([s.outcome, s.partial, s.r, s.why, s.exitP], ["win", true, 1.5, "trail", 10.2], "half at the $10.40 target (+2R), the rest out at the +1R lock");
  const late = gradePing(minutes("14:40", 10, (i) => { const p = 10 + 0.01 * i; return [p, p + 0.01, p - 0.005, p + 0.005, 50000]; }), { kind: "pullback", entry: 10, stop: 9.8, target: 10.4, at: at("14:40"), runner: false });
  assertEquals([late.why, late.exitAt], ["close", "2:45 PM"], "out 15 minutes before the close");
  assertEquals(gradePing([], { kind: "pullback", entry: 1, stop: 0.9, target: 1.2, at: 0, runner: true }).outcome, "no_data");
  assertEquals(gradePing(upBars(), { kind: "pullback", entry: 1, stop: 1.1, target: 1.2, at: at("8:40"), runner: true }).why, "bad levels");
});

// ---------- v14 (Nov 29 2026): every hour Robinhood trades, extended-hours plans at half risk, the Paper fix ----------
import { ahAlertPick, ahAlertPing, ahScan, DEFAULT_RISK, isPaper, phaseOf, pmHours, pmOpenPing, scanDue, sizeFor, tickDown, tickUp, xhArmed, xhPlan, xhPlanText, type Pos } from "../scanner/logic.ts";

Deno.test("session v14: early 3-6 AM, pre-market from 6:00, after-hours to 7:00 PM, closed otherwise", () => {
  const at = (iso: string) => phaseOf(session(new Date(iso)));
  assertEquals(at("2026-11-30T08:59:00Z"), "closed"); // Mon 2:59 AM CT
  assertEquals(at("2026-11-30T09:00:00Z"), "early");  // 3:00 AM
  assertEquals(at("2026-11-30T11:59:00Z"), "early");  // 5:59 AM
  assertEquals(at("2026-11-30T12:00:00Z"), "pre");    // 6:00 AM (7:00 ET, Robinhood's pre-market opens)
  assertEquals(at("2026-11-30T14:29:00Z"), "pre");
  assertEquals(at("2026-11-30T14:30:00Z"), "open");   // 8:30 AM
  assertEquals(at("2026-11-30T20:59:00Z"), "open");
  assertEquals(at("2026-11-30T21:00:00Z"), "post");   // 3:00 PM
  assertEquals(at("2026-12-01T00:59:00Z"), "post");   // 6:59 PM
  assertEquals(at("2026-12-01T01:00:00Z"), "closed"); // 7:00 PM (8:00 ET): after-hours is over
  const s = session(new Date("2026-11-30T21:30:00Z"));
  assertEquals([s.open, s.pre, s.early, s.post, s.close, s.postEnd], [false, false, false, true, 900, 1140]);
  // early close (Dec 24 2026): regular session to 12:00, after-hours 12:00-4:00 PM
  assertEquals(at("2026-12-24T17:59:00Z"), "open");
  assertEquals(at("2026-12-24T18:00:00Z"), "post");
  assertEquals(at("2026-12-24T21:59:00Z"), "post");
  assertEquals(at("2026-12-24T22:00:00Z"), "closed");
  assertEquals(session(new Date("2026-12-24T20:00:00Z")).postEnd, 960);
  // weekends, the cron's Sunday-evening minutes and holidays stay closed
  assertEquals(at("2026-11-29T12:00:00Z"), "closed"); // Sunday 6 AM
  assertEquals(at("2026-11-30T01:00:00Z"), "closed"); // Sunday 7 PM
  assertEquals(at("2026-11-28T21:30:00Z"), "closed"); // Saturday 3:30 PM
  assertEquals(at("2026-12-25T12:30:00Z"), "closed"); // Christmas 6:30 AM
  assertEquals(at("2027-01-01T21:30:00Z"), "closed"); // New Year's Day after-hours
  // CDT (UTC-5): 3:00 AM CT is 08:00 UTC and 7:00 PM CT is 00:00 UTC
  assertEquals(at("2027-06-01T08:00:00Z"), "early");
  assertEquals(at("2027-06-02T00:00:00Z"), "closed");
  assertEquals([pmHours(180), pmHours(360), pmHours(365), pmHours(500)], [1, 4, 4, 6]); // v14.1: 6:00 sharp counts the 3:00 AM CT candle too (was 3)
});

Deno.test("scanDue v14: early every 5 minutes, pre/post every minute while holding, alerts on their cadence", () => {
  const o = { earlyWatch: true, pmAlerts: true, pmFrom: 360, ahAlerts: true };
  const due = (iso: string, holding = false, oo = o) => scanDue(session(new Date(iso)), oo, holding);
  assertEquals(due("2026-11-30T09:00:00Z"), true);   // 3:00 early watch
  assertEquals(due("2026-11-30T09:01:00Z"), false);
  assertEquals(due("2026-11-30T09:05:00Z", false, { ...o, earlyWatch: false }), false);
  assertEquals(due("2026-11-30T12:01:00Z"), true);   // 6:01: pre-market alerts every minute
  assertEquals(due("2026-11-30T14:16:00Z"), false);  // 8:16, nothing held: every 5 minutes
  assertEquals(due("2026-11-30T14:16:00Z", true), true); // holding: every minute
  assertEquals(due("2026-11-30T15:16:00Z"), true);   // regular session: every minute
  assertEquals(due("2026-11-30T21:02:00Z"), true);   // 3:02 PM: after-hours alerts every 2 minutes
  assertEquals(due("2026-11-30T21:03:00Z"), false);
  assertEquals(due("2026-11-30T21:03:00Z", true), true);
  assertEquals(due("2026-12-01T00:32:00Z"), false);  // 6:32 PM: no alerts in the last 30 minutes
  assertEquals(due("2026-12-01T00:35:00Z"), true);   // still looks for new positions every 5 minutes
  assertEquals(due("2026-11-29T21:00:00Z", true), false); // Sunday
});

Deno.test("xhPlan: limit at the tick above, stop at the 15-minute low clamped 5-15% under, half risk, caps", () => {
  assertEquals([tickUp(4.331), tickUp(4.33), tickUp(0.4561), tickUp(0.456), tickDown(0.4569), tickDown(7.389)], [4.34, 4.33, 0.457, 0.456, 0.456, 7.38]);
  const acct = { value: 316, bp: 300 };
  // POM at 6:09 AM Nov 27: $4.331 with a $4.10 15-minute low
  const a = xhPlan(row({ t: "POM", p: 4.331, low15: 4.10 }), "pre", acct, null, DEFAULT_RISK, 0.5)!;
  assertEquals([a.entry, a.stop, a.shares], [4.34, 4.1, 32]); // floor(316 x 5% x 0.5 / 0.24)
  assert(Math.abs(a.riskUsd - 32 * (4.34 - 4.1)) < 1e-9);
  assertEquals(xhPlan(row({ p: 10, low15: 7 }), "pre", acct, null, DEFAULT_RISK, 0.5)!.stop, 8.5, "30% under: clamped to 15%");
  assertEquals(xhPlan(row({ p: 10, low15: 9.9 }), "pre", acct, null, DEFAULT_RISK, 0.5)!.stop, 9.5, "1% under: widened to 5%");
  assertEquals(xhPlan(row({ p: 10, low15: null }), "post", acct, null, DEFAULT_RISK, 0.5)!.stop, 9.5, "no candle data: 5%");
  assertEquals(xhPlan(row({ p: 10, low15: 10.4 }), "post", acct, null, DEFAULT_RISK, 0.5)!.stop, 9.5, "a stale low above the price: 5%");
  const cheap = xhPlan(row({ p: 0.501, low15: 0.3 }), "pre", acct, null, DEFAULT_RISK, 0.5)!;
  assertEquals([cheap.entry, cheap.stop], [0.501, 0.426], "sub-$1 ticks, and the 15% clamp stays inside 15%");
  // xhRiskMult scales the risk
  const half = xhPlan(row({ p: 2, low15: 1.8 }), "pre", acct, null, DEFAULT_RISK, 0.5)!;
  const full = xhPlan(row({ p: 2, low15: 1.8 }), "pre", acct, null, DEFAULT_RISK, 1)!;
  assertEquals([half.shares, full.shares], [39, 79]);
  // capped at runnerMaxPosPct of the account: 158 shares of a $2 stock would be $316, the cap is $158
  assertEquals(xhPlan(row({ p: 2, low15: 1.9 }), "pre", { value: 316, bp: 316 }, null, DEFAULT_RISK, 1)!.shares, 79);
  // buying power can't cover it and nothing is held: capped by buying power
  const short = xhPlan(row({ p: 10, low15: 9.5 }), "pre", { value: 316, bp: 50 }, null, DEFAULT_RISK, 0.5)!;
  assertEquals([short.shares, short.tied], [5, null]);
  // the cash is tied up in a position: keep the normal size and say where the cash is
  const tied = xhPlan(row({ p: 10, low15: 9.5 }), "pre", { value: 316, bp: 16.45 }, { t: "PDC", p: 0.9, avg: 0.71 }, DEFAULT_RISK, 0.5)!;
  assertEquals([tied.shares, tied.tied?.t], [15, "PDC"]);
  assert(xhPlanText(tied, 900, 0.5).includes("Your cash is in PDC (now $0.900, +26.8% from your entry): sell PDC first if you'd rather have this one."), xhPlanText(tied, 900, 0.5));
  assertEquals(xhPlan(row({ p: null }), "pre", acct, null, DEFAULT_RISK, 0.5), null);
});

Deno.test("xhPlanText: limit-order wording for pre-market and after-hours", () => {
  const pl = xhPlan(row({ t: "AEHL", p: 9.995, low15: 9.2 }), "post", { value: 316, bp: 300 }, null, DEFAULT_RISK, 0.5)!;
  assertEquals(xhPlanText(pl, 900, 0.5), "Plan (limit orders only): buy with a limit at $10.00, no higher. Stop $9.20: Robinhood won't run a stop order after 3:00 PM, so my SELL ping is your stop. 9 shares ($90) at half your normal risk: you'd lose about $7.20 if the stop hits.");
  assert(xhPlanText({ ...pl, phase: "pre" }, 900, 0.5).includes("Robinhood won't run a stop order before 8:30 AM, so my SELL ping is your stop."));
  assert(xhPlanText(pl, 720, 0.5).includes("after 12:00 PM"), "early-close day");
  const arm = xhArmed(pl, 1000);
  assertEquals([arm.mode, arm.state, arm.entry, arm.stop, arm.shares], ["xh", "triggered", 10, 9.2, 9]);
  assertEquals(planFor([arm], "AEHL").plan, { stop: 9.2, target: arm.target, mode: "xh" }, "a fill picks up the plan's levels");
});

Deno.test("Paper fix: Paper only under $10 of total value; tied-up cash is sized on total value with a sell-first line", () => {
  assertEquals([isPaper({ value: 316, bp: 16.45 }), isPaper({ value: 9.5, bp: 9.5 }), isPaper({ value: 316, bp: 3 })], [false, true, false]);
  // AEHL 10:20 Nov 27: a $316 account with $16 of buying power three minutes after the PDC sale
  const s = setup(row({ t: "AEHL", p: 10.95, vwap: 10.4, hi: 11.0, lo: 9.8, atr: 0.15, rv: 3.2, chg: 0.12, spr: 0.01 }), 2, 16.45)!;
  const z = sizeFor(s, { value: 316, bp: 16.45 }, { t: "PDC", p: 0.9, avg: 0.71 });
  assertEquals(z.paper, false);
  assert(z.s.dollars > 16.45 && z.s.tied?.t === "PDC");
  const w = setupPing(z.s, z.paper, 16.45);
  assert(!w.title.startsWith("Paper"), w.title);
  assert(w.body.includes("Your cash is in PDC (now $0.900, +26.8% from your entry): sell PDC first if you'd rather have this one."), w.body);
  assert(!w.body.includes("all your cash"), w.body);
  const n = sizeFor(s, { value: 316, bp: 316 }, null);
  assertEquals(n.s.tied, null);
  assert(!setupPing(n.s, false, 316).body.includes("Your cash is in"));
  assertEquals(sizeFor(s, { value: 316, bp: 316 }, { t: "PDC", p: 0.9, avg: 0.71 }).s.tied, null, "buying power covers it: no line");
  const p = sizeFor(s, { value: 8, bp: 8 }, null);
  assertEquals(p.paper, true);
  assert(setupPing(p.s, p.paper, 8).title.startsWith("Paper "));
});

Deno.test("pmOpenPing: up to 5 movers with volume since 4 AM ET, float, news flags and the top one's plan", () => {
  const rows = [
    row({ t: "POM", p: 4.331, chg: 0.45, pmVol: 750000, float: 4e6, avgVol: 2e6, low15: 4.1 }),
    row({ t: "AAA", p: 2.5, chg: 0.3, pmVol: 900000, float: 15e6, avgVol: 1e6 }),
    row({ t: "BBB", p: 1.2, chg: 0.2, pmVol: 1e6, float: 8e6, avgVol: 2e6 }),
    row({ t: "CCC", p: 6, chg: 0.12, pmVol: 200000, float: 30e6, avgVol: 1e6 }),
    row({ t: "DDD", p: 3, chg: 0.1, pmVol: 300000, float: 10e6, avgVol: 1e6 }),
    row({ t: "EEE", p: 5, chg: 0.09, pmVol: 150000, float: 12e6, avgVol: 1e6 }),
    row({ t: "ANT", p: 5, chg: 0.5, pmVol: 5e6, float: 1e6, avgVol: 1e6 }),
  ];
  const list = premarketPick(rows, 8, 500000);
  assert(!list.some((x) => x.t === "ANT"), "no calls on ANT");
  assertEquals(list[0].t, "POM");
  const pl = xhPlan(list[0], "pre", { value: 316, bp: 300 }, null, DEFAULT_RISK, 0.5)!;
  const w = pmOpenPing(list, pl, xhPlanText(pl, 900, 0.5))!;
  assert(w.title.startsWith("PRE-MARKET OPEN: POM +45%"), w.title);
  assertEquals(w.body.split("\n").filter((l) => /^\d\) /.test(l)).length, 5);
  assert(w.body.includes("1) POM $4.33, up 45%, 750K shares ($3.2M) traded since 4 AM ET, 4M-share float."), w.body);
  assert(w.body.includes("Plan (limit orders only): buy with a limit at $4.34, no higher. Stop $4.10"), w.body);
  assertEquals([w.t, w.entry, w.stop], ["POM", 4.34, 4.1]);
  assertEquals(pmOpenPing([], null, null), null, "nothing qualifies: no ping");
  const flagged = pmOpenPing([{ ...list[0], catalyst: "FDA clearance", catalystSrc: "GlobeNewswire", catalystAge: 12 }, { ...list[1], dilution: "pricing of $5M offering" }], null, null)!;
  assert(flagged.body.includes("News: FDA clearance (GlobeNewswire, 12m ago)."), flagged.body);
  assert(flagged.body.includes("Share-offering news: pricing of $5M offering."), flagged.body);
  const pa = pmAlertPing(list[0], pl, xhPlanText(pl, 900, 0.5));
  assert(pa.body.includes("Plan (limit orders only)") && !pa.body.includes("keep it to half your cash"), pa.body);
  assertEquals(pa.stop, 4.1);
  assert(pmAlertPing(list[0]).body.includes("use a limit order"), "without a plan the old guidance stays");
});

Deno.test("ahAlertPick: runner universe up 20%+ since the close on $1M+ after-hours volume; no halts, wide spreads or no-calls", () => {
  const o = { minPrice: 0.5, maxPrice: 30, minChg: 0.2, minDollarVol: 1_000_000, maxSpread: 0.012, maxSpreadLow: 0.015 };
  const rows = [
    row({ t: "AEHL", p: 14.19, ahChg: 0.9, ahVol: 2.4e6, float: 5e6, spr: 0.1 }),
    row({ t: "LOWV", p: 3, ahChg: 0.5, ahVol: 200000, float: 5e6 }),
    row({ t: "SMALL", p: 3, ahChg: 0.15, ahVol: 2e6, float: 5e6 }),
    row({ t: "BIGF", p: 3, ahChg: 0.4, ahVol: 2e6, float: 50e6 }),
    row({ t: "HALT", p: 3, ahChg: 0.4, ahVol: 2e6, float: 5e6, status: "HALTED" }),
    row({ t: "WIDE", p: 1.5, ahChg: 0.4, ahVol: 2e6, float: 5e6, spr: 0.06 }),
    row({ t: "OKSP", p: 1.5, ahChg: 0.3, ahVol: 2e6, float: 5e6, spr: 0.04 }),
    row({ t: "PENNY", p: 0.3, ahChg: 0.8, ahVol: 2e7, float: 5e6 }),
    row({ t: "ANTU", p: 5, ahChg: 0.5, ahVol: 2e6, float: 5e6 }),
    row({ t: "NOFL", p: 5, ahChg: 0.5, ahVol: 2e6, float: null }),
  ];
  const picks = ahAlertPick(rows, o);
  assertEquals(picks.map((x) => x.t), ["AEHL", "OKSP"]);
  const pl = xhPlan(picks[0], "post", { value: 316, bp: 300 }, null, DEFAULT_RISK, 0.5)!;
  const w = ahAlertPing(picks[0], 900, pl, xhPlanText(pl, 900, 0.5));
  assert(w.title.startsWith("AFTER-HOURS RUNNER: AEHL +90% at $14.19"), w.title);
  assert(w.body.includes("2.4M shares ($34M) traded after hours") && w.body.includes("after 3:00 PM, so my SELL ping is your stop"), w.body);
  assertEquals([w.entry, w.stop], [pl.entry, pl.stop]);
  const sc = JSON.stringify(ahScan({ minPrice: 0.5, maxPrice: 30, minChg: 0.2 }));
  assert(sc.includes('tradeAllDay.price / price(session=\\"regular\\") - 1') && sc.includes("volumePostMarket") && sc.includes("Low 15m"), sc);
});

Deno.test("closeout wording v14: the regular close with the after-hours option, and the after-hours end", () => {
  const p: Pos = { t: "XYZ", qty: 100, today: 100, avg: 10 };
  const tr = newTrade(p, row({ atr: 0.05 }), { stop: 9.8, target: 10.4 })!;
  const reg = dayTradeSignals(tr, row({ p: 10.1 }), 885, 900, { phase: "open", postEnd: 1140 });
  assertEquals(reg.map((w) => w.kind), ["closeout"]);
  assert(reg[0].body.startsWith("Sell XYZ before 3:00 PM, or if you hold into after-hours, your stop order stops working at 3:00 and my SELL ping is your stop until 7:00 PM."), reg[0].body);
  const half = newTrade(p, row({ atr: 0.05 }), { stop: 9.8, target: 10.4 })!;
  const e = dayTradeSignals(half, row({ p: 10.1 }), 705, 720, { phase: "open", postEnd: 960 });
  assert(e[0].body.startsWith("Sell XYZ before 12:00 PM, or if you hold into after-hours, your stop order stops working at 12:00 and my SELL ping is your stop until 4:00 PM."), e[0].body);
  assertEquals(dayTradeSignals(tr, row({ p: 10.1, bid: 10.08 }), 1000, 900, { phase: "post", postEnd: 1140 }), []);
  const post = dayTradeSignals(tr, row({ p: 10.1, bid: 10.08 }), 1125, 900, { phase: "post", postEnd: 1140 });
  assertEquals(post.map((w) => w.kind), ["closeout"]);
  assert(post[0].body.startsWith("Sell XYZ now with a limit at $10.05. Day trades shouldn't ride overnight."), post[0].body);
  assertEquals(dayTradeSignals(tr, row({ p: 10.1, bid: 10.08 }), 1126, 900, { phase: "post", postEnd: 1140 }), [], "once");
  const late = newTrade(p, row({ atr: 0.05 }), { stop: 9.8, target: 10.4 })!;
  assertEquals(dayTradeSignals(late, row({ p: 10.1, bid: 10.08 }), 1000, 900, { phase: "post", postEnd: 1140 }), [], "bought after the close: no regular closeout");
});

Deno.test("extended-hours SELL ping: a limit a few ticks under the bid, since stop and market orders don't run", () => {
  const p: Pos = { t: "POM", qty: 32, today: 32, avg: 4.34 };
  const tr = newTrade(p, row({ atr: 0.1 }), { stop: 4.1, target: 5.06, mode: "xh" })!;
  assertEquals(tr.mode, "runner", "extended-hours plans are managed like runners");
  const w = dayTradeSignals(tr, row({ p: 4.05, bid: 4.04 }), 400, 900, { phase: "pre", postEnd: 1140 });
  assertEquals(w.map((z) => z.kind), ["stop"]);
  assertEquals(w[0].title, "SELL POM now: limit at $4.01");
  assert(w[0].body.includes("limit at $4.01"), w[0].body);
  const c = newTrade({ t: "PDC", qty: 300, today: 300, avg: 0.8 }, row({}), { stop: 0.72, target: 1.04, mode: "xh" })!;
  assertEquals(dayTradeSignals(c, row({ p: 0.7 }), 1000, 900, { phase: "post", postEnd: 1140 })[0].title, "SELL PDC now: limit at $0.697", "no bid: priced off the last trade, $0.001 ticks");
  const r = newTrade(p, row({ atr: 0.1 }), { stop: 4.1, target: 5.06, mode: "xh" })!;
  assertEquals(dayTradeSignals(r, row({ p: 4.05, bid: 4.04 }), 600, 900)[0].title, "SELL POM: stop hit", "regular hours keep the plain stop ping");
});

Deno.test("pre-market trade: the first regular-session run says to place a real stop", () => {
  const tr = newTrade({ t: "POM", qty: 32, today: 32, avg: 4.34 }, row({ atr: 0.1 }), { stop: 4.1, target: 5.06, mode: "xh" })!;
  tr.xh = "pre";
  assertEquals(dayTradeSignals(tr, row({ p: 4.3, bid: 4.29 }), 500, 900, { phase: "pre", postEnd: 1140 }), []);
  const w = dayTradeSignals(tr, row({ p: 4.3 }), 510, 900, { phase: "open", postEnd: 1140 });
  assertEquals(w.map((z) => z.kind), ["real_stop"]);
  assertEquals(w[0].body, "Regular hours started: you can now place a real stop order at $4.10.");
  assertEquals(dayTradeSignals(tr, row({ p: 4.3 }), 511, 900, { phase: "open", postEnd: 1140 }), [], "once");
  const reg = newTrade({ t: "POM", qty: 32, today: 32, avg: 4.34 }, row({ atr: 0.1 }), { stop: 4.1, target: 5.06, mode: "xh" })!;
  assertEquals(dayTradeSignals(reg, row({ p: 4.3 }), 600, 900, { phase: "open" }), [], "a regular-session trade never gets it");
});

// ---------- v14.1 hotfix (Nov 29 review): one-shot pings, stale plans, the 6:00 candle count, zero-share plans, swing holdings, tied cash ----------
import { acctFresh, armOf, dayTradeHeld, hasDayPlan, heldKey, pmKey, pmOpenMarks, redact, xhArmable, PLAN_MAX_GAP } from "../scanner/logic.ts";

Deno.test("v14.1 pmHours: 6:00 sharp counts the 3:00 AM CT (4 AM ET) candle like 6:01-6:59; 7:00 adds one", () => {
  assertEquals([pmHours(360), pmHours(361), pmHours(419), pmHours(420)], [4, 4, 4, 5]);
  assertEquals([pmHours(180), pmHours(239), pmHours(240), pmHours(355)], [1, 1, 2, 3], "early watch");
  assertEquals([pmHours(500), pmHours(509), pmHours(900)], [6, 6, 6], "8:20 keeps the six-candle list; capped at 6");
  assertEquals(pmHours(100), 1, "never under one candle");
});

Deno.test("v14.1 stale plans: in regular hours a pre-market plan is ignored, and a plan 20%+ from the fill gets fresh levels", () => {
  const t605 = Date.UTC(2026, 10, 30, 12, 5), t835 = Date.UTC(2026, 10, 30, 14, 35);
  const xh: Armed = { t: "POM", kind: "limit", entry: 4, stop: 3.6, target: 5.2, at: t605, state: "triggered", paper: false, mode: "xh", risk: 7.2, dollars: 72, shares: 18 };
  // 10:00 AM: a $9 buy must not inherit the 6:05 plan's $3.60 stop (a 60% risk)
  const late = planFor([xh], "POM", null, { open: true, fill: 9 });
  assertEquals([late.plan, late.re], [null, false]);
  const tr = newTrade({ t: "POM", qty: 5, today: 5, avg: 9 }, row({ atr: 0.1 }), late.plan, RUNNER_EXIT, { mode: late.mode, re: late.re })!;
  assertEquals([tr.src, tr.stop], ["auto", 8.8], "fresh levels: 2 ATR under the fill");
  assertEquals(planFor([xh], "POM", null, { open: true, fill: 4.02 }).plan, null, "regular hours drop the extended-hours plan even near its entry");
  // pre-market fills still use it, unless he chased 20%+ past the plan
  assertEquals(planFor([xh], "POM", null, { open: false, fill: 3.98 }).plan, { stop: 3.6, target: 5.2, mode: "xh" });
  const chased = planFor([xh], "POM", null, { open: false, fill: 5.1 });
  assertEquals([chased.plan, chased.mode], [null, "xh"], "27% past the plan: fresh levels, still managed as a runner");
  // the 8:35 morning plan arms despite the pre-market plan, and a regular-hours fill picks it up
  assert(!hasDayPlan([xh], "POM"), "a pre-market plan alone doesn't block the morning plan");
  const std: Armed = { t: "POM", kind: "breakout", entry: 4.6, stop: 4.3, target: 5.2, at: t835, state: "armed", paper: false, mode: "std" };
  assert(hasDayPlan([xh, std], "POM") && !hasDayPlan([std], "XYZ"));
  assertEquals(planFor([xh, std], "POM", null, { open: true, fill: 4.65 }).plan, { stop: 4.3, target: 5.2, mode: "std" });
  assertEquals(planFor([std, xh], "POM", null, { open: true, fill: 4.65 }).plan, { stop: 4.3, target: 5.2, mode: "std" }, "a later extended-hours plan is skipped too");
  // any plan 20%+ from the fill (a $5 runner pullback, a $6.50 buy): fresh levels; within 20% it holds
  const pb: Armed = { t: "RUN", kind: "pullback", entry: 5, stop: 4.6, target: 6.2, at: t835, state: "triggered", paper: false, mode: "runner" };
  assertEquals(planFor([pb], "RUN", null, { open: true, fill: 6.5 }), { plan: null, mode: "runner", re: false });
  assertEquals(planFor([pb], "RUN", null, { open: true, fill: 5.4 }).plan?.stop, 4.6);
  assertEquals(PLAN_MAX_GAP, 0.2);
  assertEquals(planFor([xh], "POM").plan, { stop: 3.6, target: 5.2, mode: "xh" }, "calls without a fill are unchanged");
});

Deno.test("v14.1 zero-share plans: never armed, and the ping says half-risk sizing allows less than one share", () => {
  // a $100 account risks $2.50 at half risk; a $20 stock with a 15% stop risks $3 a share
  const z = xhPlan(row({ t: "BIG", p: 20, low15: 17 }), "pre", { value: 100, bp: 100 }, null, DEFAULT_RISK, 0.5)!;
  assertEquals([z.shares, z.short, z.entry, z.stop], [0, false, 20, 17]);
  const txt = xhPlanText(z, 900, 0.5);
  assert(txt.includes("Sizing at half your normal risk allows less than one share here (the stop is $3.00 a share away), so there's no trade at your size."), txt);
  assert(!txt.includes("buying power"), txt);
  assertEquals(xhArmable(z), false, "a 0-share plan is not armed");
  // buying power really can't cover a share: that wording stays
  const b = xhPlan(row({ t: "TEN", p: 10, low15: 9.5 }), "pre", { value: 316, bp: 5 }, null, DEFAULT_RISK, 0.5)!;
  assertEquals([b.shares, b.short], [0, true]);
  assert(xhPlanText(b, 900, 0.5).includes("Your buying power can't cover a share right now."));
  assertEquals(xhArmable(b), false);
  const ok = xhPlan(row({ t: "POM", p: 4.331, low15: 4.10 }), "pre", { value: 316, bp: 300 }, null, DEFAULT_RISK, 0.5)!;
  assertEquals([xhArmable(ok), xhArmable(null)], [true, false]);
});

Deno.test("v14.1 TRIGGERED: a breakout sized with tied-up cash repeats the sell-first line", () => {
  const now = Date.UTC(2026, 10, 30, 16, 20);
  const s = setup(row({ t: "AEHL", p: 10.95, vwap: 10.4, hi: 11.0, lo: 9.8, atr: 0.15, rv: 3.2, chg: 0.12, spr: 0.01 }), 2, 16.45)!;
  const z = sizeFor(s, { value: 316, bp: 16.45 }, { t: "PDC", p: 0.9, avg: 0.71 });
  const a = armOf(z.s, z.paper, now);
  assertEquals([a.kind, a.state, a.tied?.t, a.shares], ["breakout", "armed", "PDC", z.s.shares]);
  const w = armedSignals({ ...a }, row({ t: "AEHL", p: a.entry + 0.05 }), now + 60000, 2, { held: new Set(["PDC"]), tiedP: 0.95 });
  assertEquals(w.map((x) => x.kind), ["triggered"]);
  assert(w[0].body.includes("Your cash is in PDC (now $0.950, +33.8% from your entry): sell PDC first if you'd rather have this one."), w[0].body);
  const noQuote = armedSignals({ ...a }, row({ t: "AEHL", p: a.entry + 0.05 }), now + 60000, 2, { held: new Set(["PDC"]) });
  assert(noQuote[0].body.endsWith("Your cash is in PDC: sell PDC first if you'd rather have this one."), "no stale price without a quote: " + noQuote[0].body);
  const sold = armedSignals({ ...a }, row({ t: "AEHL", p: a.entry + 0.05 }), now + 60000, 2, { held: new Set(["NVDA"]) });
  assert(!sold[0].body.includes("Your cash is in"), "PDC already sold: no line");
  // a setup buying power covers keeps the old record and the old ping
  const n = sizeFor(s, { value: 316, bp: 316 }, null);
  assertEquals(armOf(n.s, false, now), { t: "AEHL", kind: "breakout", entry: n.s.entry, stop: n.s.stop, target: n.s.target, at: now, state: "armed", paper: false, mode: "std", risk: n.s.riskUsd, dollars: n.s.dollars, shares: n.s.shares });
  assert(!armedSignals(armOf(n.s, false, now), row({ t: "AEHL", p: n.s.entry + 0.05 }), now + 60000, 2)[0].body.includes("Your cash is in"));
  assertEquals(armOf({ ...z.s }, true, now).tied, undefined, "paper pings never carry the line");
});

Deno.test("v14.1 pre-market and after-hours run every minute only for day trades; swing holdings (NVDA) every 5 minutes", () => {
  const nvda: Pos = { t: "NVDA", qty: 2, today: 0, avg: 180 }, pom: Pos = { t: "POM", qty: 32, today: 32, avg: 4.34 };
  assertEquals([dayTradeHeld([nvda]), dayTradeHeld([nvda, pom]), dayTradeHeld([{ ...pom, qty: 0, today: 0 }])], [false, true, false]);
  assertEquals(dayTradeHeld([{ t: "ANTU", qty: 5, today: 5, avg: 10 }]), false, "no calls on ANTU");
  assertEquals(dayTradeHeld([nvda], { NVDA: { xh: "post" } }), true, "a trade opened in extended hours still counts");
  assertEquals(dayTradeHeld([nvda], { NVDA: {} }), false);
  const o = { earlyWatch: true, pmAlerts: true, pmFrom: 360, ahAlerts: true };
  const at816 = session(new Date("2026-11-30T14:16:00Z")), at303 = session(new Date("2026-11-30T21:03:00Z"));
  assertEquals([scanDue(at816, o, dayTradeHeld([nvda])), scanDue(at816, o, dayTradeHeld([nvda, pom]))], [false, true]);
  assertEquals([scanDue(at303, o, dayTradeHeld([nvda])), scanDue(at303, o, dayTradeHeld([pom]))], [false, true]);
});

Deno.test("v14.1 the PRE-MARKET OPEN ping marks every listed ticker, so 6:01 doesn't alert them again", () => {
  const mk = (t: string, chg: number) => row({ t, p: 3, chg, pmVol: 1e6, float: 10e6, avgVol: 1e6 });
  const rows = [mk("AAA", 0.9), mk("BBB", 0.8), mk("CCC", 0.7), mk("DDD", 0.6), mk("EEE", 0.5), mk("FFF", 0.35)];
  const list = premarketPick(rows, 8, 500000).slice(0, 5);
  assertEquals(list.map((x) => x.t), ["AAA", "BBB", "CCC", "DDD", "EEE"]);
  const marks = pmOpenMarks("2026-11-30", list);
  assertEquals(marks[0], ["2026-11-30:pm:open", { n: 5, t: ["AAA", "BBB", "CCC", "DDD", "EEE"] }]);
  const keys = new Set(marks.map((m) => m[0]));
  for (const x of list) assert(keys.has(pmKey("2026-11-30", x.t)), "marked: " + x.t);
  // 6:01: the alert pick skips everything the open ping already listed (v14 only marked the top one, and only with a plan)
  assertEquals(pmAlertPick(rows, 0.3, 2_000_000).filter((x) => !keys.has(pmKey("2026-11-30", x.t))).map((x) => x.t), ["FFF"]);
  assertEquals(pmOpenMarks("2026-11-30", []), [["2026-11-30:pm:open", { n: 0, t: [] }]], "nothing listed: the open ping is still done for the day");
  assertEquals(pmKey("2026-11-30", "POM"), "2026-11-30:POM:pm_runner");
});

Deno.test("v14.1 the run's account read carries the held set, so the first fresh-account check reuses it", () => {
  const t0 = Date.UTC(2026, 10, 30, 15, 0), held = new Set(["PDC", "NVDA"]);
  assertEquals(heldKey(held), "NVDA,PDC");
  const rec = { at: t0, value: 316, bp: 16.45, held: heldKey(held) };
  assertEquals([acctFresh(rec, held, t0 + 30000), acctFresh(rec, held, t0 + 61000)], [true, false], "fresh for 60 seconds");
  assertEquals(acctFresh({ at: t0, value: 316, bp: 16.45 }, held, t0 + 1000), false, "v14's run read had no held field: never fresh");
  assertEquals(acctFresh(rec, new Set(["NVDA"]), t0 + 1000), false, "the held set changed (PDC sold): read again");
  assertEquals(acctFresh(null, held, t0), false);
});

Deno.test("v14.1 the account number is masked out of logs and responses", () => {
  assertEquals(redact("get_portfolio: account 123456789 not found", "123456789"), "get_portfolio: account [account] not found");
  assertEquals(redact("x 123456789 y 123456789", "123456789"), "x [account] y [account]");
  assertEquals(redact("nothing here", ""), "nothing here", "no number loaded: unchanged");
});

// ---------- v15 burst detector ----------
import { BURST_DEFAULTS, burstArmed, burstCfgOf, burstCheck, burstDedupe, burstDue, burstEvery, burstExit, burstGate, burstLogDue, burstNote, burstOn, burstPing, burstPlan, burstQuotes, burstScan, burstSession, burstSplit, freshPrice, gradeBurst, haltMs, rnd, scanTotal, toBurstRow, toBurstRows, uniqRows, type BurstRow } from "../scanner/logic.ts";

// Scanner-like rows built from the research's Robinhood 1-minute bars at each backtest signal minute (volumes x1.5: scanner volume
// runs 1.3-2.4x the minute bars; float assumed 5M): [ticker, day, CT minutes, c1, c6, hi6, lo6, v5, v35, $ traded 5m, day change].
const FX: [string, string, number, number, number, number, number, number, number, number, number | null][] = [["LVWR","2026-11-20",514,0.8301,0.62,0.8987,0.611,953724,1068000,766459,0.2714],["CUE","2026-11-23",601,6.57,5.466,6.67,5.41,434076,653796,2787585,0.5831],["AKAN","2026-11-24",513,3.97,3.3,4.0199,3.24,1789906,1875990,6830331,0.5388],["JAGX","2026-11-24",596,9.3,7.725,9.9281,7.7152,160676,218432,1493330,37.0057],["SVRE","2026-11-24",929,1.4995,1.22,1.5,1.22,526284,717165,767303,0.6297],["NXAT","2026-11-25",524,0.5897,0.4756,0.6178,0.4551,2431696,2651012,1357395,0.3908],["TOPP","2026-11-25",754,0.5303,0.4342,0.5431,0.4287,2511874,3880647,1267799,0.6835],["UFG","2026-11-27",413,2.61,2.15,2.9997,2.15,693208,865586,1693319,0.5174],["DCX","2026-11-27",520,0.7468,0.6399,0.764,0.5875,3492586,4071876,2380531,0.5471],["RETO","2026-11-27",620,5.89,4.99,5.89,4.96,412581,571473,2327236,0.5419],["POM","2026-11-27",362,13.0385,3.2211,37.19,3.09,363477,833084,3719468,7.0984],["POM","2026-11-27",363,4.5,3.2308,37.19,3.09,567681,1030766,4644994,1.795],["POM","2026-11-27",369,5.8,4.1925,5.8293,3.98,511068,1712394,2401544,2.6025]];
const brow = (o: Partial<BurstRow>): BurstRow => ({ t: "XYZ", name: "", p: null, chg: 0.5, rv: null, vwap: null, hi: null, lo: null, spr: 0.01, atr: 0.02, pl: null, float: 5e6, status: "Regular", haltEnd: 0, c1: null, c6: null, hi6: null, lo6: null, v5: null, v35: null, dollars5: null, ...o });
const fxRow = (f: typeof FX[number]) => brow({ t: f[0], p: f[3], chg: f[10], c1: f[3], c6: f[4], hi6: f[5], lo6: f[6], v5: f[7], v35: f[8], dollars5: f[9] });
const closeOf = (d: string) => d === "2026-11-27" ? 720 : 900;
const sessAt = (d: string, m: number) => m < 510 ? "pre" as const : m < closeOf(d) ? "reg" as const : "post" as const;
const dcxRow = () => fxRow(FX.find((f) => f[0] === "DCX")!);
// DCX on Nov 27 from 8:30 AM CT: [minute after 8:30, open, high, low, close, volume]; the gaps are halts.
const DCX: number[][] = [[0,0.5569,0.57,0.536,0.536,24953],[1,0.5661,0.5661,0.5411,0.5521,5450],[2,0.5591,0.58,0.552,0.58,27641],[3,0.5856,0.5933,0.5779,0.5858,25885],[4,0.5819,0.6189,0.5782,0.59,13288],[5,0.619,0.6399,0.59,0.6399,52975],[6,0.6383,0.72,0.6264,0.6759,586126],[7,0.6694,0.688,0.5875,0.65,570664],[8,0.6279,0.67,0.609,0.6648,350494],[9,0.637,0.6703,0.6,0.6379,241365],[10,0.6279,0.764,0.6258,0.7468,579742],[11,0.7469,0.81,0.7215,0.81,513876],[16,0.89,1.04,0.8803,1.04,205468],[21,1.17,1.17,1.11,1.15,828208],[22,1.15,1.37,1.14,1.37,1900512],[27,1.38,1.38,1.38,1.38,149741],[28,1.38,1.38,1.23,1.23,384790],[33,1.12,1.22,1.06,1.11,1523069],[34,1.11,1.29,1.11,1.235,1290087],[35,1.2301,1.33,1.2,1.33,585937],[40,1.29,1.44,1.19,1.44,1411658],[41,1.44,1.44,1.44,1.44,130690],[46,1.39,1.54,1.28,1.46,1961573],[47,1.46,1.58,1.31,1.365,1571730],[48,1.3688,1.47,1.36,1.385,755785],[49,1.3888,1.4303,1.29,1.3701,826697],[50,1.3899,1.5,1.29,1.335,994243],[51,1.3399,1.37,1.28,1.28,481914],[56,1.24,1.26,1.23,1.2398,117029],[57,1.2399,1.35,1.23,1.261,940739],[58,1.27,1.35,1.26,1.3099,620058],[59,1.29,1.34,1.27,1.2902,509131],[60,1.2913,1.31,1.22,1.2515,538177],[61,1.2599,1.29,1.2313,1.2587,316917],[62,1.2507,1.32,1.24,1.2901,394499],[63,1.295,1.4,1.27,1.3201,691890],[64,1.3101,1.43,1.31,1.3999,721825],[65,1.3912,1.4099,1.34,1.3788,524334],[66,1.38,1.45,1.3098,1.3213,629120],[67,1.32,1.4,1.32,1.345,368813],[68,1.34,1.3899,1.32,1.34,265410],[69,1.33,1.34,1.21,1.21,305112],[74,1.21,1.29,1.21,1.2449,327930],[75,1.23,1.35,1.21,1.3351,505207],[76,1.3311,1.3587,1.2803,1.335,393638],[77,1.3356,1.34,1.27,1.2897,359670],[78,1.2801,1.31,1.23,1.24,286573],[79,1.239,1.27,1.23,1.245,285898],[80,1.2411,1.27,1.23,1.2303,215258],[81,1.23,1.29,1.23,1.2699,245698],[82,1.265,1.2699,1.18,1.1885,276762],[83,1.1801,1.1899,1.1,1.1,326304]];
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

// ---------- v16 halal gate (Dec 1) ----------
import { parseHalalTerminal, halalVeto, halalRule, halalFresh, halalFromRow, halalBadge, halalBudget, HALAL_KINDS, type HalalRow } from "../scanner/logic.ts";

const GLAS_DESC = "Glass House Brands, Inc. operates as an integrated cannabis company in the United States with focus on the California market and building brands to serve consumers across various segments. The company offers its cannabis products through its portfolio of brands.";
const RETO_DESC = "ReTo Eco-Solutions, Inc. engages in the design, research and development, manufacturing, and sale of ecological and intelligent equipment. Its applications also extend to the research, development, and production of mining equipment and smart craft beer machines, ranging from solid waste treatment and mining equipment to smart craft beer sales systems.";

Deno.test("halal: Halal Terminal AAOIFI compliant -> halal, with the ratios as the reason", () => {
  const v = parseHalalTerminal({ symbol: "JEM", is_compliant: true, shariah_compliance_status: "compliant", aaoifi_compliant: true, business_screen_pass: true,
    by_methodology: { AAOIFI: { is_compliant: true, disposition: "compliant", basis: "market_cap", mc_trailing_disagrees: false } }, debt_to_market_cap_ratio: 0.031, cash_to_market_cap_ratio: 0.12 });
  assertEquals(v.status, "halal");
  assert(/debt 3%/.test(v.reason) && /cash 12%/.test(v.reason), v.reason);
});

Deno.test("halal: never trusts the top-level is_compliant (true when ANY of 5 methodologies passes)", () => {
  const v = parseHalalTerminal({ is_compliant: true, aaoifi_compliant: false,
    by_methodology: { AAOIFI: { is_compliant: false, disposition: "non_compliant", reason: "Interest-bearing debt 45% of market cap" }, DJIM: { is_compliant: true, disposition: "compliant" } } });
  assertEquals(v.status, "not_halal");
  assert(/45%/.test(v.reason), v.reason);
  assertEquals(parseHalalTerminal({ symbol: "X", is_compliant: true }).status, "unknown");
});

Deno.test("halal: questionable -> doubtful; insufficient data -> unknown; errors and empty -> unknown", () => {
  assertEquals(parseHalalTerminal({ by_methodology: { AAOIFI: { is_compliant: null, disposition: "questionable", reason: "revenue mix unclear" } } }).status, "doubtful");
  assertEquals(parseHalalTerminal({ shariah_compliance_status: "insufficient_data", by_methodology: { AAOIFI: { is_compliant: null, disposition: "insufficient_data" } } }).status, "unknown");
  assertEquals(parseHalalTerminal({ error: "fundamentals unavailable" }).status, "unknown");
  assertEquals(parseHalalTerminal(null).status, "unknown");
  assertEquals(parseHalalTerminal({ methodology_summary: { aaoifi: null }, shariah_compliance_status: "insufficient_data" }).status, "unknown");
});

Deno.test("halal: a failed business screen, or failing on the trailing 12-month market cap, means not halal", () => {
  assertEquals(parseHalalTerminal({ business_screen_pass: false, business_screen_reason: "cannabis", by_methodology: { AAOIFI: { is_compliant: true, disposition: "compliant" } } }).status, "not_halal");
  // v16.2: the trailing basis decides (Musaffa-aligned); when only the disagree flag is there, the trailing verdict is the opposite of today's
  const t = parseHalalTerminal({ by_methodology: { AAOIFI: { is_compliant: true, disposition: "compliant", mc_trailing_disagrees: true } } });
  assertEquals(t.status, "not_halal");
  assert(/trailing/.test(t.reason), t.reason);
});

// Real Halal Terminal responses from Dec 1 (trimmed), checked against his Musaffa screenshots: JEM halal, RETO halal, GLAS not halal.
Deno.test("halal: v16.2 follows the trailing 12-month market cap, which matches Musaffa on RETO (today's crashed market cap says no)", () => {
  const reto = parseHalalTerminal({ aaoifi_compliant: false, business_screen_pass: true, business_screen_reason: "Business activity is compliant.", debt_to_market_cap_ratio: 1.01, cash_to_market_cap_ratio: 0.0754,
    by_methodology: { AAOIFI: { basis: "market_cap", reason: "debt/MC 101.4% > 30%", disposition: "non_compliant", is_compliant: false, mc_trailing_disagrees: true,
      mc_trailing_basis: { basis: "MC12mo", reason: null, debt_ratio: 0.2312, is_compliant: true, window_months: 12 } } } });
  assertEquals(reto.status, "halal");
  assert(/debt 23%/.test(reto.reason) && /12-month/.test(reto.reason), reto.reason);
  const jem = parseHalalTerminal({ aaoifi_compliant: true, business_screen_pass: true, debt_to_market_cap_ratio: 0.007129, cash_to_market_cap_ratio: 0.004385,
    by_methodology: { AAOIFI: { basis: "market_cap", reason: null, disposition: "compliant", is_compliant: true, mc_trailing_disagrees: false,
      mc_trailing_basis: { basis: "MC12mo", reason: null, debt_ratio: 0.005316, is_compliant: true, window_months: 12 } } } });
  assertEquals(jem.status, "halal");
  const spiked = parseHalalTerminal({ by_methodology: { AAOIFI: { disposition: "compliant", is_compliant: true, mc_trailing_disagrees: true,
    mc_trailing_basis: { basis: "MC12mo", reason: "debt/MC 44% > 30%", debt_ratio: 0.44, is_compliant: false } } } });
  assertEquals(spiked.status, "not_halal");
  assert(/44%/.test(spiked.reason), spiked.reason);
  const glas = parseHalalTerminal({ aaoifi_compliant: null, business_screen_pass: false, business_screen_reason: "Non-compliant business: cannabis / intoxicants", by_methodology: null, methodology_summary: null });
  assertEquals([glas.status, glas.reason], ["not_halal", "Non-compliant business: cannabis / intoxicants"]);
  assertEquals(parseHalalTerminal({ business_screen_pass: false, business_screen_reason: "Non-compliant sector: Financial Services" }).status, "not_halal");
  assertEquals(parseHalalTerminal({ by_methodology: { AAOIFI: { disposition: "questionable", mc_trailing_basis: { is_compliant: true } } } }).status, "doubtful");
});

Deno.test("halal: legacy flat fields work when by_methodology is missing", () => {
  assertEquals(parseHalalTerminal({ aaoifi_compliant: true }).status, "halal");
  assertEquals(parseHalalTerminal({ methodology_summary: { aaoifi: false } }).status, "not_halal");
  assertEquals(parseHalalTerminal({ methodology_summary: { AAOIFI: true } }).status, "halal");
  assertEquals(parseHalalTerminal({ by_methodology: { aaoifi: { disposition: "COMPLIANT" } } }).status, "halal");
});

Deno.test("halal: core-business veto catches GLAS (cannabis), not RETO's craft-beer machines", () => {
  assertEquals(halalVeto({ description: GLAS_DESC, sector: "Process Industries", industry: "Agricultural Commodities/Milling" }), "cannabis");
  assertEquals(halalVeto({ description: RETO_DESC, sector: "Non-Energy Minerals", industry: "Other Metals/Minerals" }), null);
  assertEquals(halalVeto({ description: "Ohmyhome Ltd. engages in buying, selling, and renting real estate properties.", sector: "Finance", industry: "Real Estate Development" }), null);
  assertEquals(halalVeto({ description: "Lichen International Ltd. engages in providing financial and taxation solutions.", sector: "Commercial Services", industry: "Miscellaneous Commercial Services" }), null);
  assertEquals(halalVeto({ description: "707 Cayman Holdings sells apparel products and accessories for humans and pets.", sector: "Distribution Services", industry: "Wholesale Distributors" }), null);
  assertEquals(halalVeto({ description: "A community bank.", industry: "Regional Banks" }), "conventional bank");
  assertEquals(halalVeto({ description: "Makes bourbon.", industry: "Beverages: Alcoholic" }), "alcohol");
  assertEquals(halalVeto({ description: "Runs casinos.", industry: "Casinos/Gaming" }), "gambling");
  assertEquals(halalVeto({ description: "Operates an online sportsbook and iGaming platform.", industry: "Packaged Software" }), "gambling");
  assertEquals(halalVeto({ description: "A property and casualty insurance company.", industry: "Property/Casualty Insurance" }), "conventional insurance");
  assertEquals(halalVeto(null), null);
});

Deno.test("halal: leveraged and inverse ETFs are out by rule", () => {
  for (const t of ["TQQQ", "SQQQ", "SOXL", "SOXS"]) assert(/leveraged/.test(halalRule(t) || ""), t);
  assertEquals(halalRule("JEM"), null);
});

Deno.test("halal: cache freshness: overrides never expire; API verdicts 30 days; unknown 3 days; failed checks 10 minutes", () => {
  const now = Date.parse("2026-12-02T12:00:00Z"), ago = (h: number) => new Date(now - h * 3600000).toISOString();
  const r = (o: Partial<HalalRow>): HalalRow => ({ t: "X", status: "halal", source: "halal_terminal", reason: null, checked_at: ago(1), override: false, ...o });
  assert(halalFresh(r({ override: true, source: "aabid_musaffa", checked_at: ago(24 * 400) }), now));
  assert(halalFresh(r({ checked_at: ago(24 * 10) }), now));
  assert(!halalFresh(r({ checked_at: ago(24 * 31) }), now));
  assert(!halalFresh(r({ status: "unknown", checked_at: ago(24 * 4) }), now));
  assert(halalFresh(r({ status: "unknown", source: "none", checked_at: ago(0.05) }), now));
  assert(!halalFresh(r({ status: "unknown", source: "none", checked_at: ago(0.25) }), now));
  assert(!halalFresh(r({ checked_at: "garbage" }), now));
});

Deno.test("halal: only a halal verdict passes; the badge names the source", () => {
  const row = (o: Partial<HalalRow>): HalalRow => ({ t: "JEM", status: "halal", source: "aabid_musaffa", reason: "Musaffa HALAL (screenshot Dec 1)", checked_at: "2026-12-01T00:00:00Z", override: true, ...o });
  const mine = halalFromRow(row({}));
  assertEquals([mine.ok, mine.status, mine.source], [true, "halal", "aabid_musaffa"]);
  assert(/Musaffa/.test(halalBadge(mine)), halalBadge(mine));
  const ht = halalFromRow(row({ source: "halal_terminal", override: false, reason: "debt 3%, cash 12% of market cap" }));
  assert(/AAOIFI/.test(halalBadge(ht)) && /debt 3%/.test(halalBadge(ht)), halalBadge(ht));
  for (const s of ["not_halal", "doubtful", "unknown"] as const) { const v = halalFromRow(row({ status: s })); assert(!v.ok, s); assertEquals(halalBadge(v), ""); }
});

Deno.test("halal: API budget resets daily and monthly; caps and a same-day stop block calls", () => {
  const a = halalBudget(null, "2026-12-02", 30, 95);
  assertEquals([a.ok, a.u.n, a.u.dayN, a.u.month], [true, 0, 0, "2026-12"]);
  assertEquals(halalBudget({ month: "2026-12", n: 50, day: "2026-12-01", dayN: 30 }, "2026-12-02", 30, 95).ok, true);
  assertEquals(halalBudget({ month: "2026-12", n: 50, day: "2026-12-02", dayN: 30 }, "2026-12-02", 30, 95).why, "daily cap");
  assertEquals(halalBudget({ month: "2026-12", n: 95, day: "2026-12-02", dayN: 3 }, "2026-12-02", 30, 95).why, "monthly cap");
  assertEquals(halalBudget({ month: "2026-11", n: 95, day: "2026-11-30", dayN: 30 }, "2026-12-02", 30, 95).ok, true);
  assertEquals(halalBudget({ month: "2026-12", n: 5, day: "2026-12-02", dayN: 1, stop: "quota" }, "2026-12-02", 30, 95).why, "quota");
  assertEquals(halalBudget({ month: "2026-12", n: 5, day: "2026-12-01", dayN: 1, stop: "quota" }, "2026-12-02", 30, 95).ok, true);
});

Deno.test("halal: every buy-ping kind is gated; position-management pings are not", () => {
  for (const k of ["breakout", "pullback", "pm_open", "pm_runner", "ah_runner", "burst", "triggered"]) assert(HALAL_KINDS.has(k), k);
  for (const k of ["stop", "tracking", "closeout", "target", "be_exit", "breakeven", "loss_line", "drop4", "below_prev_low", "real_stop"]) assert(!HALAL_KINDS.has(k), k);
});

Deno.test("halal: a missing key or an empty budget is rechecked hourly; a failed screen after 10 minutes", () => {
  const now = Date.parse("2026-12-02T12:00:00Z"), ago = (h: number) => new Date(now - h * 3600000).toISOString();
  const r = (o: Partial<HalalRow>): HalalRow => ({ t: "X", status: "unknown", source: "none", reason: null, checked_at: ago(0.5), override: false, ...o });
  assert(halalFresh(r({ reason: "no screening key yet" }), now));
  assert(!halalFresh(r({ reason: "no screening key yet", checked_at: ago(1.2) }), now));
  assert(halalFresh(r({ reason: "out of checks (daily cap)" }), now));
  assert(!halalFresh(r({ reason: "screen failed: error 500", checked_at: ago(0.25) }), now));
});

import { STILL_IN_MAX } from "../scanner/logic.ts";
Deno.test("v16.3 still in after the SELL ping: one more SELL ping per further 1R drop, at most STILL_IN_MAX, never a new loss or a buy", () => {
  const p: Pos = { t: "XYZ", qty: 10, today: 10, avg: 10 };
  const tr = newTrade(p, row({ atr: 0.05 }), { stop: 9, target: 12 })!;
  const stop = dayTradeSignals(tr, row({ p: 8.9 }), 600, 900);
  assertEquals(stop.map((w) => w.kind), ["stop"]);
  assertEquals(dayTradeSignals(tr, row({ p: 8.5 }), 601, 900), [], "less than 1R below the SELL ping: quiet");
  const n1 = dayTradeSignals(tr, row({ p: 7.8 }), 602, 900);
  assertEquals(n1.map((w) => w.kind), ["still_in"]);
  assert(n1[0].title === "SELL XYZ: still falling after my SELL ping", n1[0].title);
  assert(n1[0].body.includes("$1.10 a share below my $8.90 SELL ping") && n1[0].body.includes("2.2R loss on a trade planned to risk 1R"), n1[0].body);
  assertEquals(n1[0].priority, 5);
  assertEquals(dayTradeSignals(tr, row({ p: 7.7 }), 603, 900), [], "same 1R band: no repeat");
  assertEquals(dayTradeSignals(tr, row({ p: 6.0 }), 604, 900).map((w) => w.kind), ["still_in"], "2R below");
  assertEquals(dayTradeSignals(tr, row({ p: 4.9 }), 605, 900).map((w) => w.kind), ["still_in"], "4R below: one ping, capped");
  assertEquals(tr.nag, STILL_IN_MAX);
  assertEquals(dayTradeSignals(tr, row({ p: 1 }), 606, 900), [], "at most STILL_IN_MAX");
  assert(!HALAL_KINDS.has("still_in"), "trade management is never halal-gated");
  // a winner that hit its trailing stop and then fell 1R below that ping
  const w = newTrade(p, row({ atr: 0.05 }), { stop: 9.8, target: 10.4 })!;
  dayTradeSignals(w, row({ p: 10.45 }), 600, 900);
  assertEquals(dayTradeSignals(w, row({ p: 10.3 }), 601, 900).map((z) => z.kind), ["be_exit"]);
  assertEquals(dayTradeSignals(w, row({ p: 10.15 }), 602, 900), []);
  assertEquals(dayTradeSignals(w, row({ p: 10.1 }), 603, 900).map((z) => z.kind), ["still_in"]);
  // extended hours: the still-in ping carries a limit price like the stop ping
  const x = newTrade(p, row({ atr: 0.05 }), { stop: 9, target: 12 })!;
  dayTradeSignals(x, row({ p: 8.9, bid: 8.88 }), 1000, 900, { phase: "post", postEnd: 1140 });
  const xs = dayTradeSignals(x, row({ p: 7.8, bid: 7.78 }), 1001, 900, { phase: "post", postEnd: 1140 });
  assertEquals(xs.map((z) => z.kind), ["still_in"]);
  assert(xs[0].title.startsWith("SELL XYZ now: limit at $") && xs[0].body.includes("Extended hours"), xs[0].title + " | " + xs[0].body);
  // a trade with no exit ping yet never gets one
  const fresh = newTrade(p, row({ atr: 0.05 }), { stop: 9, target: 12 })!;
  assertEquals(dayTradeSignals(fresh, row({ p: 9.5 }), 600, 900), []);
});
Deno.test("v16.3 closeout pings don't repeat their title in the body", () => {
  const p: Pos = { t: "XYZ", qty: 100, today: 100, avg: 10 };
  const tr = newTrade(p, row({ atr: 0.05 }), { stop: 9.8, target: 10.4 })!;
  const reg = dayTradeSignals(tr, row({ p: 10.1 }), 885, 900, { phase: "open", postEnd: 1140 })[0];
  assert(reg.title === "XYZ: regular hours end in 15 minutes" && !reg.body.toLowerCase().includes("hours end in 15 minutes"), reg.body);
  const post = dayTradeSignals(tr, row({ p: 10.1, bid: 10.08 }), 1125, 900, { phase: "post", postEnd: 1140 })[0];
  assert(post.title === "Sell XYZ: after-hours ends in 15 minutes" && !post.body.toLowerCase().includes("ends in 15 minutes"), post.body);
});

// ---------- v17 overnight: 24/5 coverage (Dec 8 2026) ----------
import { addDays, isTradingDay, nightOf, NIGHT_DEFAULTS, nightCfgOf, nightHours, nightScan, toNightRows, nightCheck, nightQuotes, nightLive, nightBurstCfg, nightBurstScan,
  toNightBurstRows, nightBurstCheck, parseTradability, eligible24, newNight, nightCarry, nightGate, nightDedupe, nightNote, wholeNote, nightHoldSignals, nightTail,
  nightMoverPing, nightBurstPing, nightStopPing, nightEndAt, HOLIDAYS, EARLY, ctNow, type Night, type Trade } from "../scanner/logic.ts";

Deno.test("v17 session: the day-session fields are exactly v16's for every minute of a week, a holiday week and an early close", () => {
  // the v16 formula, verbatim
  const v16 = (d: Date) => {
    const c = ctNow(d), close = EARLY.includes(c.date) ? 720 : 900, postEnd = close + 240, m = c.mins;
    if (c.wd === "Sat" || c.wd === "Sun" || HOLIDAYS.includes(c.date)) return { open: false, pre: false, early: false, post: false, close, postEnd };
    return { open: m >= 510 && m < close, pre: m >= 360 && m < 510, early: m >= 180 && m < 360, post: m >= close && m < postEnd, close, postEnd };
  };
  for (const start of ["2026-12-06T06:00:00Z", "2026-12-20T06:00:00Z", "2026-12-27T06:00:00Z", "2027-06-06T05:00:00Z"]) {
    for (let i = 0; i < 7 * 1440; i++) {
      const d = new Date(Date.parse(start) + i * 60000), s = session(d);
      assertEquals({ open: s.open, pre: s.pre, early: s.early, post: s.post, close: s.close, postEnd: s.postEnd }, v16(d), d.toISOString());
    }
  }
});

Deno.test("v17 session: overnight 7 PM-3 AM CT on Sunday-Thursday nights, never into a holiday; night = the trading date", () => {
  const at = (iso: string) => { const s = session(new Date(iso)); return [s.overnight, s.night]; };
  assertEquals(at("2026-12-07T00:59:00Z"), [false, null]);            // Sun 6:59 PM
  assertEquals(at("2026-12-07T01:00:00Z"), [true, "2026-12-07"]);     // Sun 7:00 PM: Monday's overnight session
  assertEquals(at("2026-12-07T08:59:00Z"), [true, "2026-12-07"]);     // Mon 2:59 AM
  assertEquals(at("2026-12-07T09:00:00Z"), [false, "2026-12-07"]);    // Mon 3:00 AM: 24 Hour Market pre-market (early)
  assertEquals(session(new Date("2026-12-07T09:00:00Z")).early, true);
  assertEquals(at("2026-12-07T11:59:00Z"), [false, "2026-12-07"]);    // 5:59 AM
  assertEquals(at("2026-12-07T12:00:00Z"), [false, null]);            // 6:00 AM: the day session
  assertEquals(at("2026-12-09T00:59:00Z"), [false, null]);            // Tue 6:59 PM (after-hours)
  assertEquals(session(new Date("2026-12-09T00:59:00Z")).post, true);
  assertEquals(at("2026-12-09T01:00:00Z"), [true, "2026-12-09"]);     // Tue 7:00 PM: Wednesday's session (tonight)
  assertEquals(at("2026-12-11T01:00:00Z"), [true, "2026-12-11"]);     // Thu 7:00 PM: Friday's session
  assertEquals(at("2026-12-11T08:30:00Z"), [true, "2026-12-11"]);     // Fri 2:30 AM
  assertEquals(at("2026-12-12T01:00:00Z"), [false, null]);            // Fri 7:00 PM: no Friday-night session
  assertEquals(at("2026-12-12T08:00:00Z"), [false, null]);            // Sat 2:00 AM
  assertEquals(at("2026-12-13T01:00:00Z"), [false, null]);            // Sat 7:00 PM
  assertEquals(at("2026-12-24T01:00:00Z"), [true, "2026-12-24"]);     // Wed Dec 23 7 PM into the Dec 24 early close: runs
  assertEquals(at("2026-12-25T01:00:00Z"), [false, null]);            // Thu Dec 24 7 PM: into Christmas, no session
  assertEquals(at("2026-12-25T09:30:00Z"), [false, null]);            // Christmas 3:30 AM: no pre-market
  assertEquals(at("2026-12-28T01:00:00Z"), [true, "2026-12-28"]);     // Sun Dec 27 7 PM
  assertEquals(at("2027-01-01T01:00:00Z"), [false, null]);            // Thu Dec 31 7 PM: into New Year's Day
  assertEquals(at("2027-01-18T01:00:00Z"), [false, null]);            // Sun Jan 17 7 PM: into MLK Day
  assertEquals(at("2027-01-19T01:00:00Z"), [true, "2027-01-19"]);     // the holiday evening into Tuesday: runs
  assertEquals(at("2027-06-01T00:00:00Z"), [true, "2027-06-01"]);     // CDT: Mon May 31 (Memorial Day) 7 PM = 00:00 UTC, into Tuesday
  assertEquals(at("2027-06-01T07:59:00Z"), [true, "2027-06-01"]);     // CDT 2:59 AM
  assertEquals(at("2027-06-01T08:00:00Z"), [false, "2027-06-01"]);    // CDT 3:00 AM: early
  // the v14 phases don't change: phaseOf never says "overnight"
  assertEquals(phaseOf(session(new Date("2026-12-07T01:00:00Z"))), "closed");
  assertEquals([addDays("2026-12-31", 1), addDays("2026-03-01", -1), isTradingDay("2026-12-25"), isTradingDay("2026-12-26"), isTradingDay("2026-12-28")], ["2027-01-01", "2026-02-28", false, false, true]);
  assertEquals(nightOf({ date: "2026-12-08", mins: 1139 }), null);
  assertEquals(nightOf({ date: "2026-12-08", mins: 1140 }), { date: "2026-12-09", phase: "overnight" });
  assertEquals(nightOf({ date: "2026-12-09", mins: 200 }), { date: "2026-12-09", phase: "early24" });
});

Deno.test("v17 night config: defaults, wrong types keep defaults, floors and ceilings", () => {
  assertEquals(nightCfgOf({}), NIGHT_DEFAULTS);
  const c = nightCfgOf({ overnightMax: 50, overnightEvery: 0, overnightCalls: 40, overnightMaxSpread: 0.5, overnightMinPrice: 0.1, overnightMinChg: 0.001, overnightMinDollarVol: 10,
    overnightPing: "yes", overnightBurstPct: 0.01, overnightFreshMin: 0, overnightGapMin: 1, overnight: false, overnightMinDollarVolX: 1 });
  assertEquals([c.overnightMax, c.overnightEvery, c.overnightCalls, c.overnightMaxSpread, c.overnightMinPrice, c.overnightMinChg, c.overnightMinDollarVol, c.overnightPing, c.overnightBurstPct, c.overnightFreshMin, c.overnightGapMin, c.overnight],
    [12, 1, 12, 0.05, 0.5, 0.03, 25000, true, 0.03, 1, 5, false]);
  assertEquals(nightCfgOf({ overnightMax: "4" }).overnightMax, 4, "numeric strings count");
  assertEquals([NIGHT_DEFAULTS.overnightMax, NIGHT_DEFAULTS.overnightBurstEarlyPing, NIGHT_DEFAULTS.overnightTestedN], [6, false, 10]);
  assertEquals([nightHours(1140), nightHours(1199), nightHours(1200), nightHours(0), nightHours(179), nightHours(180), nightHours(359)], [1, 1, 2, 6, 8, 9, 11]);
});

Deno.test("v17 overnight movers: one scan; fresh, real moves on real overnight volume only (live AVAV/MODD/SNPS shapes, Dec 8)", () => {
  const q = nightScan(NIGHT_DEFAULTS, 3);
  assertEquals(q.filters.map((f: any) => f.expression ?? f.filter_type), ["FILTER_TYPE_INSTRUMENT_TYPE", "FILTER_TYPE_LAST", 'tradeAllDay.price / price(session="regular") - 1', 'turnover(candleCount=3, candlePeriod="1h", session="all")']);
  assertEquals([q.filters[1].values, q.filters[2].values, q.filters[3].values], [["1", "500"], ["0.1"], ["100000"]]);
  assertEquals(q.columns.map((c) => c.display_name), ["Reg close", "ON vol", "Low 15m", "High 15m", "Last at", "Float", "Status", "Halt end"]);
  const now = Date.parse("2026-12-09T03:10:00Z");
  const res = { data: { result: { total_items: 4, results: [
    { ticker: "AVAV", columns: { Last: "115", "Reg close": "104.67", "ON chg": "0.0987", "ON $": "3.68e+05", "ON vol": "3200", "Low 15m": "112", "High 15m": "116", "Last at": String(now - 60000), Status: "Regular", "Halt end": "0", Name: "AeroVironment", Float: "4.9e7" } },
    { ticker: "MODD", columns: { Last: "2.0459", "Reg close": "1.54", "ON chg": "0.3285", "ON $": "7.5e+05", "Low 15m": "1.48", "High 15m": "1.54", "Last at": "1.796646908466e+12", Status: "Regular" } },
    { ticker: "NAVN", columns: { Last: "32.6", "Reg close": "28.74", "ON chg": "0.134", "ON $": "4.9e+06", "Low 15m": "32.1", "High 15m": "32.9", "Last at": String(now - 120000), Status: "Regular", Float: "1.2e8" } },
    { ticker: "ANT", columns: { Last: "80", "Reg close": "70", "ON chg": "0.14", "ON $": "9e+06", "Low 15m": "79", "High 15m": "81", "Last at": String(now), Status: "Regular" } },
  ] } } };
  const rows = toNightRows(res);
  assertEquals(rows.map((x) => [x.t, x.regClose, x.onDollars, x.lastAt]), [["AVAV", 104.67, 368000, now - 60000], ["MODD", 1.54, 750000, 1796646908466], ["NAVN", 28.74, 4900000, now - 120000], ["ANT", 70, 9000000, now]]);
  assertEquals(rows.map((x) => nightCheck(x, NIGHT_DEFAULTS, now)), ["chg", "stale", "", "nocall"], "AVAV +9.9% < 10%; MODD's print is a day old; ANT never");
  const n = rows[2];
  assertEquals(nightCheck({ ...n, p: 40 }, NIGHT_DEFAULTS, now), "bad_print", "a print 20% over the 15-minute high");
  assertEquals(nightCheck({ ...n, onDollars: 50000 }, NIGHT_DEFAULTS, now), "dollars");
  assertEquals(nightCheck({ ...n, status: "Halted" }, NIGHT_DEFAULTS, now), "halt");
  assertEquals(nightCheck({ ...n, p: 0.8, regClose: 0.6, low15: 0.79, high15: 0.81 }, NIGHT_DEFAULTS, now), "price");
  assertEquals(nightCheck({ ...n, regClose: null }, NIGHT_DEFAULTS, now), "no_data");
  assertEquals(nightCheck({ ...n, lastAt: now - 21 * 60000 }, NIGHT_DEFAULTS, now), "stale");
  assertEquals(nightCheck({ ...n, p: 130, regClose: 30, low15: 129, high15: 131 }, NIGHT_DEFAULTS, now), "bad_print", "+333%");
});

Deno.test("v17 live quotes: the newer trade, a two-sided spread, the regular close; nightLive's verdicts", () => {
  const now = Date.parse("2026-12-08T21:09:30Z");
  const res = { data: { results: [
    { quote: { symbol: "AVAV", last_trade_price: "104.67", venue_last_trade_time: "2026-12-08T20:59:59.807Z", last_non_reg_trade_price: "114.4382", venue_last_non_reg_trade_time: "2026-12-08T21:09:13.713Z", adjusted_previous_close: "99.59", bid_price: "114.75", ask_price: "115.79", state: "active" } },
    { quote: { symbol: "NAVN", last_trade_price: "28.77", venue_last_trade_time: "2026-12-08T20:59:59.931Z", last_non_reg_trade_price: "32.5868", venue_last_non_reg_trade_time: "2026-12-08T21:09:10.427Z", adjusted_previous_close: "29.21", bid_price: "32.50", ask_price: "32.86", state: "active" } },
    { quote: { symbol: "MODD", last_trade_price: "1.4901", venue_last_trade_time: "2026-12-08T20:59:53Z", last_non_reg_trade_price: "1.52", venue_last_non_reg_trade_time: "2026-12-08T21:00:00.575Z", adjusted_previous_close: "1.77", bid_price: "1.33", ask_price: "1.96", state: "active" } },
    { quote: { symbol: "HLT", last_trade_price: "5", venue_last_trade_time: "2026-12-08T20:59:53Z", bid_price: "4.9", ask_price: "5", state: "halted" } },
  ] } };
  const q = nightQuotes(res);
  assertEquals([q.AVAV.p, q.AVAV.rc, q.AVAV.at, Math.round(q.AVAV.spread! * 10000) / 10000], [114.4382, 104.67, Date.parse("2026-12-08T21:09:13.713Z"), 0.009]);
  assertEquals(nightLive(q.NAVN, NIGHT_DEFAULTS, now, 28.74, 0.10).why, "", "NAVN still +13% on a 1.1% spread");
  assertEquals(Math.round(nightLive(q.NAVN, NIGHT_DEFAULTS, now, 28.74, 0.10).chg! * 1000) / 1000, 0.134);
  assertEquals(nightLive(q.AVAV, NIGHT_DEFAULTS, now, 104.67, 0.10).why, "faded", "AVAV at the live $114.44 is +9.3% from $104.67: under 10%");
  assertEquals(nightLive(q.AVAV, NIGHT_DEFAULTS, now, 104.67, 0.09).why, "");
  assertEquals(nightLive(q.MODD, NIGHT_DEFAULTS, now, 1.54, 0.10).why, "spread", "38% wide");
  assertEquals(nightLive(q.HLT, NIGHT_DEFAULTS, now, null, null).why, "halt");
  assertEquals(nightLive(undefined, NIGHT_DEFAULTS, now, null, null).why, "no_quote");
  assertEquals(nightLive(q.NAVN, NIGHT_DEFAULTS, now + 25 * 60000, 28.74, 0.10).why, "stale");
  assertEquals(nightLive(q.NAVN, NIGHT_DEFAULTS, now, null, 0.10).why, "", "no scan close: the quote's regular last trade");
});

Deno.test("v17 overnight bursts: the v15 rule on overnight liquidity, fresh trades only, no float rule", () => {
  const nbc = nightBurstCfg(NIGHT_DEFAULTS, BURST_DEFAULTS);
  assertEquals([nbc.burstPct, nbc.burstVolX, nbc.burstMinDollarVol, nbc.burstScanPct, nbc.burstScanDollarVol, nbc.burstMinPrice, nbc.burstMaxPrice, nbc.burstMaxSpread, nbc.burstFillMins, nbc.burstWindow, nbc.burstPartR],
    [0.08, 5, 50000, 0.05, 20000, 1, 500, 0.02, 5, 5, 2]);
  const q = nightBurstScan(nbc);
  assertEquals(q.filters[2].expression, 'close(candleCount=1, candlePeriod="1m", session="all") >= 1.05 * close(candleCount=6, candlePeriod="1m", session="all")');
  assertEquals([q.filters[1].values, q.filters[3].values], [["1", "500"], ["20000"]]);
  assertEquals(q.columns[q.columns.length - 1], { display_name: "Last at", expression: "tradeAllDay.time" });
  const now = Date.parse("2026-12-09T04:00:00Z");
  const [x] = toNightBurstRows({ data: { result: { results: [{ ticker: "SOUN", columns: { Last: "3.24", c1: "3.24", c6: "2.95", hi6: "3.26", lo6: "2.94", v5: "60000", v35: "90000", "$ traded 5m": "190000", Float: "", Status: "Regular", "Halt end": "0", "Last at": String(now - 30000) } }] } } });
  assertEquals([x.t, x.lastAt, x.float], ["SOUN", now - 30000, null]);
  const ok = nightBurstCheck(x, nbc, now);
  assertEquals([ok.ok, ok.why, Math.round(ok.pct! * 1000) / 1000, Math.round(ok.volX! * 10) / 10], [true, "", 0.098, 12], "+9.8% on 12x: qualifies with no float (day bursts would say 'float')");
  assertEquals(nightBurstCheck({ ...x, lastAt: now - 4 * 60000 }, nbc, now).why, "stale");
  assertEquals(nightBurstCheck({ ...x, c1: 3.1, p: 3.1 }, nbc, now).why, "pct");
  assertEquals(nightBurstCheck({ ...x, v35: 300000 }, nbc, now).why, "volx");
  assertEquals(nightBurstCheck({ ...x, dollars5: 40000 }, nbc, now).why, "dollars");
  assertEquals(nightBurstCheck({ ...x, hi6: 5 }, nbc, now).why, "fading");
  assertEquals(nightBurstCheck({ ...x, p: 3.5 }, nbc, now).why, "last_mismatch");
  assertEquals(nightBurstCheck({ ...x, t: "ANT" }, nbc, now).why, "nocall");
  assertEquals(nightBurstCheck({ ...x, status: "Halted" }, nbc, now).why, "halt");
  assertEquals(burstCheck({ ...x, chg: 0.1 }, BURST_DEFAULTS, "reg", 600, 900, now).why, "pct", "the day rule is untouched");
});

Deno.test("v17 tradability: all_day_tradability is the 24 Hour Market list (live shapes, Dec 8)", () => {
  const res = { data: { results: [
    { symbol: "AAPL", state: "active", tradeable: true, fractional_tradability: "tradable", all_day_tradability: "tradable", twenty_four_seven_tradability: "untradable" },
    { symbol: "JEM", state: "active", tradeable: true, fractional_tradability: "position_closing_only", all_day_tradability: "untradable" },
    { symbol: "RETO", state: "active", tradeable: true, all_day_tradability: "untradable" },
    { symbol: "XYZ", state: "active", tradeable: true, all_day_tradability: "tradable", internal_halt_sessions: ["all_day_hours"] },
    { symbol: "OLD", state: "inactive", tradeable: false, all_day_tradability: "tradable" },
  ] } };
  const tr = parseTradability(res);
  assertEquals(tr.map((z) => [z.t, eligible24(z)]), [["AAPL", true], ["JEM", false], ["RETO", false], ["XYZ", false], ["OLD", false]]);
  assertEquals(parseTradability({}), []);
  assertEquals(eligible24(null), false);
});

Deno.test("v17 night state: a new night seeds the day's open trades on 24 Hour Market stocks; Sunday seeds nothing; 6 AM hands over", () => {
  const tr = (t: string, o: Partial<Trade> = {}): Trade => ({ t, avg: 10, stop: 9, target: 12, r1: 11, be: false, tgtHit: false, done: false, closeWarned: true, src: "setup", mode: "runner", hi: 10.5, trail: 9, atr: 0.1, postWarned: true, ...o });
  const held: Pos[] = [{ t: "AAPL", qty: 3, today: 3, avg: 10 }, { t: "JEM", qty: 71, today: 71, avg: 1.35 }, { t: "NVDA", qty: 1, today: 0, avg: 150 }];
  const day = { date: "2026-12-08", trades: { AAPL: tr("AAPL"), JEM: tr("JEM") } };
  const ok = (t: string) => t !== "JEM";
  const n = newNight("2026-12-09", held, day, ok, 1);
  assertEquals([Object.keys(n.trades), n.trades.AAPL.xh, n.trades.AAPL.stop, n.base, n.seeded, n.n, n.losses], [["AAPL"], "night", 9, { AAPL: 3, JEM: 71, NVDA: 1 }, ["AAPL"], 0, 0]);
  assertEquals(Object.keys(newNight("2026-12-07", held, { date: "2026-12-04", trades: day.trades }, ok, 1).trades), [], "Monday's night (Sunday 7 PM) after Friday's day");
  assertEquals(Object.keys(newNight("2026-12-09", held, null, ok, 1).trades), []);
  // 6:00 AM carry
  assertEquals(nightCarry(null, "2026-12-09", new Set(["AAPL"])), null);
  assertEquals(nightCarry({ ...n, trades: {} }, "2026-12-09", new Set(["AAPL"])), null, "nothing happened overnight: the day starts exactly as before");
  assertEquals(nightCarry(n, "2026-12-10", new Set(["AAPL"])), null, "another day's night");
  const c = nightCarry({ ...n, losses: 1, entries: 2, armed: [{ t: "SOUN", kind: "limit", entry: 3, stop: 2.8, target: 3.6, at: 1, state: "triggered", paper: false, mode: "xh" }, { t: "BB", kind: "burst", entry: 3, stop: 2.8, target: 3.6, at: 1, state: "triggered", paper: false, mode: "burst" }] }, "2026-12-09", new Set(["AAPL"]))!;
  assertEquals([Object.keys(c.trades), c.trades.AAPL.xh, c.trades.AAPL.closeWarned, c.trades.AAPL.postWarned, c.trades.AAPL.stopTold, c.armed.map((a) => a.t), c.losses, c.entries, c.stopped], [["AAPL"], "night", false, false, false, ["SOUN"], 1, 2, false]);
  assertEquals(Object.keys(nightCarry(n, "2026-12-09", new Set())?.trades ?? {}), [], "sold overnight: not carried");
  assertEquals(nightCarry({ ...n, trades: {}, losses: 2, stopped: true }, "2026-12-09", new Set())!.stopped, true);
});

Deno.test("v17 night gates and dedupe: log-only switches, limits, the per-night cap, one ping per move", () => {
  const nt = { stopped: false, entries: 0, n: 0 };
  assertEquals(nightGate("overnight", "mover", nt, NIGHT_DEFAULTS, 8), null);
  assertEquals(nightGate("overnight", "burst", nt, NIGHT_DEFAULTS, 8), null, "overnight bursts ping");
  assertEquals(nightGate("early24", "burst", nt, NIGHT_DEFAULTS, 8), "log_only", "3-6 AM bursts are pre-market bursts: log-only");
  assertEquals(nightGate("early24", "mover", nt, NIGHT_DEFAULTS, 8), null, "3-6 AM movers ping (24 Hour Market stocks)");
  assertEquals(nightGate("overnight", "mover", nt, { ...NIGHT_DEFAULTS, overnightPing: false }, 8), "log_only");
  assertEquals(nightGate("early24", "mover", nt, { ...NIGHT_DEFAULTS, overnightEarlyPing: false }, 8), "log_only");
  assertEquals(nightGate("overnight", "burst", nt, { ...NIGHT_DEFAULTS, overnightBurstPing: false }, 8), "log_only");
  assertEquals(nightGate("overnight", "mover", { ...nt, stopped: true }, NIGHT_DEFAULTS, 8), "daily_stop");
  assertEquals(nightGate("overnight", "mover", { ...nt, entries: 8 }, NIGHT_DEFAULTS, 8), "max_buys");
  assertEquals(nightGate("overnight", "mover", { ...nt, n: 6 }, NIGHT_DEFAULTS, 8), "cap", "overnightMax 6 a night");
  const night = { trades: { AAPL: {} }, pinged: {} as Record<string, { at: number; p: number }>, n: 0 };
  const t0 = 1_000_000_000;
  assertEquals(nightDedupe(night, "AAPL", t0, 10, NIGHT_DEFAULTS, new Set()), "open_trade");
  assertEquals(nightDedupe(night, "NVDA", t0, 10, NIGHT_DEFAULTS, new Set(["NVDA"])), "held");
  assertEquals(nightDedupe(night, "SOUN", t0, 3, NIGHT_DEFAULTS, new Set()), null);
  nightNote(night, "SOUN", t0, 3);
  assertEquals([night.n, night.pinged.SOUN], [1, { at: t0, p: 3 }]);
  assertEquals(nightDedupe(night, "SOUN", t0 + 59 * 60000, 4, NIGHT_DEFAULTS, new Set()), "gap");
  assertEquals(nightDedupe(night, "SOUN", t0 + 61 * 60000, 3.2, NIGHT_DEFAULTS, new Set()), "not_higher");
  assertEquals(nightDedupe(night, "SOUN", t0 + 61 * 60000, 3.31, NIGHT_DEFAULTS, new Set()), null);
  assertEquals([wholeNote(3), wholeNote(14.744717), wholeNote(0.5)], ["", " Overnight orders are whole shares: sell 14 now; the last 0.7447 of a share can only be sold in regular hours.", ""]);
});

Deno.test("v17 overnight trade management: after-hours rules with limit-order wording, no closeouts; carried trades get the 8:30 stop ping", () => {
  const p: Pos = { t: "XYZ", qty: 10, today: 10, avg: 10 };
  const tr = newTrade(p, row({ atr: 0.05 }), { stop: 9, target: 12 })!;
  tr.xh = "night";
  assertEquals(dayTradeSignals(tr, row({ p: 9.8, bid: 9.79 }), 1300, 900, { phase: "night" }), [], "no closeout overnight");
  const s = dayTradeSignals(tr, row({ p: 8.9, bid: 8.88 }), 1301, 900, { phase: "night" });
  assertEquals(s.map((w) => w.kind), ["stop"]);
  assertEquals(s[0].title, "SELL XYZ now: limit at $8.85");
  assert(s[0].body.includes("Overnight (24 Hour Market): only limit orders for whole shares run now, so sell with a limit at $8.85, just under the $8.88 bid.") && !s[0].body.includes("Extended hours"), s[0].body);
  const still = dayTradeSignals(tr, row({ p: 7.8, bid: 7.78 }), 1302, 900, { phase: "night" });
  assertEquals([still[0].kind, still[0].title], ["still_in", "SELL XYZ now: limit at $7.75"]);
  const w = newTrade(p, row({ atr: 0.05 }), { stop: 9.8, target: 10.4 })!;
  const tg = dayTradeSignals(w, row({ p: 10.45, bid: 10.44 }), 1300, 900, { phase: "night" });
  assertEquals(tg.map((z) => z.kind), ["target"]);
  assert(tg[0].body.endsWith("Overnight: sell with a limit at $10.41 (whole shares), not a market order."), tg[0].body);
  // pre/post wording is untouched
  const pre = newTrade(p, row({ atr: 0.05 }), { stop: 9, target: 12 })!;
  assert(dayTradeSignals(pre, row({ p: 8.9, bid: 8.88 }), 400, 900, { phase: "pre" })[0].body.includes("Extended hours: market and stop orders don't run now"));
  // a trade carried from the night into the day session: the 8:30 "place your stop order now" ping, once
  const c = newTrade(p, row({ atr: 0.05 }), { stop: 9, target: 12 })!;
  c.xh = "night";
  const o = dayTradeSignals(c, row({ p: 10.1 }), 511, 900, { phase: "open", postEnd: 1140 });
  assertEquals(o.map((z) => z.kind), ["real_stop"]);
  assertEquals(dayTradeSignals(c, row({ p: 10.1 }), 512, 900, { phase: "open", postEnd: 1140 }), []);
});

Deno.test("v17 swing holdings overnight: only news since the close (the loss line crossed tonight, a drop under the regular close)", () => {
  const p: Pos = { t: "SOUN", qty: 5, today: 0, avg: 3.2 };
  assertEquals(nightHoldSignals(p, row({ t: "SOUN", p: 2.96, bid: 2.95 }), 3.0, 8), [], "1.3% under the close, above the $2.94 loss line");
  const x = nightHoldSignals(p, row({ t: "SOUN", p: 2.8, bid: 2.79 }), 2.95, 8);
  assertEquals(x.map((w) => w.kind), ["loss_line", "night_drop"]);
  assert(x[0].title.startsWith("Loss line hit overnight: SOUN down 12.5%") && x[0].body.includes("use a limit at $2.76, just under the $2.79 bid"), x[0].title + " | " + x[0].body);
  assert(x[1].title === "SOUN down 5.1% overnight", x[1].title);
  assertEquals(nightHoldSignals(p, row({ t: "SOUN", p: 2.94, bid: 2.93 }), 3.0, 8).map((w) => w.kind), ["loss_line"], "the line crossed on a 2% drop: no drop ping");
  assertEquals(nightHoldSignals(p, row({ t: "SOUN", p: 2.8 }), 2.85, 8, 0.04).map((w) => w.kind), [], "already under the line at the close: not news");
  assertEquals(nightHoldSignals({ t: "ANT", qty: 1, today: 0, avg: 80 }, row({ t: "ANT", p: 50 }), 80, 8), []);
});

Deno.test("v17 overnight pings: labelled Overnight, a whole-share half-risk plan, 'untested so far' until 10 are graded", () => {
  const acct = { value: 316, bp: 300 };
  const x = { ...row({ t: "NAVN", p: 32.6, low15: 31.0, high15: 32.9, float: 1.2e8 }), onChg: 0.134, onDollars: 4.9e6, regClose: 28.74, onVol: 150000, newsChecked: true, catalyst: null } as any;
  const pl = xhPlan({ ...x, p: 32.59 }, "night", acct, null, DEFAULT_RISK, 0.5)!;
  assertEquals([pl.phase, pl.entry, pl.stop, pl.shares], ["night", 32.59, 30.96, 4]); // floor(316 x 5% x 0.5 / 1.63) = 4
  const txt = xhPlanText(pl, 900, 0.5);
  assert(txt.startsWith("Plan (limit orders only, whole shares): buy with a limit at $32.59, no higher. Stop $30.96: Robinhood won't run a stop order overnight or before 8:30 AM, so my SELL ping is your stop. 4 shares ($130) at half your normal risk"), txt);
  assert(xhPlanText({ ...pl, phase: "pre" }, 900, 0.5).startsWith("Plan (limit orders only): buy with a limit at $32.59, no higher. Stop $30.96: Robinhood won't run a stop order before 8:30 AM"), "pre-market text unchanged");
  const w = nightMoverPing(x, 32.59, 0.134, pl, txt, { graded: 3, need: 10, phase: "overnight" });
  assertEquals([w.kind, w.priority, w.entry, w.stop, w.t], ["night_mover", 4, 32.59, 30.96, "NAVN"]);
  assertEquals(w.title, "Overnight mover: NAVN +13% at $32.59");
  assert(w.body.startsWith("NAVN $32.59, up 13% from its $28.74 regular close, $4.9M traded since 7:00 PM, 120M-share float, in the 24 Hour Market overnight session. No fresh news found"), w.body);
  assert(w.body.includes("Untested so far: the Lab has graded 3 of the 10 overnight pings") && w.body.endsWith("Overnight trading is thin: spreads run wide and moves fade fast."), w.body);
  assert(!nightMoverPing(x, 32.59, 0.134, pl, txt, { graded: 10, need: 10, phase: "early24" }).body.includes("Untested"), "graded 10: no longer untested");
  assert(nightMoverPing(x, 32.59, 0.134, pl, txt, { graded: 10, need: 10, phase: "early24" }).body.includes("24 Hour Market pre-market (only 24 Hour Market stocks trade until 6:00 AM)"));
  // burst
  const nbc = nightBurstCfg(NIGHT_DEFAULTS, BURST_DEFAULTS), now = Date.parse("2026-12-09T04:00:00Z");
  const b = brow({ t: "SOUN", p: 3.24, c1: 3.24, c6: 2.95, hi6: 3.26, lo6: 2.94, v5: 60000, v35: 90000, dollars5: 190000, float: null, lastAt: now - 30000 });
  const chk = nightBurstCheck(b, nbc, now), bp = burstPlan(b, "night", acct, null, DEFAULT_RISK, nbc, 0.5)!;
  assertEquals([bp.ext, bp.limit, bp.stop, bp.sess], [true, 3.3, 2.94, "night"], "limit +2% over the signal candle (extended-hours rule)");
  const bw = nightBurstPing(b, chk, bp, nbc, 0.5, { graded: 0, need: 10, phase: "overnight" });
  assertEquals([bw.kind, bw.priority, bw.title], ["night_burst", 4, "Overnight burst: SOUN +10% in 5 min at $3.24"]);
  assert(bw.body.startsWith("Buy limit $3.30, no higher (limit orders for whole shares only): don't chase above it, cancel if not filled in 5 minutes. Stop $2.94 (-11%): Robinhood won't run a stop order overnight, so my SELL ping is your stop"), bw.body);
  assert(bw.body.includes("Untested so far") && bw.body.includes("12x its normal volume: $190K traded in the last 5 minutes in the 24 Hour Market overnight session."), bw.body);
  assert(nightTail({ graded: 9, need: 10, phase: "overnight" }).includes("Untested so far"));
  const st = nightStopPing(2, 2);
  assertEquals([st.kind, st.title], ["daily_stop", "Overnight limit hit: no more overnight buys"]);
});

Deno.test("v17 grading overnight plans: an explicit end time across midnight; the horizon is the next 8:15 AM CT", () => {
  const t0 = Date.parse("2026-12-09T05:50:00Z"); // 11:50 PM CT
  const bars: Bar[] = [];
  for (let i = 0; i < 40; i++) { const c = 10 + 0.02 * i; bars.push({ at: t0 + i * 60000, o: Math.max(10, c - 0.02), h: c + 0.03, l: c - 0.03, c, v: 1000, s: "all" }); }
  const endAt = t0 + 30 * 60000; // 12:20 AM
  const g = gradeBurst(bars, { entry: 10.0, stop: 9.5, at: t0, sess: "night", endAt }, 900, nightBurstCfg(NIGHT_DEFAULTS, BURST_DEFAULTS));
  assertEquals([g.outcome, g.why, g.exitAt], ["win", "close", "12:20 AM"]);
  assertEquals(nightEndAt(Date.parse("2026-12-09T03:00:00Z")), Date.parse("2026-12-09T14:15:00Z"), "9:00 PM -> 8:15 AM");
  assertEquals(nightEndAt(Date.parse("2026-12-09T10:00:00Z")), Date.parse("2026-12-09T14:15:00Z"), "4:00 AM -> 8:15 AM");
});
