#!/usr/bin/env python3
"""2026-12-29 の追加ぶんの絵を置く（1回きり。縮小だけ・切らない・色を変えない）。
    python3 tools/canvas_add_20261229.py
・イズナ「I GOT YOU!」 → img/canvas/a/izuna_i_got_you.jpg（1200px）＋ 一覧用 600px
もとは、ご本人がキャンバスアート用に作った正方形のデータ（1500px）。絵そのものには手を入れていない。
characters/canvas.json への1行追加もここで行う（もう在れば何もしない）。"""
import json, os
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
R = '/Users/KCL/Library/Mobile Documents/com~apple~CloudDocs/CHARAMARL/00_受け取り/'
ADD = [('CV35', 'izuna_i_got_you', 'I GOT YOU!', 'g2ebb56253108', '45AE616F-79DB-4CF9-A71B-13D7F0A35DAB.jpg')]

os.makedirs('img/canvas/a', exist_ok=True); os.makedirs('img/t/canvas/a', exist_ok=True)
works = json.load(open('characters/canvas.json', encoding='utf-8'))
for no, key, title, gid, fn in ADD:
    src = Image.open(R + fn)
    assert src.size[0] == src.size[1] and src.mode == 'RGB', (fn, src.size, src.mode)
    src.resize((1200, 1200), Image.LANCZOS).save('img/canvas/a/%s.jpg' % key, quality=90)
    src.resize((600, 600), Image.LANCZOS).save('img/t/canvas/a/%s.webp' % key, quality=82)
    if not any(w['key'] == key for w in works):
        assert not any(w['no'] == no for w in works), no
        works.append({'no': no, 'key': key, 'artist': 'イズナ', 'slug': 'izuna', 'aid': 'izuna',
                      'title': title, 'gid': gid,
                      'img': 'img/canvas/a/%s.jpg' % key, 'thumb': 'img/t/canvas/a/%s.webp' % key})
open('characters/canvas.json', 'w', encoding='utf-8').write(
    '[\n' + ',\n'.join(' ' + json.dumps(w, ensure_ascii=False) for w in works) + '\n]\n')
print(len(works), '点', [w['no'] for w in works][-2:])
