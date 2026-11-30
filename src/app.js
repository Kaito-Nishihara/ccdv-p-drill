/* 問題ドリルの動き。
   問題は <script id="drill-data"> に埋め込んだ JSON から読む。
   答えた記録は localStorage に演習ごとに残す。外の通信はしない */
(() => {
  'use strict';

  const ROUND_SIZE = 10;
  const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  // ===== 小さな道具 =====

  /** 要素を作る。attrs の on〜 はイベントにする */
  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'html') el.innerHTML = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  /** 文を段落に分け、URL をリンクにする。HTML は書き込ませない */
  function rich(text) {
    const frag = document.createDocumentFragment();
    for (const para of String(text || '').split(/\n{2,}/)) {
      const p = h('p');
      para.split('\n').forEach((line, i) => {
        if (i) p.append(h('br'));
        let last = 0;
        for (const m of line.matchAll(/https?:\/\/[^\s)）]+/g)) {
          p.append(line.slice(last, m.index));
          p.append(h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer' }, m[0]));
          last = m.index + m[0].length;
        }
        p.append(line.slice(last));
      });
      frag.append(p);
    }
    return frag;
  }

  /**
   * 補足は「〇〇は、…です。」の用語の説明が 1 行ずつ並ぶので、用語ごとに区切って見せる。
   * 1 つの段落に改行でつなぐと、どこまでが 1 つの用語か分かりにくいため。
   * 「参考:」の行や「は、」で分けられない行は、用語ではないので今までどおり文で出す
   */
  function glossary(text) {
    const frag = document.createDocumentFragment();
    const items = [];
    const rest = [];
    for (const line of String(text || '').split('\n').map((l) => l.trim()).filter(Boolean)) {
      const m = /^参考[:：]/.test(line) ? null : line.match(/^(.{1,40}?)(?:とは|は)、(.+)$/);
      if (m) items.push(h('div', { class: 'term' }, h('dt', {}, m[1]), h('dd', {}, m[2])));
      else rest.push(line);
    }
    if (items.length) frag.append(h('dl', { class: 'glossary' }, items));
    if (rest.length) frag.append(rich(rest.join('\n')));
    return frag;
  }

  /** 決まった種から、毎回同じ並びに混ぜる */
  function seededShuffle(items, seedText) {
    let seed = 0;
    for (const ch of seedText) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const a = items.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  const pct = (ok, n) => (n ? Math.round((ok / n) * 100) : 0);
  const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

  // ===== 記録 =====

  /** 演習ごとの記録を localStorage に読み書きする */
  class Store {
    constructor(key) {
      this.key = `drill:${key}`;
      this.state = this.load();
    }

    static empty() {
      return { answers: {}, settings: { shuffle: true, theme: '' }, resume: null, mock: null, seed: String(Date.now()) };
    }

    load() {
      try {
        const raw = localStorage.getItem(this.key);
        return raw ? { ...Store.empty(), ...JSON.parse(raw) } : Store.empty();
      } catch {
        return Store.empty();
      }
    }

    save() {
      try {
        localStorage.setItem(this.key, JSON.stringify(this.state));
      } catch {
        /* 保存できない環境では、開いているあいだだけ覚える */
      }
    }

    record(id, chosen, correct) {
      const a = this.state.answers[id] || { tries: 0, ok: 0 };
      a.tries += 1;
      if (correct) a.ok += 1;
      a.last = correct;
      a.chosen = chosen;
      a.at = Date.now();
      this.state.answers[id] = a;
      this.save();
    }

    answer(id) { return this.state.answers[id]; }

    reset() {
      const theme = this.state.settings.theme;
      this.state = Store.empty();
      this.state.settings.theme = theme;
      this.save();
    }
  }

  // ===== 問題の集まり =====

  class Bank {
    constructor(data) {
      this.exam = data.exam;
      this.set = data.set;
      this.domains = data.domains;
      this.questions = data.questions;
      this.byId = new Map(this.questions.map((q) => [q.id, q]));
    }

    domain(no) { return this.domains.find((d) => d.no === no); }
    ids() { return this.questions.map((q) => q.id); }
    inDomain(no) { return this.questions.filter((q) => q.domain === no).map((q) => q.id); }

    rounds() {
      const ids = this.ids();
      const out = [];
      for (let i = 0; i < ids.length; i += ROUND_SIZE) out.push(ids.slice(i, i + ROUND_SIZE));
      return out;
    }

    /** 選択肢の並び。設定で混ぜるときは、問題ごとに決まった並びにする */
    optionOrder(q, shuffle, seed) {
      const idx = q.options.map((_, i) => i);
      return shuffle ? seededShuffle(idx, `${seed}:${q.id}`) : idx;
    }

    isCorrect(q, chosen) {
      const right = q.options.map((o, i) => (o.correct ? i : -1)).filter((i) => i >= 0);
      return sameSet(right, chosen);
    }
  }

  // ===== 解く流れ =====

  /** 解く問題の並びと、いまの位置。練習と本番形式で振る舞いを分ける */
  class Session {
    constructor({ kind, label, ids, index = 0 }) {
      this.kind = kind; // 'practice' か 'mock'
      this.label = label;
      this.ids = ids;
      this.index = index;
    }

    get current() { return this.ids[this.index]; }
    get size() { return this.ids.length; }
    get isMock() { return this.kind === 'mock'; }
    hasPrev() { return this.index > 0; }
    hasNext() { return this.index < this.ids.length - 1; }
    move(step) { this.index = Math.min(Math.max(this.index + step, 0), this.ids.length - 1); }
  }

  /** 本番形式。答えは最後まで見せず、時間を数える */
  class MockExam {
    constructor(store, bank) {
      this.store = store;
      this.bank = bank;
    }

    get state() { return this.store.state.mock; }

    start() {
      const ids = seededShuffle(this.bank.ids(), String(Date.now()));
      const minutes = Math.ceil(ids.length * (this.bank.exam.minutesPerItem || 1.7));
      this.store.state.mock = { ids, picks: {}, startedAt: Date.now(), limitMs: minutes * 60000, done: false };
      this.store.save();
    }

    pick(id, chosen) {
      this.state.picks[id] = chosen;
      this.store.save();
    }

    remainingMs() {
      const m = this.state;
      return m ? m.startedAt + m.limitMs - Date.now() : 0;
    }

    finish() {
      const m = this.state;
      if (!m || m.done) return;
      m.done = true;
      m.finishedAt = Date.now();
      // 答えた問題は、ふだんの記録にも残す
      for (const id of m.ids) {
        const chosen = m.picks[id];
        if (chosen && chosen.length) this.store.record(id, chosen, this.bank.isCorrect(this.bank.byId.get(id), chosen));
      }
      this.store.save();
    }

    result() {
      const m = this.state;
      const rows = m.ids.map((id) => {
        const q = this.bank.byId.get(id);
        const chosen = m.picks[id] || [];
        return { q, chosen, ok: chosen.length > 0 && this.bank.isCorrect(q, chosen) };
      });
      return { rows, ok: rows.filter((r) => r.ok).length, total: rows.length };
    }
  }

  // ===== 画面 =====

  class App {
    constructor(data) {
      this.bank = new Bank(data);
      this.store = new Store(`${data.exam.code}:${data.set.key}`);
      this.mock = new MockExam(this.store, this.bank);
      this.session = null;
      // 練習で答えたあとの、いまの問題の選んだもの。答える前は null
      this.revealed = null;
      this.picks = [];
      this.timerId = null;

      this.$ = (id) => document.getElementById(id);
      this.stage = this.$('stage');
    }

    start() {
      document.title = `${this.bank.exam.title} ${this.bank.set.title}`;
      this.$('appTitle').textContent = `${this.bank.exam.title} ${this.bank.set.title}`;
      this.$('appSub').textContent = this.bank.exam.subtitle;
      this.applyTheme();
      this.bindChrome();
      // 本番形式の途中なら、そこへ戻る
      const m = this.mock.state;
      if (m && !m.done) this.openMock(false);
      else this.showHome();
    }

    // ----- 共通の部品 -----

    bindChrome() {
      // 本番形式の途中で戻っても、記録が残るので、次に開いたとき続きから再開できる
      this.$('homeBtn').addEventListener('click', () => this.showHome());
      this.$('sheetBtn').addEventListener('click', () => this.openSheet());
      this.$('sheetBg').addEventListener('click', () => this.closeSheet());
      this.$('themeBtn').addEventListener('click', () => this.toggleTheme());
      this.$('prevBtn').addEventListener('click', () => this.step(-1));
      this.$('nextBtn').addEventListener('click', () => this.onNext());
      document.addEventListener('keydown', (e) => this.onKey(e));
    }

    applyTheme() {
      const t = this.store.state.settings.theme;
      if (t) document.documentElement.setAttribute('data-theme', t);
      else document.documentElement.removeAttribute('data-theme');
    }

    toggleTheme() {
      const now = this.store.state.settings.theme
        || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      this.store.state.settings.theme = now === 'dark' ? 'light' : 'dark';
      this.store.save();
      this.applyTheme();
    }

    setBar(ratio) { this.$('barFill').style.width = `${Math.round(ratio * 100)}%`; }

    render(...nodes) {
      this.stage.replaceChildren(...nodes);
      window.scrollTo({ top: 0 });
    }

    // ----- はじめの画面 -----

    stats(ids) {
      let done = 0;
      let ok = 0;
      for (const id of ids) {
        const a = this.store.answer(id);
        if (a) { done += 1; if (a.last) ok += 1; }
      }
      return { done, ok, total: ids.length };
    }

    wrongIds() { return this.bank.ids().filter((id) => this.store.answer(id)?.last === false); }

    showHome() {
      this.stopTimer();
      this.session = null;
      this.$('nav').hidden = true;
      this.$('timer').hidden = true;
      const all = this.stats(this.bank.ids());
      this.setBar(all.total ? all.done / all.total : 0);

      const { set } = this.bank;
      const loaded = this.bank.questions.length;
      const resume = this.store.state.resume;
      const wrong = this.wrongIds();
      const m = this.mock.state;

      const hero = h('section', { class: 'panel hero' },
        h('h2', {}, set.title),
        set.description && h('p', { class: 'lead' }, set.description),
        loaded < set.total && h('p', { class: 'muted' }, `いま入っているのは ${set.total} 問のうち ${loaded} 問。`),
        h('div', { class: 'stats-row' },
          h('div', { class: 'stat' }, h('b', {}, `${all.done}/${all.total}`), h('span', {}, '答えた問題')),
          h('div', { class: 'stat' }, h('b', {}, `${pct(all.ok, all.done)}%`), h('span', {}, '正答率(最後の回答)')),
          h('div', { class: 'stat' }, h('b', {}, String(wrong.length)), h('span', {}, '間違えたまま'))),
      );

      const modes = h('section', { class: 'panel' },
        h('h2', {}, '解き方'),
        h('div', { class: 'tiles' },
          this.tile('全問を通しで解く', resume ? `続きから(${resume.index + 1} 問目)` : '1 問目から順に解く',
            () => this.openPractice('全問', this.bank.ids(), resume ? resume.index : 0, true)),
          this.tile('間違えた問題だけ', wrong.length ? `${wrong.length} 問を解き直す` : '間違えた問題はまだない',
            () => this.openPractice('間違えた問題', wrong, 0), !wrong.length),
          this.tile('本番形式で解く',
            m && !m.done ? '途中から再開する'
              : `全 ${loaded} 問を混ぜて出す。制限 ${Math.ceil(loaded * (this.bank.exam.minutesPerItem || 1.7))} 分、答えは最後に`,
            () => this.openMock(!(m && !m.done)), !loaded),
          m && m.done && this.tile('前回の本番形式の結果', '採点と見直し', () => this.showMockResult()),
        ),
        resume && h('p', { class: 'muted', style: 'margin-top:10px' },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => this.openPractice('全問', this.bank.ids(), 0, true) }, '最初から解く')),
      );

      const rounds = this.bank.rounds();
      const roundPanel = h('section', { class: 'panel' },
        h('h2', {}, `${ROUND_SIZE} 問ずつの周回`),
        h('div', { class: 'rounds' },
          rounds.map((ids, i) => {
            const s = this.stats(ids);
            const from = i * ROUND_SIZE + 1;
            return h('button', { class: 'btn round', type: 'button', onclick: () => this.openPractice(`${from}〜${from + ids.length - 1} 問`, ids, 0) },
              `${from}〜${from + ids.length - 1}`,
              h('small', {}, s.done ? `${s.ok}/${ids.length} 正解` : 'まだ'));
          })),
      );

      const domainPanel = h('section', { class: 'panel' },
        h('h2', {}, '分野へ移動'),
        h('div', { class: 'domain-list' }, this.domainRows((no, ids) => this.openPractice(`Domain ${no}`, ids, 0))),
      );

      const keys = h('p', { class: 'keys' },
        'キー操作: ', h('kbd', {}, '1'), '〜', h('kbd', {}, '4'), ' で選ぶ、',
        h('kbd', {}, 'Enter'), ' で答える・次へ、', h('kbd', {}, '←'), h('kbd', {}, '→'), ' で前後へ');

      this.render(hero, modes, roundPanel, domainPanel, keys);
    }

    tile(title, sub, onclick, disabled = false) {
      return h('button', { class: 'tile', type: 'button', onclick, disabled }, h('b', {}, title), h('span', {}, sub));
    }

    domainRows(onclick) {
      return this.bank.domains.map((d) => {
        const ids = this.bank.inDomain(d.no);
        const s = this.stats(ids);
        return h('button', { class: 'domain-row', type: 'button', disabled: !ids.length, onclick: () => onclick(d.no, ids) },
          h('span', { class: 'name' }, `D${d.no} ${d.name}`),
          h('span', { class: 'num' }, `${ids.length} 問 · 配点 ${d.weight}%`, h('br'), s.done ? `正答 ${pct(s.ok, s.done)}%` : '—'),
          h('span', { class: 'meter' }, h('i', { style: `width:${pct(s.ok, ids.length)}%` })));
      });
    }

    // ----- 練習 -----

    openPractice(label, ids, index = 0, resumable = false) {
      if (!ids.length) return;
      this.stopTimer();
      this.$('timer').hidden = true;
      this.session = new Session({ kind: 'practice', label, ids, index });
      this.session.resumable = resumable;
      this.showQuestion();
    }

    step(delta) {
      if (!this.session) return;
      if ((delta < 0 && !this.session.hasPrev()) || (delta > 0 && !this.session.hasNext())) return;
      this.session.move(delta);
      this.showQuestion();
    }

    onNext() {
      if (!this.session) return;
      if (this.session.hasNext()) return this.step(1);
      if (this.session.isMock) return this.confirmFinishMock();
      this.showHome();
    }

    showQuestion() {
      const s = this.session;
      const q = this.bank.byId.get(s.current);
      if (s.resumable) {
        this.store.state.resume = { index: s.index };
        this.store.save();
      }
      const saved = s.isMock ? null : this.store.answer(q.id);
      // 練習では、前に答えた問題を開き直したときも、まず解き直せるようにする
      this.revealed = null;
      this.picks = s.isMock ? (this.mock.state.picks[q.id] || []).slice() : [];

      this.order = this.bank.optionOrder(q, this.store.state.settings.shuffle, this.store.state.seed);
      this.setBar((s.index + 1) / s.size);
      this.$('nav').hidden = false;
      this.$('pos').textContent = `${s.label} · ${s.index + 1} / ${s.size}`;
      this.$('prevBtn').disabled = !s.hasPrev();
      this.$('nextBtn').textContent = s.hasNext() ? '次へ →' : (s.isMock ? '採点する' : 'おわる');

      const d = this.bank.domain(q.domain);
      const meta = h('div', { class: 'q-meta' },
        h('span', { class: 'chip' }, `D${d.no} ${d.name}`),
        h('span', { class: 'chip plain' }, `問題 ${Number(q.id.replace(/\D/g, ''))}`),
        saved && h('span', { class: `chip ${saved.last ? 'ok' : 'ng'}` }, saved.last ? '前回 ○' : '前回 ×'));

      const paras = q.stem.split(/\n{2,}/);
      const stem = h('div', { class: 'stem' },
        paras.map((p, i) => h('p', { class: i === paras.length - 1 ? 'ask' : '' }, p)));

      this.qPanel = h('section', { class: 'panel' }, meta, stem,
        q.select > 1 && h('p', { class: 'select-hint' }, `${q.select} つ選ぶ`),
        this.optionList(q),
        this.answerBar(q));
      this.explainPanel = h('div');
      this.render(this.qPanel, this.explainPanel);
      this.stage.focus({ preventScroll: true });
    }

    optionList(q) {
      this.optEls = this.order.map((i, pos) => {
        const o = q.options[i];
        const el = h('button', { class: 'opt', type: 'button', onclick: () => this.toggle(q, i) },
          h('span', { class: 'key' }, LETTERS[pos]),
          h('span', { class: 'txt' }, o.text));
        el.dataset.index = i;
        return el;
      });
      this.refreshOptions(q);
      return h('div', { class: 'opts' }, this.optEls);
    }

    answerBar(q) {
      // 複数を選ぶ問題だけ、答えるボタンを出す。本番形式では選ぶだけ
      if (this.session.isMock || q.select <= 1) return null;
      this.submitBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => this.reveal(q) }, '答える');
      this.submitBtn.disabled = this.picks.length !== q.select;
      return h('div', { class: 'answer-bar' }, this.submitBtn);
    }

    toggle(q, i) {
      if (this.revealed) return;
      if (q.select <= 1) this.picks = [i];
      else if (this.picks.includes(i)) this.picks = this.picks.filter((x) => x !== i);
      else if (this.picks.length < q.select) this.picks = [...this.picks, i];

      if (this.session.isMock) {
        this.mock.pick(q.id, this.picks);
        this.refreshOptions(q);
        return;
      }
      if (q.select <= 1) return this.reveal(q);
      this.refreshOptions(q);
      if (this.submitBtn) this.submitBtn.disabled = this.picks.length !== q.select;
    }

    refreshOptions(q) {
      for (const el of this.optEls) {
        const i = Number(el.dataset.index);
        const o = q.options[i];
        el.classList.toggle('picked', this.picks.includes(i) && !this.revealed);
        el.classList.toggle('is-ok', !!this.revealed && o.correct);
        el.classList.toggle('is-ng', !!this.revealed && !o.correct && this.revealed.includes(i));
        el.disabled = !!this.revealed;
        el.querySelector('.why')?.remove();
        if (this.revealed) {
          const tag = o.correct ? '○ 正解' : (this.revealed.includes(i) ? '× あなたの答え' : '×');
          el.append(h('span', { class: 'why' }, h('span', { class: 'tag' }, tag), o.why));
        }
      }
    }

    reveal(q) {
      const chosen = this.picks.slice();
      const ok = this.bank.isCorrect(q, chosen);
      this.store.record(q.id, chosen, ok);
      this.revealed = chosen;
      this.refreshOptions(q);
      if (this.submitBtn) this.submitBtn.closest('.answer-bar').remove();
      this.qPanel.insertBefore(
        h('p', { class: `verdict ${ok ? 'ok' : 'ng'}` }, ok ? '○ 正解' : '× 不正解'),
        this.qPanel.querySelector('.opts'));
      this.explainPanel.replaceChildren(this.explanation(q));
    }

    explanation(q) {
      if (!q.sections.length) return h('div');
      return h('section', { class: 'panel explain' },
        q.sections.map((s) => [h('h3', {}, s.title),
          s.title === '補足' ? glossary(s.body) : rich(s.body)]));
    }

    // ----- 本番形式 -----

    openMock(fresh) {
      if (fresh) this.mock.start();
      const m = this.mock.state;
      this.session = new Session({ kind: 'mock', label: '本番形式', ids: m.ids, index: 0 });
      this.startTimer();
      this.showQuestion();
    }

    startTimer() {
      this.stopTimer();
      const el = this.$('timer');
      el.hidden = false;
      const tick = () => {
        const ms = this.mock.remainingMs();
        if (ms <= 0) {
          this.stopTimer();
          this.mock.finish();
          this.showMockResult(true);
          return;
        }
        const sec = Math.floor(ms / 1000);
        el.textContent = `残り ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
        el.classList.toggle('low', sec < 300);
      };
      tick();
      this.timerId = setInterval(tick, 1000);
    }

    stopTimer() {
      if (this.timerId) clearInterval(this.timerId);
      this.timerId = null;
    }

    confirmFinishMock() {
      const m = this.mock.state;
      const left = m.ids.filter((id) => !(m.picks[id] && m.picks[id].length)).length;
      // ブラウザの確認の窓は使わず、画面の中で確かめる
      this.render(h('section', { class: 'panel' },
        h('h2', {}, '採点しますか'),
        h('p', {}, left ? `まだ答えていない問題が ${left} 問ある。` : 'すべての問題に答えた。'),
        h('div', { class: 'tiles' },
          this.tile('採点する', '答えと解説を見られるようになる', () => { this.mock.finish(); this.showMockResult(); }),
          this.tile('問題に戻る', '1 問目から見直す', () => { this.session.index = 0; this.showQuestion(); }))));
      this.$('nav').hidden = true;
    }

    showMockResult(timeUp = false) {
      this.stopTimer();
      this.$('timer').hidden = true;
      this.$('nav').hidden = true;
      this.session = null;
      const r = this.mock.result();
      this.setBar(1);
      const byDomain = this.bank.domains.map((d) => {
        const rows = r.rows.filter((x) => x.q.domain === d.no);
        return { d, n: rows.length, ok: rows.filter((x) => x.ok).length };
      }).filter((x) => x.n);

      this.render(
        h('section', { class: 'panel' },
          h('h2', {}, timeUp ? '時間切れ。採点した' : '本番形式の結果'),
          h('div', { class: 'score' }, `${pct(r.ok, r.total)}%`, h('small', {}, `${r.ok} / ${r.total} 問`)),
          h('p', { class: 'muted' }, '本番の合否は換算点(720 / 1,000)で決まる。ここでは正答率だけを出す。')),
        h('section', { class: 'panel' },
          h('h2', {}, '分野別の成績'),
          h('div', { class: 'domain-list' }, byDomain.map(({ d, n, ok }) =>
            h('div', { class: 'domain-row' },
              h('span', { class: 'name' }, `D${d.no} ${d.name}`),
              h('span', { class: 'num' }, `${ok} / ${n}`),
              h('span', { class: 'meter' }, h('i', { style: `width:${pct(ok, n)}%` })))))),
        h('section', { class: 'panel' },
          h('h2', {}, '見直し'),
          h('p', { class: 'lead' }, '問題を押すと、練習として解き直せる。'),
          h('div', { class: 'review' }, r.rows.map((x, i) =>
            h('button', { class: 'review-row', type: 'button',
              onclick: () => this.openPractice('見直し', r.rows.map((y) => y.q.id), i) },
            h('span', { class: `mark ${x.ok ? 'ok' : 'ng'}` }, x.ok ? '○' : '×'),
            h('span', { class: 'text' }, x.q.stem.split('\n')[0]),
            h('span', { class: 'muted' }, `D${x.q.domain}`))))),
        h('p', {}, h('button', { class: 'btn', type: 'button', onclick: () => this.showHome() }, 'はじめの画面へ')),
      );
    }

    // ----- 成績と設定 -----

    openSheet() {
      const st = this.store.state.settings;
      const body = this.$('sheetBody');
      body.replaceChildren(
        h('div', { class: 'sheet-head' }, h('h2', {}, '成績・設定'),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => this.closeSheet() }, '閉じる')),
        h('h3', {}, '分野別の成績'),
        h('div', { class: 'domain-list' }, this.domainRows((no, ids) => { this.closeSheet(); this.openPractice(`Domain ${no}`, ids, 0); })),
        h('h3', {}, '設定'),
        h('label', { class: 'setting' }, '選択肢の順番を混ぜる',
          h('input', { type: 'checkbox', checked: st.shuffle, onchange: (e) => { st.shuffle = e.target.checked; this.store.save(); } })),
        h('div', { class: 'setting' }, '記録を消して最初からやり直す',
          h('button', { class: 'btn danger', type: 'button', onclick: (e) => this.confirmReset(e.target) }, '消す')),
        h('p', { class: 'muted' }, '記録はこのブラウザの中にだけ残る。'),
      );
      this.$('sheet').hidden = false;
      this.$('sheetBg').hidden = false;
    }

    confirmReset(btn) {
      // 押し間違いを防ぐため、2 回押したときだけ消す
      if (btn.dataset.armed) {
        this.store.reset();
        this.closeSheet();
        this.showHome();
        return;
      }
      btn.dataset.armed = '1';
      btn.textContent = 'もう一度押すと消える';
    }

    closeSheet() {
      this.$('sheet').hidden = true;
      this.$('sheetBg').hidden = true;
    }

    // ----- キー操作 -----

    onKey(e) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'Escape') return this.closeSheet();
      if (!this.$('sheet').hidden || !this.session) return;
      const q = this.bank.byId.get(this.session.current);
      if (/^[1-9]$/.test(e.key)) {
        const pos = Number(e.key) - 1;
        if (pos < this.order.length) this.toggle(q, this.order[pos]);
      } else if (e.key === 'ArrowLeft') {
        this.step(-1);
      } else if (e.key === 'ArrowRight') {
        this.step(1);
      } else if (e.key === 'Enter' && e.target === this.stage) {
        if (!this.session.isMock && !this.revealed && q.select > 1 && this.picks.length === q.select) this.reveal(q);
        else this.onNext();
      } else {
        return;
      }
      e.preventDefault();
    }
  }

  const data = JSON.parse(document.getElementById('drill-data').textContent);
  new App(data).start();
})();
