# Paso 1: filtra la base de Lichess por calidad y guarda una muestra aleatoria por tramo de rating.
import zstandard, io, csv, random, json, sys, collections
random.seed(7)
src, out = sys.argv[1], sys.argv[2]
RES = 3000
res = collections.defaultdict(list); seen = collections.Counter(); total = ok = 0
with open(src, 'rb') as f:
    t = io.TextIOWrapper(zstandard.ZstdDecompressor().stream_reader(f), encoding='utf-8')
    for row in csv.DictReader(t):
        total += 1
        r = int(row['Rating'])
        if not (400 <= r < 2900): continue
        if int(row['RatingDeviation']) > 80 or int(row['Popularity']) < 80: continue
        if int(row['NbPlays']) < (1000 if r < 2000 else 400): continue
        th = row['Themes'].split()
        if 'oneMove' in th and r >= 1100: continue
        ok += 1
        b = r // 100 * 100
        seen[b] += 1
        item = [row['PuzzleId'], row['FEN'], row['Moves'], r, int(row['NbPlays']), int(row['Popularity']), row['Themes'], row['OpeningTags']]
        if len(res[b]) < RES: res[b].append(item)
        else:
            j = random.randrange(seen[b])
            if j < RES: res[b][j] = item
json.dump({str(k): v for k, v in res.items()}, open(out, 'w'))
print('total', total, 'pasan filtros', ok)
print({k: seen[k] for k in sorted(seen)})
