/* ============================================================
   САПЁР 2.0 — движок
   Чистая логика: RNG, генерация поля, решатель, состояние игры.
   Не зависит от DOM — можно тестировать отдельно.
   ============================================================ */
(function (global) {
  'use strict';

  /* ---------------- ГСЧ ---------------- */

  /** mulberry32 — быстрый детерминированный ГСЧ. */
  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  class RNG {
    constructor(seed) {
      this._next = mulberry32((seed >>> 0) || 1);
    }
    next() { return this._next(); }
    int(n) { return Math.floor(this._next() * n); }
    pick(arr) { return arr[this.int(arr.length)]; }
    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = this.int(i + 1);
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      }
      return arr;
    }
  }

  /* ---------------- поле ---------------- */

  const DIRS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

  function buildNeighbors(w, h) {
    const n = w * h;
    const res = new Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const list = [];
        for (let d = 0; d < DIRS.length; d++) {
          const nx = x + DIRS[d][0];
          const ny = y + DIRS[d][1];
          if (nx >= 0 && nx < w && ny >= 0 && ny < h) list.push(ny * w + nx);
        }
        res[y * w + x] = list;
      }
    }
    return res;
  }

  function createBoard(w, h, mines, rng) {
    const n = w * h;
    return {
      w, h, n,
      mines,
      rng,
      neigh: buildNeighbors(w, h),
      mine: new Uint8Array(n),
      num: new Int8Array(n),
      opened: new Uint8Array(n),
      flags: new Uint8Array(n),
    };
  }

  /** Расставляет мины, исключая клетку первого клика и её соседей. */
  function placeMines(board, first, rng) {
    const { n, mines, neigh } = board;
    const forbidden = new Uint8Array(n);
    forbidden[first] = 1;
    for (let k = 0; k < neigh[first].length; k++) forbidden[neigh[first][k]] = 1;

    const pool = [];
    for (let i = 0; i < n; i++) if (!forbidden[i]) pool.push(i);

    const count = Math.min(mines, pool.length);
    for (let i = 0; i < count; i++) {
      const j = i + rng.int(pool.length - i);
      const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
    }
    for (let i = 0; i < count; i++) board.mine[pool[i]] = 1;
    board.mines = count;

    for (let i = 0; i < n; i++) {
      if (board.mine[i]) { board.num[i] = -1; continue; }
      let c = 0;
      const nb = neigh[i];
      for (let k = 0; k < nb.length; k++) if (board.mine[nb[k]]) c++;
      board.num[i] = c;
    }
  }

  /**
   * Открывает клетку с распространением «пустых» зон.
   * Пишет в переданный массив opened (нужно и игре, и решателю).
   * @returns {number} сколько клеток открылось
   */
  function revealFlood(board, opened, start) {
    const { neigh, num, mine } = board;
    const stack = [start];
    let count = 0;
    while (stack.length) {
      const i = stack.pop();
      if (opened[i] || mine[i]) continue;
      opened[i] = 1;
      count++;
      if (num[i] === 0) {
        const nb = neigh[i];
        for (let k = 0; k < nb.length; k++) {
          const j = nb[k];
          if (!opened[j] && !mine[j]) stack.push(j);
        }
      }
    }
    return count;
  }

  /* ---------------- решатель ---------------- */

  /**
   * Пытается дорешать позицию чистой логикой:
   *  1) базовые правила (все мины найдены / все клетки — мины);
   *  2) глобальный счётчик мин;
   *  3) правило подмножеств (A ⊂ B).
   * Возвращает { ok, opened, flags }.
   */
  function solveBoard(board, openedInit) {
    const { n, num, mine, mines, neigh } = board;
    const opened = Uint8Array.from(openedInit);
    const flags = new Uint8Array(n);
    let flagCount = 0;
    let changed = true;
    let guard = 0;

    while (changed && guard++ < n * 6) {
      changed = false;
      const cons = [];

      for (let i = 0; i < n; i++) {
        if (!opened[i] || mine[i]) continue;
        const nb = neigh[i];
        let rem = num[i];
        let hidden = null;

        for (let k = 0; k < nb.length; k++) {
          const j = nb[k];
          if (opened[j]) continue;
          if (flags[j]) { rem--; continue; }
          if (!hidden) hidden = [];
          hidden.push(j);
        }

        if (rem < 0) return { ok: false, opened, flags };
        if (!hidden) continue;

        if (rem === 0) {
          for (let k = 0; k < hidden.length; k++) revealFlood(board, opened, hidden[k]);
          changed = true;
        } else if (rem === hidden.length) {
          for (let k = 0; k < hidden.length; k++) {
            const j = hidden[k];
            if (!flags[j]) { flags[j] = 1; flagCount++; }
          }
          changed = true;
        } else {
          cons.push({ hidden, rem, set: new Set(hidden) });
        }
      }

      if (changed) continue;

      /* глобальный счётчик */
      let hiddenAll = null;
      for (let i = 0; i < n; i++) {
        if (!opened[i] && !flags[i]) {
          if (!hiddenAll) hiddenAll = [];
          hiddenAll.push(i);
        }
      }
      if (!hiddenAll) break;

      const remGlobal = mines - flagCount;
      if (remGlobal < 0 || remGlobal > hiddenAll.length) return { ok: false, opened, flags };
      if (remGlobal === 0) {
        for (let k = 0; k < hiddenAll.length; k++) revealFlood(board, opened, hiddenAll[k]);
        changed = true;
        continue;
      }
      if (remGlobal === hiddenAll.length) {
        for (let k = 0; k < hiddenAll.length; k++) {
          const j = hiddenAll[k];
          if (!flags[j]) { flags[j] = 1; flagCount++; }
        }
        changed = true;
        continue;
      }

      /* правило подмножеств */
      outer:
      for (let a = 0; a < cons.length; a++) {
        const A = cons[a];
        for (let b = 0; b < cons.length; b++) {
          if (a === b) continue;
          const B = cons[b];
          if (A.hidden.length >= B.hidden.length) continue;

          let isSubset = true;
          for (let k = 0; k < A.hidden.length; k++) {
            if (!B.set.has(A.hidden[k])) { isSubset = false; break; }
          }
          if (!isSubset) continue;

          const diff = B.hidden.length - A.hidden.length;
          const dr = B.rem - A.rem;

          if (dr === 0) {
            for (let k = 0; k < B.hidden.length; k++) {
              const x = B.hidden[k];
              if (!A.set.has(x)) revealFlood(board, opened, x);
            }
            changed = true;
            break outer;
          } else if (dr === diff) {
            for (let k = 0; k < B.hidden.length; k++) {
              const x = B.hidden[k];
              if (!A.set.has(x) && !flags[x]) { flags[x] = 1; flagCount++; }
            }
            changed = true;
            break outer;
          }
        }
      }
    }

    for (let i = 0; i < n; i++) {
      if (!mine[i] && !opened[i]) return { ok: false, opened, flags };
    }
    return { ok: true, opened, flags };
  }

  /* ---------------- генерация ---------------- */

  function safeFrontier(board, opened) {
    const { n, neigh, mine } = board;
    const seen = new Uint8Array(n);
    const res = [];
    for (let i = 0; i < n; i++) {
      if (!opened[i] || mine[i]) continue;
      const nb = neigh[i];
      for (let k = 0; k < nb.length; k++) {
        const j = nb[k];
        if (!opened[j] && !mine[j] && !seen[j]) {
          seen[j] = 1;
          res.push(j);
        }
      }
    }
    return res;
  }

  function chooseStart(w, h, seed) {
    return new RNG((seed ^ 0xA5A5A5A5) >>> 0).int(w * h);
  }

  /**
   * Генерирует поле.
   * @param {object} o {w,h,mines,first,seed,noGuess}
   * @returns {{board, opened, solvable, extra}}
   */
  function generate(o) {
    const w = o.w, h = o.h, noGuess = !!o.noGuess;
    const seed = (o.seed >>> 0) || 1;
    const rng = new RNG(seed);
    const first = (o.first == null) ? chooseStart(w, h, seed) : o.first;

    const board = createBoard(w, h, o.mines, rng);
    placeMines(board, first, rng);

    const opened = new Uint8Array(board.n);
    revealFlood(board, opened, first);

    if (!noGuess) {
      return { board, opened, solvable: true, extra: 0, first };
    }

    let res = solveBoard(board, opened);
    if (res.ok) return { board, opened, solvable: true, extra: 0, first };

    /*
     * Поле не решается «в лоб». Расширяем стартовый разрез, пока логика
     * не начнёт справляться сама. Игроку этот разрез показывается сразу —
     * поэтому угадывать ему не придётся.
     */
    const safeTotal = board.n - board.mines;
    const cap = Math.max(6, Math.floor(safeTotal * 0.45));
    let extra = 0;

    while (extra < cap) {
      const front = safeFrontier(board, opened);
      if (!front.length) break;
      revealFlood(board, opened, front[rng.int(front.length)]);
      extra++;
      if (extra % 2 === 0) {
        res = solveBoard(board, opened);
        if (res.ok) return { board, opened, solvable: true, extra, first };
      }
    }

    res = solveBoard(board, opened);
    return { board, opened, solvable: res.ok, extra, first };
  }

  /* ---------------- игра ---------------- */

  class Game {
    constructor(opts) {
      this.w = opts.w;
      this.h = opts.h;
      this.mines = opts.mines;
      this.seed = (opts.seed == null ? (Math.random() * 4294967296) : opts.seed) >>> 0;
      this.noGuess = !!opts.noGuess;
      this.autoflag = !!opts.autoflag;

      this.board = null;
      this.state = 'idle';       // idle | ready | playing | won | lost
      this.startedAt = null;
      this.finishedAt = null;
      this.solvable = true;
      this.generationMs = 0;
      this.firstIndex = null;
      this.extraOpen = 0;
    }

    /** Создаёт поле заранее (для ежедневного режима и экспедиции). */
    prepare(firstIndex = null) {
      const t0 = now();
      const gen = generate({
        w: this.w, h: this.h, mines: this.mines,
        first: firstIndex, seed: this.seed, noGuess: this.noGuess,
      });
      this.board = gen.board;
      this.board.opened.set(gen.opened);
      this.firstIndex = gen.first;
      this.solvable = gen.solvable;
      this.extraOpen = gen.extra;
      this.generationMs = now() - t0;
      this.state = 'ready';
      return this;
    }

    begin() {
      if (this.state === 'ready') {
        this.state = 'playing';
        this.startedAt = now();
      }
    }

    elapsed() {
      if (this.startedAt == null) return 0;
      const end = this.finishedAt == null ? now() : this.finishedAt;
      return Math.max(0, (end - this.startedAt) / 1000);
    }

    isOver() { return this.state === 'won' || this.state === 'lost'; }

    /** Открыть клетку / сделать chord. */
    open(i) {
      if (this.isOver()) return { type: 'noop' };

      if (!this.board) {
        this.prepare(i);
      }
      this.begin();

      const b = this.board;
      if (b.opened[i]) return this.chord(i);
      if (b.flags[i]) return { type: 'noop' };

      if (b.mine[i]) {
        b.opened[i] = 1;
        this._lose();
        return { type: 'boom', index: i };
      }

      const count = revealFlood(b, b.opened, i);
      if (this.autoflag) this.autoFlag();

      if (this._checkWin()) {
        this._win();
        return { type: 'win', count };
      }
      return { type: 'reveal', count };
    }

    /** Поставить / снять флажок. */
    flag(i) {
      if (this.isOver() || !this.board) return { type: this.board ? 'noop' : 'needstart' };
      this.begin();
      const b = this.board;
      if (b.opened[i]) return { type: 'noop' };
      b.flags[i] = b.flags[i] ? 0 : 1;
      return { type: b.flags[i] ? 'flag' : 'unflag' };
    }

    /** Открыть соседей у числа, если флажков ровно столько, сколько мин. */
    chord(i) {
      const b = this.board;
      if (!b || !b.opened[i] || b.num[i] <= 0) return { type: 'noop' };

      let flags = 0;
      const hidden = [];
      const nb = b.neigh[i];
      for (let k = 0; k < nb.length; k++) {
        const j = nb[k];
        if (b.flags[j]) flags++;
        else if (!b.opened[j]) hidden.push(j);
      }

      if (flags !== b.num[i] || hidden.length === 0) return { type: 'noop' };

      let boom = -1;
      for (let k = 0; k < hidden.length; k++) {
        const j = hidden[k];
        if (b.mine[j]) boom = j;
        else revealFlood(b, b.opened, j);
      }

      if (boom >= 0) {
        b.opened[boom] = 1;
        this._lose();
        return { type: 'boom', index: boom };
      }

      if (this.autoflag) this.autoFlag();

      if (this._checkWin()) {
        this._win();
        return { type: 'win' };
      }
      return { type: 'reveal' };
    }

    /** Пассивный перк: сама ставит флажки там, где они очевидны. */
    autoFlag() {
      const b = this.board;
      if (!b) return 0;
      let total = 0;
      let changed = true;
      let guard = 0;

      while (changed && guard++ < 60) {
        changed = false;
        for (let i = 0; i < b.n; i++) {
          if (!b.opened[i] || b.mine[i] || b.num[i] <= 0) continue;
          let flags = 0;
          const hidden = [];
          const nb = b.neigh[i];
          for (let k = 0; k < nb.length; k++) {
            const j = nb[k];
            if (b.flags[j]) flags++;
            else if (!b.opened[j]) hidden.push(j);
          }
          if (hidden.length && flags === b.num[i]) {
            for (let k = 0; k < hidden.length; k++) {
              const j = hidden[k];
              if (!b.flags[j]) { b.flags[j] = 1; total++; changed = true; }
            }
          }
        }
      }
      return total;
    }

    /** Безопасная клетка для подсказки (или -1). */
    findSafeHint() {
      const b = this.board;
      if (!b || this.isOver()) return -1;

      const res = solveBoard(b, b.opened);
      for (let i = 0; i < b.n; i++) {
        if (!b.opened[i] && !b.flags[i] && !b.mine[i] && res.opened[i]) return i;
      }
      for (let i = 0; i < b.n; i++) {
        if (!b.opened[i] && !b.flags[i] && res.opened[i] && !b.mine[i]) return i;
      }

      const pool = [];
      for (let i = 0; i < b.n; i++) {
        if (!b.opened[i] && !b.flags[i] && !b.mine[i]) pool.push(i);
      }
      return pool.length ? pool[Math.floor(Math.random() * pool.length)] : -1;
    }

    flagCount() {
      const b = this.board;
      if (!b) return 0;
      let c = 0;
      for (let i = 0; i < b.n; i++) if (b.flags[i]) c++;
      return c;
    }

    remainingMines() {
      return (this.board ? this.board.mines : this.mines) - this.flagCount();
    }

    _checkWin() {
      const b = this.board;
      for (let i = 0; i < b.n; i++) {
        if (!b.mine[i] && !b.opened[i]) return false;
      }
      return true;
    }

    _win() {
      const b = this.board;
      for (let i = 0; i < b.n; i++) if (b.mine[i]) b.flags[i] = 1;
      this.state = 'won';
      this.finishedAt = now();
    }

    _lose() {
      this.state = 'lost';
      this.finishedAt = now();
    }
  }

  function now() {
    return (typeof performance !== 'undefined' ? performance.now() : Date.now());
  }

  global.MS = {
    DIRS,
    RNG,
    hashString,
    Game,
    generate,
    solveBoard,
    chooseStart,
    revealFlood,
  };
})(typeof window !== 'undefined' ? window : globalThis);
