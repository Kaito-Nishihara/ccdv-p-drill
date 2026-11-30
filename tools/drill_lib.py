"""問題ドリルの部品。

1 問 1 ファイルの Markdown(questions/*.md)を読み書きする仕組みと、
送られてくる貼り付けの形式(inbox/*.txt)を読む仕組みを置く。
取り込み(import_raw.py)と組み立て(build.py)の両方から使う。
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

# 正解と不正解の印。問題のファイルの選択肢の見出しの先頭に付ける
MARK_CORRECT = "○"
MARK_WRONG = "×"

# 問題のファイルの節の名前
SECTION_STEM = "問題"
SECTION_OPTIONS = "選択肢"


class DrillError(Exception):
    """問題の読み書きで、中身の形が決まりに合わないときの誤り。"""


# ===== ドメイン =====


@dataclass(frozen=True)
class Domain:
    """試験のドメイン 1 つ。"""

    no: int
    name: str
    en: str
    weight: int
    aliases: tuple[str, ...] = ()

    def matches(self, text: str) -> bool:
        """名前、英語名、別名、番号のどれかと同じなら一致とみなす。"""
        key = _normalize(text)
        names = (self.name, self.en, *self.aliases, str(self.no), f"Domain {self.no}")
        return any(_normalize(n) == key for n in names)


class DomainCatalog:
    """ドメインの一覧。tools/domains.json から作る。"""

    def __init__(self, exam: dict, domains: list[Domain]):
        self.exam = exam
        self._domains = domains

    @classmethod
    def load(cls, path: Path) -> "DomainCatalog":
        data = json.loads(path.read_text(encoding="utf-8"))
        domains = [
            Domain(
                no=d["no"],
                name=d["name"],
                en=d["en"],
                weight=d["weight"],
                aliases=tuple(d.get("aliases", [])),
            )
            for d in data["domains"]
        ]
        return cls(data["exam"], domains)

    def __iter__(self):
        return iter(self._domains)

    def by_no(self, no: int) -> Domain:
        for d in self._domains:
            if d.no == no:
                return d
        raise DrillError(f"ドメインの番号 {no} は domains.json にない")

    def resolve(self, text: str) -> Domain:
        """ドメインの名前から引く。見つからなければ、部分一致でも探す。"""
        for d in self._domains:
            if d.matches(text):
                return d
        key = _normalize(text)
        partial = [
            d for d in self._domains
            if any(key in _normalize(n) or _normalize(n) in key for n in (d.name, *d.aliases))
        ]
        if len(partial) == 1:
            return partial[0]
        raise DrillError(f"ドメイン「{text}」がどれに当たるかわからない。domains.json の aliases に足す")


def _normalize(text: str) -> str:
    """比べるために、空白と記号の違いをならす。"""
    text = text.strip().lower()
    return re.sub(r"[\s・、,，()（）\-–—:：]", "", text)


# ===== 問題 =====


@dataclass
class Option:
    """選択肢 1 つ。"""

    text: str
    correct: bool
    explanation: str = ""


@dataclass
class Question:
    """問題 1 つ。"""

    id: str
    domain: int
    stem: str
    options: list[Option]
    # 全体の解説。見出しと本文の組を、出てきた順に持つ
    sections: list[tuple[str, str]] = field(default_factory=list)

    def validate(self) -> None:
        if not self.stem.strip():
            raise DrillError(f"{self.id}: 問題文が空")
        if len(self.options) < 2:
            raise DrillError(f"{self.id}: 選択肢が 2 つより少ない")
        if not any(o.correct for o in self.options):
            raise DrillError(f"{self.id}: 正解の選択肢がない")

    @property
    def answer_count(self) -> int:
        return sum(1 for o in self.options if o.correct)

    def fingerprint(self) -> str:
        """同じ問題を二重に取り込まないための指紋。問題文と選択肢の文から作る。"""
        body = _normalize(self.stem) + "|" + "|".join(sorted(_normalize(o.text) for o in self.options))
        return hashlib.sha1(body.encode("utf-8")).hexdigest()[:12]

    def to_payload(self) -> dict:
        """ページに埋め込む形。"""
        return {
            "id": self.id,
            "domain": self.domain,
            "stem": self.stem,
            "options": [
                {"text": o.text, "correct": o.correct, "why": o.explanation} for o in self.options
            ],
            "select": self.answer_count,
            "sections": [{"title": t, "body": b} for t, b in self.sections],
        }


# ===== 問題のファイル(Markdown) =====


class QuestionMarkdown:
    """問題 1 つを Markdown の 1 ファイルとして読み書きする。

    形は次のとおり。

        ---
        id: q0001
        domain: 8
        ---

        # 問題

        問題文

        # 選択肢

        ## × 不正解の選択肢の文

        その選択肢の説明

        ## ○ 正解の選択肢の文

        その選択肢の説明

        # 全体解説

        本文(「# 見出し」ごとに、解説の節になる)
    """

    _FRONT = re.compile(r"\A---\n(.*?)\n---\n", re.S)

    @classmethod
    def dumps(cls, q: Question) -> str:
        lines = ["---", f"id: {q.id}", f"domain: {q.domain}", "---", "", f"# {SECTION_STEM}", "", q.stem.strip(), "", f"# {SECTION_OPTIONS}", ""]
        for o in q.options:
            mark = MARK_CORRECT if o.correct else MARK_WRONG
            lines += [f"## {mark} {o.text.strip()}", ""]
            if o.explanation.strip():
                lines += [o.explanation.strip(), ""]
        for title, body in q.sections:
            lines += [f"# {title}", "", body.strip(), ""]
        return "\n".join(lines).rstrip() + "\n"

    @classmethod
    def loads(cls, text: str, source: str = "") -> Question:
        text = text.replace("\r\n", "\n")
        m = cls._FRONT.match(text)
        if not m:
            raise DrillError(f"{source}: 先頭の --- で囲んだ id と domain がない")
        meta = dict(
            (k.strip(), v.strip())
            for k, v in (line.split(":", 1) for line in m.group(1).splitlines() if ":" in line)
        )
        try:
            qid = meta["id"]
            domain = int(meta["domain"])
        except (KeyError, ValueError) as e:
            raise DrillError(f"{source}: id と domain(数字)が要る") from e

        stem = ""
        options: list[Option] = []
        sections: list[tuple[str, str]] = []
        for title, body in cls._split(text[m.end():], "# "):
            if title == SECTION_STEM:
                stem = body
            elif title == SECTION_OPTIONS:
                options = cls._parse_options(body, source)
            else:
                sections.append((title, body))

        q = Question(id=qid, domain=domain, stem=stem, options=options, sections=sections)
        q.validate()
        return q

    @staticmethod
    def _split(text: str, prefix: str) -> list[tuple[str, str]]:
        """決まった印で始まる見出しの行で区切り、見出しと本文の組にする。"""
        parts: list[tuple[str, list[str]]] = []
        for line in text.split("\n"):
            if line.startswith(prefix) and not line.startswith(prefix.strip() + "#"):
                parts.append((line[len(prefix):].strip(), []))
            elif parts:
                parts[-1][1].append(line)
        return [(t, "\n".join(b).strip()) for t, b in parts]

    @classmethod
    def _parse_options(cls, body: str, source: str) -> list[Option]:
        options = []
        for head, expl in cls._split(body, "## "):
            if head.startswith(MARK_CORRECT):
                correct = True
            elif head.startswith(MARK_WRONG):
                correct = False
            else:
                raise DrillError(f"{source}: 選択肢の見出しは {MARK_CORRECT} か {MARK_WRONG} で始める: {head}")
            options.append(Option(text=head[1:].strip(), correct=correct, explanation=expl))
        return options


class QuestionStore:
    """questions/ の中の問題のファイルの集まり。"""

    def __init__(self, directory: Path):
        self.directory = directory
        self.directory.mkdir(parents=True, exist_ok=True)

    def files(self) -> list[Path]:
        return sorted(self.directory.glob("*.md"))

    def load_all(self) -> list[Question]:
        return [QuestionMarkdown.loads(p.read_text(encoding="utf-8"), p.name) for p in self.files()]

    def next_number(self) -> int:
        nums = [int(m.group(1)) for p in self.files() if (m := re.fullmatch(r"q(\d+)", p.stem))]
        return (max(nums) + 1) if nums else 1

    @staticmethod
    def id_for(number: int) -> str:
        return f"q{number:03d}"

    def find_by_fingerprint(self, fingerprint: str) -> Question | None:
        for q in self.load_all():
            if q.fingerprint() == fingerprint:
                return q
        return None

    def exists(self, qid: str) -> bool:
        return (self.directory / f"{qid}.md").exists()

    def save(self, q: Question) -> Path:
        path = self.directory / f"{q.id}.md"
        path.write_text(QuestionMarkdown.dumps(q), encoding="utf-8", newline="\n")
        return path


# ===== 貼り付けの形式 =====


class RawQuestionParser:
    """練習問題のサイトからそのまま写した形式を読む。

    1 問は「問題N:」の行で始まる。形は次のとおり。

        問題1:
        問題文(何行でもよい)
        回答は不正解です        ← 答えたときの表示。読み飛ばす
        選択肢の文
        説明
        その選択肢の説明(何行でもよい)
        正解                    ← 正解の選択肢の前に付く
        選択肢の文
        説明
        ...
        全体的な説明
        ■全体解説
        ...
        ドメイン
        ドメインの名前
    """

    _START = re.compile(r"^問?題\s*(\d+)\s*[:：]?\s*$")
    _NOISE = re.compile(r"^((回答|選択)は(正解|不正解)です|正しい選択|あなたの回答|スキップ(しました|済み)?)$")
    _EXPL = "説明"
    _CORRECT_MARKS = ("正解", "回答は正解です", "正しい選択", "選択は正解です")
    _OVERALL = "全体的な説明"
    _DOMAIN = "ドメイン"
    _HEADING = re.compile(r"^■\s*(.+)$")

    def __init__(self, catalog: DomainCatalog, default_domain: int | None = None):
        self.catalog = catalog
        # 貼り付けに「ドメイン」の行がないときに使うドメイン
        self.default_domain = default_domain

    def parse_many(self, text: str) -> list[Question]:
        """貼り付けの文から、問題をすべて読む。問題ごとの誤りには、問題番号を付けて知らせる。"""
        lines = [l.rstrip() for l in text.lstrip("﻿").replace("\r\n", "\n").split("\n")]
        blocks: list[tuple[int | None, list[str]]] = []
        for line in lines:
            m = self._START.match(line.strip())
            if m:
                blocks.append((int(m.group(1)), []))
            elif blocks:
                blocks[-1][1].append(line)
        if not blocks:
            # 「問題N:」がなければ、全体を 1 問とみなす
            blocks = [(None, lines)]
        questions = []
        for number, body in blocks:
            if not any(l.strip() for l in body):
                continue
            try:
                questions.append(self.parse_one(body, number))
            except DrillError as e:
                raise DrillError(f"問題{number}: {e}") from e
        return questions

    def parse_one(self, raw: list[str], number: int | None = None) -> Question:
        lines = [l.strip() for l in raw]
        # 末尾のドメイン
        domain_no = None
        if self._DOMAIN in lines:
            i = len(lines) - 1 - lines[::-1].index(self._DOMAIN)
            rest = [l for l in lines[i + 1:] if l]
            if rest:
                domain_no = self.catalog.resolve(rest[0]).no
            lines = lines[:i]
        if domain_no is None:
            if self.default_domain is None:
                raise DrillError("「ドメイン」の行とその名前が見つからない。--domain で番号を決めて取り込む")
            domain_no = self.catalog.by_no(self.default_domain).no

        # 全体の説明
        sections: list[tuple[str, str]] = []
        if self._OVERALL in lines:
            i = lines.index(self._OVERALL)
            sections = self._parse_sections(raw[i + 1: i + 1 + (len(lines) - i - 1)])
            lines = lines[:i]

        # 選択肢。「説明」の行の 1 行前が選択肢の文で、その前の行が「正解」なら正解
        expl_at = [i for i, l in enumerate(lines) if l == self._EXPL]
        if len(expl_at) < 2:
            raise DrillError("選択肢の「説明」の行が 2 つより少ない")
        starts = []
        for i in expl_at:
            j = self._prev_nonblank(lines, i - 1)
            if j is None:
                raise DrillError("「説明」の前に選択肢の文がない")
            k = self._prev_nonblank(lines, j - 1)
            # 「正解」のほか、正しく答えたときの「回答は正解です」も正解の印になる
            correct = k is not None and lines[k] in self._CORRECT_MARKS
            starts.append((k if correct else j, j, i, correct))

        options = []
        for n, (start, text_at, expl, correct) in enumerate(starts):
            end = starts[n + 1][0] if n + 1 < len(starts) else len(lines)
            # 選択肢のあいだに入る「回答は不正解です」などの表示は、説明に含めない
            body = "\n".join(l for l in lines[expl + 1:end] if not self._NOISE.match(l)).strip()
            options.append(Option(text=lines[text_at], correct=correct, explanation=self._paragraphs(body)))

        stem_lines = [l for l in lines[:starts[0][0]] if not self._NOISE.match(l)]
        stem = self._paragraphs("\n".join(stem_lines).strip())

        # id は保存のときに決める。ここでは問題番号だけを仮に入れる
        q = Question(id=str(number or ""), domain=domain_no, stem=stem, options=options, sections=sections)
        if not any(o.correct for o in options):
            raise DrillError("「正解」の印のついた選択肢がない")
        return q

    def _parse_sections(self, raw: list[str]) -> list[tuple[str, str]]:
        sections: list[tuple[str, list[str]]] = []
        for line in raw:
            m = self._HEADING.match(line.strip())
            if m:
                sections.append((m.group(1).strip(), []))
            else:
                if not sections:
                    sections.append(("全体解説", []))
                sections[-1][1].append(line.strip())
        return [(t, self._paragraphs("\n".join(b).strip())) for t, b in sections if "\n".join(b).strip()]

    @staticmethod
    def _prev_nonblank(lines: list[str], i: int) -> int | None:
        while i >= 0 and not lines[i]:
            i -= 1
        return i if i >= 0 else None

    @staticmethod
    def _paragraphs(text: str) -> str:
        """続く空行を 1 つにまとめる。"""
        return re.sub(r"\n{3,}", "\n\n", text)
