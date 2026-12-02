#!/usr/bin/env python3
"""2026-12-02 の追加ぶんの絵を置く（1回きり。縮小だけ・切らない・色を変えない）。
    python3 tools/canvas_add_20261202.py
・プラクテル「mini Astro Night」  → img/canvas/a/puracteru_mini_astro_night.jpg（1200px）＋ 一覧用 600px
・プラクテル「Mini Cosmic Angel」 → img/canvas/a/puracteru_mini_cosmic_angel.jpg（1200px）＋ 一覧用 600px
もとは、背景のない絵を紺色の正方形の地のまんなかに置いたもの（絵そのものには手を入れていない）。
characters/canvas.json への2行追加もここで行う（もう在れば何もしない）。"""
import json, os
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
R = '/Users/KCL/Library/Mobile Documents/com~apple~CloudDocs/CHARAMARL/03_画像/プラクテル_キャンバス案/本番用_濃い色/'
NOTE = '背景のない絵を、紺色の地に置いています。'
ADD = [('CV33', 'puracteru_mini_astro_night', 'mini Astro Night', 'g7d6f714ac7c4', 'puracteru_mini_astro_night_canvas.png'),
       ('CV34', 'puracteru_mini_cosmic_angel', 'Mini Cosmic Angel', 'ge6cb8d251049', 'puracteru_mini_cosmic_angel_canvas.png')]

os.makedirs('img/canvas/a', exist_ok=True); os.makedirs('img/t/canvas/a', exist_ok=True)
works = json.load(open('characters/canvas.json', encoding='utf-8'))
for no, key, title, gid, fn in ADD:
    src = Image.open(R + fn)
    assert src.size[0] == src.size[1] and src.mode == 'RGB', (fn, src.size, src.mode)
    src.resize((1200, 1200), Image.LANCZOS).save('img/canvas/a/%s.jpg' % key, quality=90)
    src.resize((600, 600), Image.LANCZOS).save('img/t/canvas/a/%s.webp' % key, quality=82)
    if not any(w['key'] == key for w in works):
        assert not any(w['no'] == no for w in works), no
        works.append({'no': no, 'key': key, 'artist': 'プラクテル', 'slug': 'puracteru', 'aid': 'puracteru',
                      'title': title, 'gid': gid, 'note': NOTE,
                      'img': 'img/canvas/a/%s.jpg' % key, 'thumb': 'img/t/canvas/a/%s.webp' % key})
open('characters/canvas.json', 'w', encoding='utf-8').write(
    '[\n' + ',\n'.join(' ' + json.dumps(w, ensure_ascii=False) for w in works) + '\n]\n')
print(len(works), '点', [w['no'] for w in works][-2:])
