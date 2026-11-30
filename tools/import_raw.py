"""貼り付けの形式の問題を、1 問 1 ファイルの Markdown に取り込む。

使い方:
    python tools/import_raw.py ex1 inbox/ex1/q001.txt [ほかのファイル ...]
    python tools/import_raw.py ex1 inbox/ex1          # フォルダの中の .txt をすべて

ファイル名は、貼り付けの「問題N:」の N から q001.md のように決める。
同じ中身の問題がすでにあれば飛ばす。同じ番号で中身が違えば、--force のときだけ上書きする。
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# python -I で動かしても、同じフォルダの部品を読めるようにする
sys.path.insert(0, str(ROOT / "tools"))

from drill_lib import DomainCatalog, DrillError, Question, QuestionStore, RawQuestionParser  # noqa: E402


class Importer:
    """貼り付けの文を読み、演習のフォルダに問題のファイルとして書き出す。"""

    def __init__(self, store: QuestionStore, parser: RawQuestionParser, force: bool = False):
        self.store = store
        self.parser = parser
        self.force = force

    def import_file(self, path: Path) -> list[str]:
        """1 つのファイルを取り込み、起きたことを 1 行ずつ返す。"""
        report = []
        for q in self.parser.parse_many(path.read_text(encoding="utf-8")):
            report.append(self._save(q, path))
        return report

    def _save(self, q: Question, source: Path) -> str:
        number = int(q.id) if q.id else self.store.next_number()
        q.id = QuestionStore.id_for(number)

        same = self.store.find_by_fingerprint(q.fingerprint())
        if same is not None:
            return f"  飛ばした  {q.id}  ({source.name}) 同じ問題が {same.id} にある"
        if self.store.exists(q.id) and not self.force:
            return f"  止めた    {q.id}  ({source.name}) 同じ番号で中身の違う問題がある。上書きするなら --force"

        q.validate()
        path = self.store.save(q)
        return f"  書いた    {q.id}  → {path.relative_to(ROOT)}  (Domain {q.domain}、選択肢 {len(q.options)}、正解 {q.answer_count})"


def main() -> int:
    # Windows の端末でも日本語が化けないようにする
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="貼り付けの形式の問題を取り込む")
    ap.add_argument("set", help="演習の名前(questions/ の下のフォルダ名。例: ex1)")
    ap.add_argument("paths", nargs="+", type=Path, help=".txt のファイル、またはそれが入ったフォルダ")
    ap.add_argument("--force", action="store_true", help="同じ番号の問題を上書きする")
    ap.add_argument("--domain", type=int, help="「ドメイン」の行がない問題に使うドメインの番号")
    args = ap.parse_args()

    catalog = DomainCatalog.load(ROOT / "tools" / "domains.json")
    importer = Importer(QuestionStore(ROOT / "questions" / args.set), RawQuestionParser(catalog, args.domain), args.force)

    files: list[Path] = []
    for p in args.paths:
        files += sorted(p.glob("*.txt")) if p.is_dir() else [p]

    failed = 0
    for f in files:
        try:
            for line in importer.import_file(f):
                print(line)
        except DrillError as e:
            failed += 1
            print(f"  失敗      {f.name}: {e}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
