# drill

CCDV-P の練習問題を解くサイト。
問題は 1 問 1 ファイルで持ち、演習ごとに 1 ファイルで完結する HTML に組み立てる。

| 置き場 | 中身 |
|---|---|
| `inbox/<演習>/` | 送られてきた貼り付けの形式の問題(`.txt`)。取り込みの元 |
| `questions/<演習>/` | 1 問 1 ファイルの問題(`q001.md` など)と、演習の情報(`set.json`) |
| `tools/` | 取り込み(`import_raw.py`)、組み立て(`build.py`)、共通の部品(`drill_lib.py`)、ドメインの一覧(`domains.json`) |
| `src/` | 画面のひな形、見た目、動き |
| `dist/` | 組み立てた HTML。`dist/<演習>/index.html` はそのまま配れる |

## 使い方

```bash
docker compose -f drill/compose.yaml up -d             # 組み立てて起動。http://localhost:8006
docker compose -f drill/compose.yaml run --rm build    # 問題を足したあと、組み立て直す
docker compose -f drill/compose.yaml down              # 停止
```

## 問題を足す

1. 貼り付けの形式の問題を `inbox/<演習>/q005.txt` のように置く。1 ファイルに何問入れてもよい。
2. `python -I tools/import_raw.py ex1 inbox/ex1` で `questions/ex1/` に取り込む。同じ問題は飛ばす。
3. 組み立て直す。

ドメインの名前が読めないと止まる。そのときは `tools/domains.json` の `aliases` に名前を足す。

## 記録

答えた記録は、ブラウザの localStorage に演習ごとに残る。外には送らない。
