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
  assertEquals(dayTradeSignals(tr, row({ p: 9.5 }), 605, 900), [], "no repeats after the exit ping");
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
  assert(reg[0].body.startsWith("Regular hours end in 15 minutes. Sell XYZ before 3:00 PM, or if you hold into after-hours, your stop order stops working at 3:00 and my SELL ping is your stop until 7:00 PM."), reg[0].body);
  const half = newTrade(p, row({ atr: 0.05 }), { stop: 9.8, target: 10.4 })!;
  const e = dayTradeSignals(half, row({ p: 10.1 }), 705, 720, { phase: "open", postEnd: 960 });
  assert(e[0].body.startsWith("Regular hours end in 15 minutes. Sell XYZ before 12:00 PM, or if you hold into after-hours, your stop order stops working at 12:00 and my SELL ping is your stop until 4:00 PM."), e[0].body);
  assertEquals(dayTradeSignals(tr, row({ p: 10.1, bid: 10.08 }), 1000, 900, { phase: "post", postEnd: 1140 }), []);
  const post = dayTradeSignals(tr, row({ p: 10.1, bid: 10.08 }), 1125, 900, { phase: "post", postEnd: 1140 });
  assertEquals(post.map((w) => w.kind), ["closeout"]);
  assert(post[0].body.startsWith("After-hours ends in 15 minutes: sell XYZ now with a limit at $10.05. Day trades shouldn't ride overnight."), post[0].body);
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
