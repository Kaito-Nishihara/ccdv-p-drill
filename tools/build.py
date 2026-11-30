"""問題のファイルから、演習ごとに 1 ファイルで完結する HTML を組み立てる。

使い方:
    python tools/build.py            # すべての演習を組み立てる
    python tools/build.py ex1        # 決めた演習だけ

出力:
    dist/<演習>/index.html   問題を埋め込んだ、そのまま配れる 1 ファイル
    dist/index.html          演習の一覧
"""

from __future__ import annotations

import argparse
import html
import json
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# python -I で動かしても、同じフォルダの部品を読めるようにする
sys.path.insert(0, str(ROOT / "tools"))

from drill_lib import DomainCatalog, DrillError, Question, QuestionStore  # noqa: E402


@dataclass
class DrillSet:
    """演習 1 つ。questions/<名前>/ のフォルダと set.json から作る。"""

    key: str
    title: str
    description: str
    total: int
    questions: list[Question]

    @classmethod
    def load(cls, directory: Path) -> "DrillSet":
        meta_path = directory / "set.json"
        meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
        questions = QuestionStore(directory).load_all()
        return cls(
            key=directory.name,
            title=meta.get("title", directory.name),
            description=meta.get("description", ""),
            total=int(meta.get("total", len(questions))),
            questions=questions,
        )


class Template:
    """{{名前}} の印を差し替えるだけの、小さなひな形。"""

    def __init__(self, text: str):
        self.text = text

    def render(self, **values: str) -> str:
        out = self.text
        for key, value in values.items():
            out = out.replace("{{" + key + "}}", value)
        return out


class SiteBuilder:
    """演習を HTML に組み立てる。"""

    def __init__(self, root: Path):
        self.root = root
        self.src = root / "src"
        self.dist = root / "dist"
        self.catalog = DomainCatalog.load(root / "tools" / "domains.json")

    def sets(self, only: list[str] | None = None) -> list[DrillSet]:
        dirs = sorted(p for p in (self.root / "questions").iterdir() if p.is_dir())
        if only:
            dirs = [d for d in dirs if d.name in only]
        return [DrillSet.load(d) for d in dirs]

    def build(self, only: list[str] | None = None) -> list[str]:
        report = []
        sets = self.sets(only)
        page = Template((self.src / "template.html").read_text(encoding="utf-8"))
        css = (self.src / "style.css").read_text(encoding="utf-8")
        js = (self.src / "app.js").read_text(encoding="utf-8")
        for s in sets:
            self._check(s)
            out = self.dist / s.key / "index.html"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(
                page.render(
                    title=html.escape(f"{self.catalog.exam['title']} {s.title}"),
                    description=html.escape(s.description),
                    style=css,
                    script=js,
                    data=self._json_for_script(self._payload(s)),
                ),
                encoding="utf-8",
                newline="\n",
            )
            report.append(f"  {s.key}: {len(s.questions)} / {s.total} 問 → {out.relative_to(self.root)}")
        # 一覧はいつも、すべての演習で作り直す
        self._build_index(self.sets(), css)
        return report

    def _check(self, s: DrillSet) -> None:
        for q in s.questions:
            self.catalog.by_no(q.domain)
        ids = [q.id for q in s.questions]
        if len(ids) != len(set(ids)):
            raise DrillError(f"{s.key}: 同じ id の問題がある")

    def _payload(self, s: DrillSet) -> dict:
        return {
            "exam": self.catalog.exam,
            "set": {"key": s.key, "title": s.title, "description": s.description, "total": s.total},
            "domains": [{"no": d.no, "name": d.name, "en": d.en, "weight": d.weight} for d in self.catalog],
            "questions": [q.to_payload() for q in s.questions],
        }

    @staticmethod
    def _json_for_script(data: dict) -> str:
        """<script> の中に置いても途中で切れないように、</ を書き換える。"""
        return json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

    def _build_index(self, sets: list[DrillSet], css: str) -> None:
        exam = self.catalog.exam
        items = "\n".join(
            f'<a class="set-link" href="{html.escape(s.key)}/index.html">'
            f'<span class="set-title">{html.escape(s.title)}</span>'
            f'<span class="set-meta">{len(s.questions)} / {s.total} 問</span>'
            f'<span class="set-desc">{html.escape(s.description)}</span></a>'
            for s in sets
        )
        body = (
            '<div class="app"><header class="top"><div class="top-row"><div class="brand">'
            f'<h1>{html.escape(exam["title"])}</h1><p class="sub">{html.escape(exam["subtitle"])}</p>'
            '</div></div></header><main class="main"><div class="col">'
            f'<section class="panel"><h2>演習を選ぶ</h2><div class="set-list">{items}</div></section>'
            "</div></main></div>"
        )
        out = self.dist / "index.html"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(
            "<!doctype html>\n<html lang=\"ja\"><head><meta charset=\"utf-8\">"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
            f"<title>{html.escape(exam['title'])}</title><style>{css}</style></head><body>{body}</body></html>\n",
            encoding="utf-8",
            newline="\n",
        )


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="問題のファイルから HTML を組み立てる")
    ap.add_argument("sets", nargs="*", help="組み立てる演習(省くとすべて)")
    args = ap.parse_args()
    try:
        for line in SiteBuilder(ROOT).build(args.sets or None):
            print(line)
    except DrillError as e:
        print(f"  失敗: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
