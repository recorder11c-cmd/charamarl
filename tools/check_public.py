#!/usr/bin/env python3
"""公開ファイルに、外に出してはいけないものが混ざっていないか調べる。

    python3 tools/check_public.py          # 見つかったら 1 を返す
    python3 tools/check_public.py --staged # git に add したぶんだけ調べる

■ なぜ作ったか
    2026-09-21、characters/pins.html のコメントに、
    作家さんとのやり取りの状態がそのまま書いてあるのが見つかった。
    「morryさんはピンズの案内に未返信」「ちゅいさんの新イラスト・本人が用意中」など。
    HTMLとJSのコメントは View Source で誰でも読める。画面に出ないだけ。
    2026-09-18 の発売から3日間、公開されていた。

    人が気をつける話にしない。**push する前に、これを通す。**

■ 何を見るか
    コメント（<!-- -->, //, /* */）と、**画面に出る本文も**。

    🔴 最初の版はコメントしか見ておらず、pins.html の本文にあった
       「🔒 公開前のメモ — 『承諾待ち』の絵柄は、本人の返事が来るまで公開しないこと」
       を素通りさせた。display:none でもなく、画面にそのまま出ていた。
       隠す場所の問題ではなく、書いた内容の問題なので、置き場所で区別しない。
"""
import sys, re, os, glob, subprocess

# 🔴 交渉・検討の状態。作家さんが読んで気持ちのいいものではない
# ⚠️ 1〜2文字の語を入れない。2026-09-21 に「渋」が作品説明の「渋谷」に当たって誤検出した。
#    狼少年になるほうが、ツールが無いより悪い。**必ず前後の語まで含める。**
NEGOTIATION = ['未返信', '返事待ち', '承諾待ち', '打診し', '打診済', '打診中', '交渉中',
               'に一任', '渋られ', '断られ', '却下', 'NGだった', 'もめ', 'クレーム対応',
               '本人が用意中', '返事が来るまで', '本人の返事', '承諾が取れ', '許可が取れて']
# 🔴 社内の段取り。外から見て意味がないうえ、未公開のものの存在を漏らす
INTERNAL = ['非公開ページ', 'トップ未リンク', '仮ページ', '見せて詰めて', '公開前', 'まだ公開しない',
            '社内', '内緒', '関係者のみ', '公開しないこと', 'メモ —', 'メモ:', '運用メモ', '方針）']
# 🔴 出てはいけない値
SECRET = [r'APPLY_KEY\s*=\s*[\'"]', r'sk_live_', r'sk_test_', r'whsec_',
          r'BLOB_READ_WRITE_TOKEN', r'UPSTASH_\w+_TOKEN', r'\?owner=[0-9a-f]{8,}']

# 見ないもの（配らないファイル）
SKIP_DIRS = ('node_modules', '.git', '.vercel', 'tools', 'api')
# 本文を見ないディレクトリ。自動生成で、中身は /api/gallery のもともと公開されている文。
# コメントだけは見る（生成器のバグで内部情報が混ざることはあるため）。
NO_BODY_DIRS = ('w/',)


def visible_text(text):
    """画面に出る本文を (行番号, 中身) で返す。script/style の中は除く。"""
    t = re.sub(r'<script\b.*?</script>', lambda m: '\n'*m.group(0).count('\n'), text, flags=re.S|re.I)
    t = re.sub(r'<style\b.*?</style>', lambda m: '\n'*m.group(0).count('\n'), t, flags=re.S|re.I)
    t = re.sub(r'<!--.*?-->', lambda m: '\n'*m.group(0).count('\n'), t, flags=re.S)
    out = []
    for m in re.finditer(r'>([^<>]{4,})<', t):
        body = m.group(1).strip()
        if body:
            out.append((t[:m.start()].count('\n') + 1, body))
    return out


def comments(text, path):
    """コメントだけを (行番号, 中身) で返す。"""
    out = []
    for m in re.finditer(r'<!--(.*?)(?:-->|$)', text, re.S):
        out.append((text[:m.start()].count('\n') + 1, m.group(1)))
    for m in re.finditer(r'/\*(.*?)(?:\*/|$)', text, re.S):
        out.append((text[:m.start()].count('\n') + 1, m.group(1)))
    for m in re.finditer(r'^[^\S\n]*//(.*)$', text, re.M):
        out.append((text[:m.start()].count('\n') + 1, m.group(1)))
    return out


def targets(staged):
    if staged:
        r = subprocess.run(['git', 'diff', '--cached', '--name-only', '--diff-filter=ACM'],
                           capture_output=True, text=True)
        files = [f for f in r.stdout.split('\n') if f.strip()]
    else:
        files = glob.glob('**/*.html', recursive=True) + glob.glob('**/*.js', recursive=True) \
              + glob.glob('**/*.css', recursive=True)
    return [f for f in files
            if os.path.isfile(f)
            and f.rsplit('.', 1)[-1] in ('html', 'js', 'css')
            and not any(f.startswith(d + '/') or ('/' + d + '/') in f for d in SKIP_DIRS)]


def script_syntax_errors(html):
    """<script>(srcなし)の中身を node --check にかける。[(行, メッセージ)]"""
    import subprocess, tempfile, os
    out = []
    for m in re.finditer(r'<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)</script>', html, re.I):
        attrs, body = m.group(1), m.group(2)
        tm = re.search(r'type\s*=\s*["\']?([^"\'\s>]+)', attrs, re.I)
        typ = (tm.group(1).lower() if tm else 'text/javascript')
        if not body.strip() or typ not in ('text/javascript', 'module'):   # importmap / ld+json / テンプレートは見ない
            continue
        with tempfile.NamedTemporaryFile('w', suffix=('.mjs' if typ == 'module' else '.js'), delete=False, encoding='utf-8') as t:
            t.write(body); tmp = t.name
        try:
            r = subprocess.run(['node', '--check', tmp], capture_output=True, text=True)
            if r.returncode != 0:
                err = [l for l in r.stderr.splitlines() if 'SyntaxError' in l]
                out.append((html[:m.start()].count('\n') + 1, (err[0] if err else r.stderr.strip().splitlines()[-1])[:120]))
        except FileNotFoundError:
            pass   # node が無い環境では見ない
        finally:
            os.unlink(tmp)
    return out

def checkout_errors():
    """決済の値段表（api/_lib/catalog.js）と、ページが送る id・値段が合っているか。[メッセージ]

    決済の品名と単価は、サーバー側の値段表から作る（ブラウザから送られた値段は信用しない）。
    ページの値段を変えた・商品や絵柄を足したのに値段表を直していないと、その商品は決済に進めなくなる。
    キャンバスの絵は characters/canvas.json から読むので、絵を足すだけなら値段表は直さなくてよい。
    """
    t = 'api/_test/checkout.test.js'
    if not os.path.isfile(t):
        return []
    try:
        r = subprocess.run(['node', t], capture_output=True, text=True)
    except FileNotFoundError:
        return []   # node が無い環境では見ない
    if r.returncode == 0:
        return []
    out = r.stdout + r.stderr
    msgs = [m.strip(" '\"") for m in re.findall(r'^\s*error: (?!\|)(.+)$', out, re.M)]
    msgs += re.findall(r'^not ok \d+ - (.+)$', out, re.M) + re.findall(r'^✖ (.+?)(?: \(\S+\))?$', out, re.M)
    return list(dict.fromkeys(msgs)) or [(out.strip().splitlines() or ['テストが動きませんでした'])[-1][:120]]


def main():
    staged = '--staged' in sys.argv
    hits = []
    for msg in checkout_errors():
        hits.append(('決済', 'api/_lib/catalog.js', 1, msg[:120] + ' ／ 値段表とページをそろえてください（node api/_test/checkout.test.js）'))
    for f in sorted(set(targets(staged))):
        try:
            s = open(f, encoding='utf-8').read()
        except Exception:
            continue
        for pat in SECRET:                      # 本文もコメントも問わず探す
            for m in re.finditer(pat, s):
                hits.append(('鍵', f, s[:m.start()].count('\n') + 1, m.group(0)[:60]))
        spots = [('コメント', l, b) for l, b in comments(s, f)]
        if f.endswith('.html') and not f.startswith(NO_BODY_DIRS):
            spots += [('本文', l, b) for l, b in visible_text(s)]
        if f.startswith('characters/') and f.endswith('.html'):
            # 構造化データ（検索結果に出る価格）が、ページの PRICE と食い違っていないか。
            # 価格を変えたあと tools/make_og_products.py を回し忘れると、検索に古い価格が出る（2026-11-19 追加）
            pr, ld = re.search(r'\bPRICE = (\d+)', s), re.search(r'"priceCurrency": "JPY", "price": "(\d+)"', s)
            if pr and ld and pr.group(1) != ld.group(1):
                hits.append(('価格', f, s[:ld.start()].count('\n') + 1,
                             f'構造化データ ¥{ld.group(1)} ≠ ページ ¥{pr.group(1)}。tools/make_og_products.py を回してください'))
        if f.endswith('.html'):
            for line, msg in script_syntax_errors(s):   # インラインscriptの構文(1か所壊れるとそのブロック全部が止まる・2026-10-24 図鑑が70分止まった)
                hits.append(('JS構文', f, line, msg))
        for where, line, body in spots:
            for w in NEGOTIATION:
                if w in body:
                    hits.append((f'やり取り/{where}', f, line, body.strip().replace('\n', ' ')[:90]))
                    break
            else:
                for w in INTERNAL:
                    if w in body:
                        hits.append((f'社内事情/{where}', f, line, body.strip().replace('\n', ' ')[:90]))
                        break

    if not hits:
        print(f'OK  {len(set(targets(staged)))} ファイルを見て、出てはいけないものは見つかりませんでした')
        return 0

    print(f'🔴 {len(hits)} 件あります。push する前に直してください。\n')
    for kind, f, line, body in hits:
        print(f'  [{kind}] {f}:{line}')
        print(f'      {body}')
    print('\n  コメントは View Source で誰でも読めます。本文はそのまま画面に出ます。')
    print('  作家さんとのやり取りの状態は 01_記録/ 側に書いてください。')
    return 1


if __name__ == '__main__':
    sys.exit(main())
