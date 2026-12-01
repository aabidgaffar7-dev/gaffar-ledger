import pickle, json, sys
BASE = '/home/claude/burst/data/'
def ct_min(ts):
    h = int(ts[11:13]); m = int(ts[14:16]); return ((h * 60 + m) - 360) % 1440
daily = pickle.load(open(BASE + 'daily.pkl', 'rb'))
def prev_close(sym, day):
    b = daily.get(sym) or []; prev = [x for x in b if x[0] < day]; return prev[-1][4] if prev else None
cache = {}
def bars(day, s):
    if day not in cache: cache[day] = pickle.load(open(BASE + f'day_{day}.pkl', 'rb'))
    rows = [(ct_min(ts), o, h, l, c, v, ts) for (ts, o, h, l, c, v, se) in cache[day].get(s, []) if c > 0 and h > 0 and l > 0]
    rows.sort(); return rows
def hm(m): return f"{(m//60)%12 or 12}:{m%60:02d}"
def row(day, s, mm, scale=1.5):
    b = bars(day, s)
    idx = [k for k, x in enumerate(b) if x[0] == mm]
    if not idx: return None
    i = idx[0]
    if i < 35: return {'t': s, 'day': day, 'err': 'too early', 'i': i}
    c = [x[4] for x in b]; h = [x[2] for x in b]; l = [x[3] for x in b]; v = [x[5] for x in b]
    v5 = sum(v[i-4:i+1]); v35 = sum(v[i-34:i+1]); d5 = sum(v[k]*c[k] for k in range(i-4, i+1))
    pc = prev_close(s, day)
    return {'t': s, 'day': day, 'hm': hm(mm), 'ts': b[i][6], 'c1': c[i], 'c6': c[i-5], 'hi6': max(h[i-5:i+1]), 'lo6': min(l[i-5:i+1]),
            'v5': round(v5*scale), 'v35': round(v35*scale), 'dollars5': round(d5*scale), 'chg': (c[i]/pc - 1) if pc else None, 'pc': pc,
            'pct': c[i]/c[i-5]-1, 'volx': v5/(5*((v35-v5)/30)) if v35 > v5 else None}
ev = [('2026-11-20','LVWR',8*60+34),('2026-11-23','OTLY',8*60+33),('2026-11-23','CUE',10*60+1),('2026-11-24','YFOR',6*60+38),('2026-11-24','AKAN',8*60+33),
      ('2026-11-24','JAGX',9*60+56),('2026-11-24','SVRE',15*60+29),('2026-11-25','NRSN',7*60+7),('2026-11-25','NXAT',8*60+44),('2026-11-25','TOPP',12*60+34),
      ('2026-11-27','UFG',6*60+53),('2026-11-27','DCX',8*60+40),('2026-11-27','RETO',10*60+20),('2026-11-27','POM',6*60+2),('2026-11-27','POM',6*60+3),('2026-11-27','POM',6*60+9)]
out = [row(*e) for e in ev]
for r in out: print(json.dumps(r))
json.dump(out, open('/home/claude/v15work/fixture_rows.json', 'w'))
