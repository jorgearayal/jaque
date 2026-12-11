# Paso 2: valida cada problema con python-chess y elige hasta 800 por tramo de rating.
# Descarta: jugadas ilegales, cualquier turno propio con una sola jugada legal y primeras jugadas con 2 o menos opciones.
import json, random, sys, collections, chess
random.seed(11)
d = json.load(open(sys.argv[1])); PER = 800
out, stats = [], collections.Counter()
for b in sorted(d, key=int):
    cands = d[b]; random.shuffle(cands); picked = []; one = 0
    for pid, fen, moves, r, plays, pop, themes, opening in cands:
        if len(picked) >= PER: break
        ms = moves.split(); bd = chess.Board(fen); bad = False
        for i, u in enumerate(ms):
            mv = chess.Move.from_uci(u)
            if mv not in bd.legal_moves: bad = 'ilegal'; break
            if i % 2 == 1:
                n = bd.legal_moves.count()
                if n == 1 or (i == 1 and n <= 2): bad = 'forzada'; break
            bd.push(mv)
        if bad: stats[bad] += 1; continue
        th = themes.split()
        if 'oneMove' in th:
            if one >= PER * 0.4: stats['cupo una jugada'] += 1; continue
            one += 1
        picked.append({'id': pid, 'fen': fen, 'moves': ms, 'r': r, 'plays': plays, 'pop': pop, 'themes': th, 'opening': opening})
    stats['tramo ' + b] = len(picked); out += picked
json.dump(out, open(sys.argv[2], 'w'))
print(len(out)); print(dict(stats))
