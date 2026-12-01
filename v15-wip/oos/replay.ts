import { BURST_DEFAULTS, burstCheck, burstDedupe, burstGate, burstNote, burstPlan, burstSessOf, gradeBurst, session, ctNow, type Bar, type BurstRow, type BurstCfg } from "../../v15/scanner/logic.ts";
const D = JSON.parse(Deno.readTextFileSync("nov30.json")), FL = JSON.parse(Deno.readTextFileSync("floats.json"));
const noFloat = Deno.args.includes("--anyfloat"), noStop = Deno.args.includes("--nostop");
const o: BurstCfg = { ...BURST_DEFAULTS, ...(noFloat ? { burstMaxFloat: 60e6 } : {}) };
const close = 900;
type Ev = { t: string; at: number; mins: number; sess: "pre" | "reg" | "post"; row: BurstRow; volX: number };
const evs: Ev[] = [], barsOf: Record<string, Bar[]> = {}, moves: Record<string, { prev: number; hi: number; hiAt: string }> = {};
for (const [t, raw] of Object.entries(D.bars) as [string, any[]][]) {
  const prev = D.prev[t]?.[1] ?? null;
  const b: Bar[] = raw.map((x) => ({ at: Date.parse(x[0]), o: x[1], h: x[2], l: x[3], c: x[4], v: x[5], s: x[6] })).sort((a, z) => a.at - z.at);
  barsOf[t] = b;
  let hi = 0, hiAt = "";
  for (const x of b) if (x.h > hi) { hi = x.h; hiAt = ctNow(new Date(x.at)).hm; }
  moves[t] = { prev, hi, hiAt };
  let fl = FL[t];
  if (noFloat && (fl === null || fl === undefined)) fl = 1e6; // the backtest universe let unknown floats in
  for (let i = 5; i < b.length; i++) {
    const at = b[i].at + 60000, s = session(new Date(at)), sess = burstSessOf(s);
    if (!sess) continue;
    let v5 = 0, d5 = 0;
    for (let k = i - 4; k <= i; k++) { v5 += b[k].v; d5 += b[k].v * b[k].c; }
    const j0 = Math.max(0, i - 34), base = b.slice(j0, i - 4);
    const baseV = base.length >= 5 ? base.reduce((a, x) => a + x.v, 0) * (30 / base.length) : 0;
    const w = b.slice(i - 5, i + 1);
    const row: BurstRow = { t, name: "", p: b[i].c, chg: prev ? b[i].c / prev - 1 : null, rv: null, vwap: null, hi: null, lo: null, spr: null, atr: null, pl: null, float: fl ?? null, status: "Regular", haltEnd: 0,
      c1: b[i].c, c6: b[i - 5].c, hi6: Math.max(...w.map((x) => x.h)), lo6: Math.min(...w.map((x) => x.l)), v5: v5 * 1.5, v35: (v5 + baseV) * 1.5, dollars5: d5 * 1.5 };
    const k = burstCheck(row, o, sess, s.c.mins, close, at);
    if (k.ok) evs.push({ t, at, mins: s.c.mins, sess, row, volX: k.volX ?? 0 });
  }
}
evs.sort((a, z) => a.at - z.at || z.volX - a.volX);
const day: any = { trades: {}, armed: [], bursts: {}, burstN: 0, stopped: false, entries: 0 };
const open: { t: string; until: number; r: number }[] = [];
let losses = 0;
const out: any[] = [];
const perMin: Record<number, number> = {};
const exitMs = (g: any, at: number) => { if (!g.exitAt) return at; const [hm, ap] = g.exitAt.split(" "); let [h, m] = hm.split(":").map(Number); if (ap === "PM" && h < 12) h += 12; if (ap === "AM" && h === 12) h = 0; return Date.parse("2026-11-30T00:00:00Z") + ((h * 60 + m) + 360) * 60000; };
for (const e of evs) {
  for (const z of open.filter((z) => z.until <= e.at)) { if (z.r < -0.05) losses++; delete day.trades[z.t]; open.splice(open.indexOf(z), 1); }
  if (!noStop && losses >= 2) day.stopped = true;
  const g = burstGate(e.sess, e.mins, day, 8), d = burstDedupe(day, e.t, e.at, e.row.c1 as number, o);
  const key = Math.floor(e.at / 60000);
  if (g || !d.ok) { if (g !== "before_835" && d.why !== "gap" && d.why !== "not_higher" && d.why !== "open_trade") out.push({ t: e.t, ct: ctNow(new Date(e.at)).hm, skip: g || d.why }); continue; }
  if ((perMin[key] ?? 0) >= 3) { out.push({ t: e.t, ct: ctNow(new Date(e.at)).hm, skip: "per_tick" }); continue; }
  perMin[key] = (perMin[key] ?? 0) + 1;
  const pl = burstPlan(e.row, e.sess, { value: 1000, bp: 1000 }, null, undefined, o)!;
  const gr = gradeBurst(barsOf[e.t], { entry: pl.limit, stop: pl.stop, at: e.at, sess: e.sess }, close, o);
  burstNote(day, e.t, e.at, e.row.c1 as number);
  if (gr.outcome !== "no_fill" && gr.outcome !== "no_data") { day.entries++; day.trades[e.t] = {}; open.push({ t: e.t, until: exitMs(gr, e.at), r: gr.r ?? 0 }); }
  const m = moves[e.t];
  out.push({ t: e.t, ct: ctNow(new Date(e.at)).hm, sess: e.sess, p: e.row.c1, pct5: Math.round((e.row.c1! / e.row.c6! - 1) * 100), volX: Math.round(e.volX), usd5k: Math.round(e.row.dollars5! / 1000), dayChg: e.row.chg === null ? null : Math.round(e.row.chg * 100),
    float: e.row.float, limit: pl.limit, stop: pl.stop, outcome: gr.outcome, r: gr.r, fill: gr.fillAt, exit: gr.exitAt, exitP: gr.exitP, why: gr.why, dayHigh: m.hi, dayHighPct: m.prev ? Math.round((m.hi / m.prev - 1) * 100) : null, hiAt: m.hiAt });
}
const tr = out.filter((x) => typeof x.r === "number");
const tot = tr.reduce((a, x) => a + x.r, 0);
console.log(JSON.stringify({ flags: { noFloat, noStop }, qualifyingRows: evs.length, pings: out.filter((x) => x.outcome).length, filled: tr.length, wins: tr.filter((x) => x.r > 0.05).length, losses: tr.filter((x) => x.r < -0.05).length, totalR: Math.round(tot * 100) / 100 }));
for (const x of out) console.log(JSON.stringify(x));
const big = Object.entries(moves).filter(([, m]) => m.prev && m.hi / m.prev >= 1.5).map(([t, m]) => `${t} +${Math.round((m.hi / m.prev - 1) * 100)}% (high ${m.hiAt})`);
console.log("big movers (day high >= +50% vs prev close):", big.join(", "));
