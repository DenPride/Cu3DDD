/* ============================================================
   САПЁР 2.0 — интерфейс и режимы
   ============================================================ */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const PRESETS = {
    beginner: { w: 9, h: 9, mines: 10, label: 'Новичок' },
    intermediate: { w: 16, h: 16, mines: 40, label: 'Любитель' },
    expert: { w: 30, h: 16, mines: 99, label: 'Профи' },
  };

  const RUN_LEVELS = [
    { w: 9, h: 9, mines: 10, label: 'Разминка' },
    { w: 12, h: 10, mines: 16, label: 'Патруль' },
    { w: 16, h: 16, mines: 30, label: 'Глубина' },
    { w: 16, h: 16, mines: 40, label: 'Красная зона' },
    { w: 30, h: 16, mines: 60, label: 'Ядро' },
  ];

  const PERKS = [
    { id: 'life', icon: '❤️', title: 'Запасная жизнь', desc: 'Ещё одна попытка. Максимум 5 жизней.' },
    { id: 'hint', icon: '💡', title: 'Разведка', desc: '+3 подсказки безопасной клетки.' },
    { id: 'autoflag', icon: '🚩', title: 'Автофлаги', desc: 'Очевидные мины отмечаются сами.' },
    { id: 'bonus', icon: '💎', title: 'Эксперт', desc: '+30% к очкам за все следующие уровни.' },
  ];

  /* ---------------- хранилище ---------------- */

  const store = {
    get(key, def) {
      try {
        const raw = localStorage.getItem('ms2:' + key);
        return raw == null ? def : JSON.parse(raw);
      } catch (e) { return def; }
    },
    set(key, val) {
      try { localStorage.setItem('ms2:' + key, JSON.stringify(val)); } catch (e) { /* ignore */ }
    },
  };

  /* ---------------- состояние ---------------- */

  const state = {
    mode: 'classic',
    difficulty: store.get('difficulty', 'beginner'),
    noGuess: store.get('noGuess', true),
    sound: store.get('sound', true),
    best: store.get('best', {}),
    dailyResults: store.get('dailyResults', {}),
    runBest: store.get('runBest', 0),

    game: null,
    run: null,
    daily: null,

    cellEls: [],
    hintIndex: -1,
    hintTimer: null,
    timerId: null,
    handled: false,
    busy: false,
    flagMode: false,
    longFired: false,
    pressTimer: null,
    isTouch: window.matchMedia('(pointer: coarse)').matches,
  };

  /* ---------------- DOM ---------------- */

  const boardEl = $('#board');
  const boardOverlay = $('#boardOverlay');
  const modalRoot = $('#modalRoot');
  const mineCounterEl = $('#mineCounter');
  const timerEl = $('#timer');
  const modeInfoEl = $('#modeInfo');
  const statusEl = $('#status');
  const statsLineEl = $('#statsLine');
  const perkLineEl = $('#perkLine');
  const diffBar = $('#diffBar');
  const noGuessWrap = $('#noGuessWrap');
  const noGuessInput = $('#noGuess');
  const restartBtn = $('#restartBtn');
  const hintBtn = $('#hintBtn');
  const hintCountEl = $('#hintCount');
  const flagModeBtn = $('#flagModeBtn');
  const soundBtn = $('#soundBtn');

  /* ---------------- утилиты ---------------- */

  const pad3 = (n) => {
    const v = Math.trunc(n);
    if (v < 0) return '-' + String(Math.abs(v)).padStart(2, '0');
    return String(v).padStart(3, '0');
  };

  const clock = (sec) => {
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };

  const rupees = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  const nextPaint = () => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });

  function dateKey(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function dateRu(d = new Date()) {
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  function randomSeed() {
    return (Math.random() * 4294967296) >>> 0;
  }

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  /* ---------------- звук ---------------- */

  const Sound = {
    ctx: null,
    on: true,
    init() {
      if (this.ctx) return;
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      try { this.ctx = new Ctx(); } catch (e) { this.ctx = null; }
    },
    resume() {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    },
    tone(freq, dur = 0.05, type = 'sine', gain = 0.02, delay = 0) {
      if (!this.on || !this.ctx) return;
      const t0 = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g).connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    },
    open() { this.tone(520 + Math.random() * 80, 0.035, 'triangle', 0.016); },
    flag(on) { this.tone(on ? 760 : 480, 0.055, 'square', 0.012); },
    hint() {
      this.tone(880, 0.08, 'sine', 0.02);
      this.tone(1320, 0.1, 'sine', 0.014, 0.07);
    },
    boom() {
      if (!this.on || !this.ctx) return;
      const dur = 0.45;
      const buffer = this.ctx.createBuffer(1, this.ctx.sampleRate * dur, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 2.4);
      }
      const src = this.ctx.createBufferSource();
      const g = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 900;
      g.gain.value = 0.22;
      src.buffer = buffer;
      src.connect(filter).connect(g).connect(this.ctx.destination);
      src.start();
    },
    win() {
      [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.18, 'triangle', 0.028, i * 0.085));
    },
    levelUp() {
      [660, 880, 1100].forEach((f, i) => this.tone(f, 0.14, 'sine', 0.024, i * 0.07));
    },
  };

  /* ---------------- размеры ---------------- */

  function fitBoard(w, h) {
    const stage = $('.stage');
    const shell = $('.board-shell');
    const cs = getComputedStyle(shell);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const availW = Math.min(stage.clientWidth, window.innerWidth - 20) - padX - 4;
    const availH = Math.max(220, window.innerHeight - 310);
    const gap = 3;
    const cw = (availW - gap * (w - 1)) / w;
    const ch = (availH - gap * (h - 1)) / h;
    const cell = Math.max(20, Math.min(46, Math.floor(Math.min(cw, ch))));
    boardEl.style.setProperty('--cell', cell + 'px');
    boardEl.style.setProperty('--cols', w);
  }

  /* ---------------- отрисовка поля ---------------- */

  function buildGrid() {
    const g = state.game;
    if (!g) return;
    const w = g.w, h = g.h;
    boardEl.innerHTML = '';
    state.cellEls = [];
    const frag = document.createDocumentFragment();

    for (let i = 0; i < w * h; i++) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'cell cell--covered';
      el.dataset.i = String(i);
      el.setAttribute('role', 'gridcell');
      el.setAttribute('aria-label', `Клетка ${(i % w) + 1}, ${Math.floor(i / w) + 1}`);
      frag.appendChild(el);
      state.cellEls.push(el);
    }

    boardEl.appendChild(frag);
    fitBoard(w, h);
    paintAll();
  }

  function paintAll() {
    for (let i = 0; i < state.cellEls.length; i++) paintCell(i);
  }

  function paintCell(i) {
    const el = state.cellEls[i];
    if (!el) return;

    const g = state.game;
    const b = g && g.board;
    el.className = 'cell';

    if (!b) {
      el.classList.add('cell--covered');
      el.textContent = '';
      return;
    }

    /* после проигрыша показываем все мины */
    if (g.state === 'lost') {
      if (b.mine[i]) {
        el.classList.add('cell--mine');
        if (b.opened[i]) el.classList.add('cell--boom');
        el.textContent = '💣';
        return;
      }
      if (b.flags[i]) {
        el.classList.add('cell--wrong');
        el.textContent = '✕';
        return;
      }
    }

    if (b.flags[i] && !b.opened[i]) {
      el.classList.add('cell--flag');
      el.textContent = '🚩';
      return;
    }

    if (!b.opened[i]) {
      el.classList.add('cell--covered');
      el.textContent = '';
      return;
    }

    el.classList.add('cell--open');
    if (i === state.hintIndex) el.classList.add('cell--hint');

    if (b.num[i] > 0) {
      el.classList.add('n' + b.num[i]);
      el.textContent = String(b.num[i]);
    } else {
      el.classList.add('cell--empty');
      el.textContent = '';
    }
  }

  /* ---------------- HUD ---------------- */

  function currentPreset() {
    return PRESETS[state.difficulty] || PRESETS.beginner;
  }

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function flashStatus(text) {
    setStatus(text);
    clearTimeout(flashStatus._t);
    flashStatus._t = setTimeout(() => refresh(), 2200);
  }

  function refresh() {
    const g = state.game;
    const b = g && g.board;

    const totalMines = b ? b.mines : (g ? g.mines : currentPreset().mines);
    const left = b ? g.remainingMines() : totalMines;
    mineCounterEl.textContent = pad3(left);
    timerEl.textContent = pad3(g ? g.elapsed() : 0);

    /* режим и статус */
    if (state.mode === 'classic') {
      const p = currentPreset();
      modeInfoEl.textContent = `${p.label} · ${p.w}×${p.h} · ${p.mines} мин`;
      if (!b) setStatus(state.noGuess ? 'Первый клик безопасен · поле без угадывания' : 'Первый клик всегда безопасен');
      else if (g.state === 'playing') setStatus(`Осталось мин: ${left}`);
      else if (g.state === 'won') setStatus(`Поле очищено за ${clock(g.elapsed())}`);
      else if (g.state === 'lost') setStatus('Бум! Попробуйте ещё раз');
      else setStatus('Первый клик всегда безопасен');
    } else if (state.mode === 'daily') {
      const d = state.daily;
      if (d) {
        const p = PRESETS[d.diff];
        modeInfoEl.textContent = `Ежедневный · ${dateRu()} · ${p.label} ${p.w}×${p.h}`;
      }
      if (!b) setStatus('Готовим ежедневное поле…');
      else if (g.state === 'playing') setStatus(`Осталось мин: ${left}`);
      else if (g.state === 'won') setStatus(`Ежедневный вызов пройден за ${clock(g.elapsed())}`);
      else if (g.state === 'lost') setStatus('Ежедневный вызов не пройден');
      else setStatus('Поле готово · таймер стартует с первого хода');
    } else {
      const run = state.run;
      if (run) {
        const lvl = RUN_LEVELS[run.level - 1];
        modeInfoEl.textContent = `Экспедиция · Уровень ${run.level}/5 · ${lvl.label} ${lvl.w}×${lvl.h}`;
      }
      if (!b) setStatus('Готовим уровень…');
      else if (g.state === 'playing') setStatus(`Осталось мин: ${left}`);
      else if (g.state === 'won') setStatus('Уровень пройден!');
      else if (g.state === 'lost') setStatus('Подрыв!');
      else setStatus('Уровень готов · таймер стартует с первого хода');
    }

    paintAll();
    renderMeta();
    renderHints();
    updateFlagButton();
  }

  function renderMeta() {
    const g = state.game;
    const b = g && g.board;
    const chips = [];

    if (state.mode === 'classic') {
      const key = bestKey();
      const best = state.best[key];
      if (typeof best === 'number') {
        chips.push(`<span class="chip chip--gold">🏆 Рекорд <b>${clock(best)}</b></span>`);
      }
      if (state.noGuess) {
        chips.push('<span class="chip chip--accent">🛡 Без угадывания</span>');
      } else {
        chips.push('<span class="chip">🎲 Классическая генерация</span>');
      }
      if (b && state.noGuess) {
        if (g.solvable) {
          chips.push('<span class="chip chip--violet">✓ Поле решается логикой</span>');
        } else {
          chips.push('<span class="chip chip--red">⚠ Возможно угадывание</span>');
        }
        if (g.extraOpen > 0) {
          chips.push(`<span class="chip chip--violet">✦ Стартовый разрез +${g.extraOpen}</span>`);
        }
      }
    } else if (state.mode === 'daily') {
      const d = state.daily;
      if (d) {
        chips.push(`<span class="chip chip--accent">📅 ${dateRu()}</span>`);
        const p = PRESETS[d.diff];
        chips.push(`<span class="chip">${p.label}</span>`);
        const result = state.dailyResults[d.key];
        if (result) {
          chips.push(result.win
            ? `<span class="chip chip--gold">✅ ${clock(result.time)}</span>`
            : '<span class="chip chip--red">💥 Не пройден</span>');
        }
        chips.push('<span class="chip">🛡 Без угадывания</span>');
      }
    } else if (state.run) {
      const run = state.run;
      chips.push(`<span class="chip chip--red">❤️ <b>${run.lives}</b></span>`);
      chips.push(`<span class="chip chip--gold">💎 <b>${rupees(run.score)}</b></span>`);
      chips.push(`<span class="chip chip--accent">⚡ ×${run.multiplier.toFixed(1)}</span>`);
      chips.push(`<span class="chip">🎯 Уровень <b>${run.level}</b>/5</span>`);
    }

    statsLineEl.innerHTML = chips.join('');

    const perkChips = [];
    if (state.mode === 'expedition' && state.run) {
      if (state.run.autoflag) perkChips.push('<span class="chip chip--violet">🚩 Автофлаги</span>');
      if (state.run.multiplier > 1) perkChips.push(`<span class="chip chip--violet">💎 Бонус +${Math.round((state.run.multiplier - 1) * 100)}%</span>`);
      if (state.run.hints > 0) perkChips.push(`<span class="chip chip--violet">💡 Подсказки: ${state.run.hints}</span>`);
    }
    perkLineEl.innerHTML = perkChips.join('');
  }

  function bestKey() {
    return state.difficulty + (state.noGuess ? ':ng' : '');
  }

  function renderHints() {
    const show = state.mode === 'expedition';
    hintBtn.hidden = !show;
    if (show && state.run) {
      const n = state.run.hints;
      hintCountEl.textContent = String(n);
      hintBtn.disabled = n <= 0;
      hintBtn.style.opacity = n <= 0 ? '0.45' : '';
    }
  }

  function updateFlagButton() {
    flagModeBtn.classList.toggle('is-on', state.flagMode);
    flagModeBtn.setAttribute('aria-pressed', state.flagMode ? 'true' : 'false');
    flagModeBtn.innerHTML = state.flagMode ? '🚩 Флажок: вкл' : '🚩 Флажок';
  }

  function updateModeChrome() {
    diffBar.hidden = state.mode !== 'classic';
    noGuessWrap.hidden = state.mode !== 'classic';

    if (state.mode === 'classic') restartBtn.innerHTML = '<span class="btn__icon">↻</span> Новая игра';
    else if (state.mode === 'daily') restartBtn.innerHTML = '<span class="btn__icon">↻</span> Заново';
    else restartBtn.innerHTML = '<span class="btn__icon">↻</span> Новая экспедиция';

    $$('.mode-tab').forEach((tab) => {
      const active = tab.dataset.mode === state.mode;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    $$('#diffBar button').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.diff === state.difficulty);
    });
  }

  /* ---------------- оверлеи ---------------- */

  function showLoader(title, sub) {
    boardOverlay.innerHTML = `
      <div class="loader">
        <div class="loader__ring"></div>
        <div class="loader__text">${title}</div>
        ${sub ? `<div class="loader__sub">${sub}</div>` : ''}
      </div>`;
    boardOverlay.hidden = false;
  }

  function hideOverlay() {
    boardOverlay.hidden = true;
    boardOverlay.innerHTML = '';
  }

  function statBox(value, label) {
    return `<div class="result__stat"><b>${value}</b><span>${label}</span></div>`;
  }

  function showResult(opts) {
    const actions = opts.actions.map((a) => (
      `<button type="button" class="btn ${a.primary ? 'btn--primary' : ''}" data-action="${a.action}">${a.label}</button>`
    )).join('');

    boardOverlay.innerHTML = `
      <div class="result">
        <div class="result__icon">${opts.icon}</div>
        <h2 class="result__title ${opts.tone || ''}">${opts.title}</h2>
        <p class="result__sub">${opts.sub || ''}</p>
        ${opts.stats ? `<div class="result__stats">${opts.stats}</div>` : ''}
        <div class="result__actions">${actions}</div>
      </div>`;
    boardOverlay.hidden = false;
  }

  function openModal(html) {
    modalRoot.innerHTML = `<div class="modal">${html}</div>`;
    modalRoot.hidden = false;
  }

  function closeModal() {
    modalRoot.hidden = true;
    modalRoot.innerHTML = '';
  }

  /* ---------------- запуск режимов ---------------- */

  function startClassic() {
    closeModal();
    hideOverlay();
    clearHint();
    state.handled = false;
    state.busy = false;

    const p = currentPreset();
    state.game = new MS.Game({
      w: p.w, h: p.h, mines: p.mines,
      seed: randomSeed(),
      noGuess: state.noGuess,
    });

    buildGrid();
    updateModeChrome();
    refresh();
    timerEl.textContent = '000';
  }

  function dailyDifficultyFor(date) {
    const order = ['beginner', 'beginner', 'intermediate', 'beginner', 'intermediate', 'expert', 'intermediate'];
    return order[date.getDay()];
  }

  async function startDaily(force) {
    const today = new Date();
    const key = dateKey(today);
    if (!force && state.daily && state.daily.key === key && state.game) return;

    closeModal();
    hideOverlay();
    clearHint();
    state.handled = false;
    state.busy = true;

    const diff = dailyDifficultyFor(today);
    const seed = MS.hashString(`daily:${key}:${diff}`);
    state.daily = { key, diff, seed };

    const p = PRESETS[diff];
    showLoader('Готовим ежедневный вызов…', 'Одно поле для всех игроков');
    await nextPaint();

    const g = new MS.Game({ w: p.w, h: p.h, mines: p.mines, seed, noGuess: true });
    g.prepare();
    state.game = g;

    buildGrid();
    updateModeChrome();
    refresh();
    hideOverlay();
    state.busy = false;
  }

  async function startRun() {
    closeModal();
    hideOverlay();
    clearHint();
    state.handled = false;
    state.busy = true;

    state.run = {
      seed: randomSeed(),
      level: 1,
      lives: 1,
      score: 0,
      multiplier: 1,
      autoflag: false,
      hints: 0,
      attempt: 0,
      status: 'playing',
    };

    await startLevel();
  }

  async function startLevel() {
    const run = state.run;
    if (!run) return;
    const cfg = RUN_LEVELS[run.level - 1];

    closeModal();
    hideOverlay();
    clearHint();
    state.handled = false;
    state.busy = true;

    const seed = MS.hashString(`run:${run.seed}:${run.level}:${run.attempt}`);
    showLoader(`Уровень ${run.level} из 5`, 'Строим поле без угадывания…');
    await nextPaint();

    const g = new MS.Game({
      w: cfg.w, h: cfg.h, mines: cfg.mines,
      seed, noGuess: true, autoflag: run.autoflag,
    });
    g.prepare();
    state.game = g;

    buildGrid();
    updateModeChrome();
    refresh();
    hideOverlay();
    state.busy = false;
  }

  /* ---------------- игровые действия ---------------- */

  async function openCell(i) {
    if (state.busy) return;
    const g = state.game;
    if (!g || g.isOver()) return;

    Sound.init();
    Sound.resume();

    /* первый клик в классике — здесь генерируется поле */
    if (!g.board) {
      state.busy = true;
      showLoader(
        g.noGuess ? 'Строим поле без угадывания…' : 'Готовим поле…',
        g.noGuess ? 'Проверяем, что оно решается логикой' : 'Первый клик безопасен'
      );
      await nextPaint();

      const res = g.open(i);
      hideOverlay();
      state.busy = false;
      afterAction(res);
      return;
    }

    g.begin();
    const res = g.open(i);
    afterAction(res);
  }

  function flagCell(i) {
    if (state.busy) return;
    const g = state.game;
    if (!g || g.isOver()) return;

    Sound.init();
    Sound.resume();

    if (!g.board) {
      flashStatus('Сначала откройте любую клетку');
      return;
    }

    const res = g.flag(i);
    if (res.type === 'flag') Sound.flag(true);
    else if (res.type === 'unflag') Sound.flag(false);
    refresh();
  }

  function afterAction(res) {
    if (res.type === 'boom') {
      Sound.boom();
      boardEl.classList.add('is-shaking');
      setTimeout(() => boardEl.classList.remove('is-shaking'), 420);
    } else if (res.type === 'win') {
      Sound.win();
    } else if (res.type === 'reveal') {
      Sound.open();
    }

    refresh();

    if (res.type === 'win' || res.type === 'boom') {
      if (res.type === 'boom') setTimeout(handleEnd, 430);
      else handleEnd();
    }
  }

  function clearHint() {
    state.hintIndex = -1;
    clearTimeout(state.hintTimer);
  }

  function useHint() {
    const run = state.run;
    const g = state.game;
    if (!run || !g || !g.board || g.isOver()) return;
    if (run.hints <= 0) return;

    const idx = g.findSafeHint();
    if (idx < 0) return;

    run.hints--;
    state.hintIndex = idx;
    Sound.hint();
    refresh();

    clearTimeout(state.hintTimer);
    state.hintTimer = setTimeout(() => {
      state.hintIndex = -1;
      refresh();
    }, 3500);
  }

  /* ---------------- завершение ---------------- */

  function handleEnd() {
    const g = state.game;
    if (!g || state.handled) return;
    state.handled = true;

    if (state.mode === 'classic') return endClassic(g);
    if (state.mode === 'daily') return endDaily(g);
    if (state.mode === 'expedition') return endExpedition(g);
  }

  function endClassic(g) {
    const won = g.state === 'won';
    const sec = g.elapsed();
    let isRecord = false;

    if (won) {
      const key = bestKey();
      const prev = state.best[key];
      if (typeof prev !== 'number' || sec < prev) {
        state.best[key] = sec;
        store.set('best', state.best);
        isRecord = true;
      }
    }

    const best = state.best[bestKey()];
    const p = currentPreset();

    showResult({
      icon: won ? '🏆' : '💥',
      title: won ? 'Победа!' : 'Бум!',
      tone: won ? 'result__title--win' : 'result__title--lose',
      sub: won
        ? (isRecord ? 'Новый рекорд для этой сложности!' : `Лучшее время: ${clock(best)}`)
        : 'Мины не прощают ошибок. Попробуйте ещё раз.',
      stats: [
        statBox(clock(sec), 'Время'),
        statBox(String(p.mines), 'Мин'),
        statBox(`${p.w}×${p.h}`, 'Поле'),
      ].join(''),
      actions: [
        { action: 'again', label: 'Ещё раз', primary: true },
        { action: 'share', label: 'Поделиться' },
      ],
    });
  }

  function endDaily(g) {
    const won = g.state === 'won';
    const sec = g.elapsed();
    const d = state.daily;
    const first = !state.dailyResults[d.key];

    if (first) {
      state.dailyResults[d.key] = { time: sec, win: won, diff: d.diff };
      store.set('dailyResults', state.dailyResults);
    }

    const result = state.dailyResults[d.key];
    const p = PRESETS[d.diff];

    showResult({
      icon: won ? '🏆' : '💥',
      title: won ? 'Вызов пройден!' : 'Вызов не пройден',
      tone: won ? 'result__title--win' : 'result__title--lose',
      sub: first
        ? 'Результат сохранён. Одно поле — один шанс.'
        : `Сегодня уже сыграно: ${result.win ? clock(result.time) : 'не пройдено'}. Это тренировка.`,
      stats: [
        statBox(clock(sec), 'Время'),
        statBox(p.label, 'Сложность'),
        statBox('🛡', 'Без угадывания'),
      ].join(''),
      actions: [
        { action: 'again', label: 'Заново' },
        { action: 'share', label: 'Поделиться', primary: true },
      ],
    });
  }

  function endExpedition(g) {
    const run = state.run;
    if (!run) return;

    if (g.state === 'won') {
      const safe = g.board.n - g.board.mines;
      const base = safe * 4 + Math.max(0, 240 - g.elapsed()) * 2 + 100;
      const points = Math.round(base * run.multiplier);
      run.score += points;
      Sound.levelUp();

      if (run.level >= RUN_LEVELS.length) {
        finishRun(true, points);
        return;
      }

      showResult({
        icon: '✅',
        title: `Уровень ${run.level} пройден`,
        tone: 'result__title--win',
        sub: `+${rupees(points)} очков · следующий уровень сложнее`,
        stats: [
          statBox(`+${rupees(points)}`, 'Очки'),
          statBox(rupees(run.score), 'Всего'),
          statBox(clock(g.elapsed()), 'Время'),
        ].join(''),
        actions: [{ action: 'perks', label: 'Выбрать перк', primary: true }],
      });
      return;
    }

    run.lives--;
    if (run.lives <= 0) {
      finishRun(false, 0);
      return;
    }

    showResult({
      icon: '💥',
      title: 'Подрыв!',
      tone: 'result__title--lose',
      sub: `Потеряна жизнь. Осталось: ${run.lives}`,
      stats: [
        statBox(`❤️ ${run.lives}`, 'Жизни'),
        statBox(rupees(run.score), 'Очки'),
        statBox(`Уровень ${run.level}`, 'Прогресс'),
      ].join(''),
      actions: [{ action: 'retry', label: 'Продолжить', primary: true }],
    });
  }

  function finishRun(complete, lastPoints) {
    const run = state.run;
    run.status = complete ? 'done' : 'over';

    if (run.score > state.runBest) {
      state.runBest = run.score;
      store.set('runBest', state.runBest);
    }

    openModal(`
      <div class="modal__head">
        <div>
          <h2 class="modal__title">${complete ? '🏆 Экспедиция завершена' : '💀 Экспедиция окончена'}</h2>
          <p class="modal__sub">${complete ? 'Все пять уровней пройдены' : `Вы дошли до уровня ${run.level}`}</p>
        </div>
      </div>
      <div class="result__stats" style="margin-top:20px">
        ${statBox(rupees(run.score), 'Счёт')}
        ${statBox(rupees(state.runBest), 'Рекорд')}
        ${statBox(`Ур. ${run.level}`, 'Дошли до')}
      </div>
      <p class="modal__sub" style="text-align:center;margin:4px 0 18px">
        ${lastPoints ? `Последний уровень принёс ${rupees(lastPoints)} очков.` : 'Попробуйте другой набор перков.'}
      </p>
      <div class="result__actions">
        <button type="button" class="btn btn--primary" data-action="new-run">Новая экспедиция</button>
      </div>
    `);
  }

  function showPerkChoice() {
    const run = state.run;
    if (!run) return;

    const pool = PERKS.filter((p) => !(p.id === 'life' && run.lives >= 5));
    const offers = shuffle(pool.slice()).slice(0, 3);

    const cards = offers.map((p) => `
      <button type="button" class="perk" data-perk="${p.id}">
        <span class="perk__icon">${p.icon}</span>
        <span class="perk__title">${p.title}</span>
        <span class="perk__desc">${p.desc}</span>
      </button>`).join('');

    openModal(`
      <div class="modal__head">
        <div>
          <h2 class="modal__title">Уровень ${run.level} пройден</h2>
          <p class="modal__sub">Выберите перк — он усилит вас на следующих уровнях</p>
        </div>
      </div>
      <div class="perks">${cards}</div>
      <p class="modal__sub" style="margin-top:14px;text-align:center">
        Счёт: ${rupees(run.score)} · Жизни: ${run.lives} · Множитель: ×${run.multiplier.toFixed(1)}
      </p>
    `);
  }

  function applyPerk(id) {
    const run = state.run;
    if (!run) return;

    if (id === 'life') run.lives = Math.min(5, run.lives + 1);
    else if (id === 'hint') run.hints += 3;
    else if (id === 'autoflag') {
      run.autoflag = true;
      if (state.game) state.game.autoflag = true;
    } else if (id === 'bonus') {
      run.multiplier = Math.round((run.multiplier + 0.3) * 10) / 10;
    }
  }

  /* ---------------- поделиться ---------------- */

  function shareText() {
    if (state.mode === 'daily') {
      const d = state.daily;
      const g = state.game;
      const result = state.dailyResults[d.key];
      const won = result ? result.win : (g && g.state === 'won');
      const sec = result ? result.time : (g ? g.elapsed() : 0);
      const p = PRESETS[d.diff];
      return [
        '💣 САПЁР 2.0 · Ежедневный вызов',
        `${dateRu()} · ${p.label} ${p.w}×${p.h}`,
        `${won ? '✅' : '💥'} ${won ? clock(sec) : 'не пройден'} · без угадывания`,
      ].join('\n');
    }

    if (state.mode === 'expedition') {
      const run = state.run;
      return [
        '💣 САПЁР 2.0 · Экспедиция',
        `Счёт: ${rupees(run.score)} · уровень ${run.level}/5`,
        `Жизни: ${run.lives} · множитель ×${run.multiplier.toFixed(1)}`,
      ].join('\n');
    }

    const g = state.game;
    const p = currentPreset();
    const won = g && g.state === 'won';
    return [
      '💣 САПЁР 2.0',
      `${p.label} ${p.w}×${p.h} · ${p.mines} мин`,
      `${won ? '🏆' : '💥'} ${g ? clock(g.elapsed()) : '00:00'}${state.noGuess ? ' · без угадывания' : ''}`,
    ].join('\n');
  }

  async function doShare() {
    const text = shareText();
    try {
      if (navigator.share) {
        await navigator.share({ text });
        return;
      }
    } catch (e) { /* пользователь отменил или не поддерживается */ }

    try {
      await navigator.clipboard.writeText(text);
      flashStatus('Результат скопирован в буфер обмена');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (err) { /* ignore */ }
      ta.remove();
      flashStatus('Результат скопирован');
    }
  }

  /* ---------------- модалка правил ---------------- */

  function showHelp() {
    openModal(`
      <div class="modal__head">
        <div>
          <h2 class="modal__title">Как играть</h2>
          <p class="modal__sub">Сапёр 2.0 — классика с современными режимами</p>
        </div>
        <button type="button" class="modal__close" data-action="close-modal" aria-label="Закрыть">✕</button>
      </div>
      <div class="modal__body">
        <p>Цель — открыть все клетки без мин. Цифра показывает, сколько мин находится в восьми соседних клетках.</p>

        <h3>Управление</h3>
        <ul>
          <li><kbd>ЛКМ</kbd> — открыть клетку. Клик по открытой цифре — открыть соседей, если флажков ровно столько, сколько мин.</li>
          <li><kbd>ПКМ</kbd> — поставить или снять флажок.</li>
          <li><kbd>F</kbd> — флажок с клавиатуры, <kbd>стрелки</kbd> — навигация, <kbd>Enter</kbd> — открыть.</li>
          <li>На телефоне: тап — открыть, удержание — флажок. Есть кнопка «Флажок» для игры одной рукой.</li>
        </ul>

        <h3>Режим «Без угадывания»</h3>
        <p>Генератор проверяет поле решателем. Если логики не хватает, стартовый разрез расширяется — игрок сразу видит больше клеток, но нигде не приходится гадать. На сложности «Профи» разрез может быть заметно больше.</p>

        <h3>Режимы</h3>
        <ul>
          <li><b>Классика</b> — три сложности, рекорды сохраняются отдельно для каждого режима генерации.</li>
          <li><b>Ежедневный вызов</b> — одно поле на всех, сложность меняется по дням. Результат первого прохождения сохраняется.</li>
          <li><b>Экспедиция</b> — пять уровней подряд. После каждого выбирается перк. Ошибка стоит жизни; жизни заканчиваются — забег окончен.</li>
        </ul>

        <h3>Перки экспедиции</h3>
        <ul>
          <li>❤️ <b>Запасная жизнь</b> — ещё одна попытка.</li>
          <li>💡 <b>Разведка</b> — три подсказки безопасной клетки.</li>
          <li>🚩 <b>Автофлаги</b> — очевидные мины отмечаются автоматически.</li>
          <li>💎 <b>Эксперт</b> — +30% к очкам.</li>
        </ul>
      </div>
    `);
  }

  /* ---------------- события ---------------- */

  function bindEvents() {
    /* режимы */
    $$('.mode-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const mode = tab.dataset.mode;
        if (mode === state.mode) return;
        state.mode = mode;
        updateModeChrome();

        if (mode === 'classic') startClassic();
        else if (mode === 'daily') startDaily();
        else startRun();
      });
    });

    /* сложность */
    $$('#diffBar button').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.difficulty === btn.dataset.diff) return;
        state.difficulty = btn.dataset.diff;
        store.set('difficulty', state.difficulty);
        startClassic();
      });
    });

    /* без угадывания */
    noGuessInput.checked = state.noGuess;
    noGuessInput.addEventListener('change', () => {
      state.noGuess = noGuessInput.checked;
      store.set('noGuess', state.noGuess);
      if (state.mode === 'classic') startClassic();
    });

    /* звук */
    Sound.on = state.sound;
    soundBtn.textContent = state.sound ? '🔊' : '🔇';
    soundBtn.classList.toggle('is-off', !state.sound);
    soundBtn.addEventListener('click', () => {
      state.sound = !state.sound;
      Sound.on = state.sound;
      store.set('sound', state.sound);
      soundBtn.textContent = state.sound ? '🔊' : '🔇';
      soundBtn.classList.toggle('is-off', !state.sound);
      soundBtn.setAttribute('aria-label', state.sound ? 'Выключить звук' : 'Включить звук');
      if (state.sound) { Sound.init(); Sound.resume(); Sound.flag(true); }
    });

    /* помощь */
    $('#helpBtn').addEventListener('click', showHelp);

    /* рестарт */
    restartBtn.addEventListener('click', () => {
      if (state.mode === 'classic') startClassic();
      else if (state.mode === 'daily') startDaily(true);
      else {
        const active = state.run && state.run.status === 'playing' && state.game && !state.game.isOver();
        if (active && !window.confirm('Начать новую экспедицию? Текущий прогресс сбросится.')) return;
        startRun();
      }
    });

    /* флажок-режим */
    flagModeBtn.addEventListener('click', () => {
      state.flagMode = !state.flagMode;
      updateFlagButton();
    });

    /* подсказка */
    hintBtn.addEventListener('click', useHint);

    /* клики по полю */
    boardEl.addEventListener('click', (e) => {
      const cell = e.target.closest('.cell');
      if (!cell) return;
      if (state.longFired) { state.longFired = false; return; }
      e.preventDefault();
      const i = Number(cell.dataset.i);
      if (state.flagMode) flagCell(i);
      else openCell(i);
    });

    boardEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const cell = e.target.closest('.cell');
      if (!cell) return;
      flagCell(Number(cell.dataset.i));
    });

    /* долгое нажатие на тач-устройствах */
    boardEl.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      const cell = e.target.closest('.cell');
      if (!cell) return;
      const idx = Number(cell.dataset.i);
      state.longFired = false;
      clearTimeout(state.pressTimer);
      state.pressTimer = setTimeout(() => {
        state.longFired = true;
        if (navigator.vibrate) navigator.vibrate(14);
        flagCell(idx);
      }, 420);
    });

    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
      boardEl.addEventListener(ev, () => clearTimeout(state.pressTimer));
    });

    /* клавиатура */
    boardEl.addEventListener('keydown', (e) => {
      const cell = e.target.closest('.cell');
      if (!cell) return;
      const g = state.game;
      if (!g) return;
      const i = Number(cell.dataset.i);
      const w = g.w;

      if (e.key === 'f' || e.key === 'F' || e.key === 'ф' || e.key === 'Ф') {
        e.preventDefault();
        flagCell(i);
        return;
      }

      let next = i;
      if (e.key === 'ArrowLeft') next = i % w > 0 ? i - 1 : i;
      else if (e.key === 'ArrowRight') next = i % w < w - 1 ? i + 1 : i;
      else if (e.key === 'ArrowUp') next = i - w >= 0 ? i - w : i;
      else if (e.key === 'ArrowDown') next = i + w < g.w * g.h ? i + w : i;

      if (next !== i) {
        e.preventDefault();
        state.cellEls[next].focus();
      }
    });

    /* кнопки в оверлее */
    boardOverlay.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;

      if (action === 'again') {
        hideOverlay();
        if (state.mode === 'classic') startClassic();
        else if (state.mode === 'daily') startDaily(true);
        else startRun();
      } else if (action === 'share') {
        doShare();
      } else if (action === 'perks') {
        hideOverlay();
        showPerkChoice();
      } else if (action === 'retry') {
        hideOverlay();
        state.run.attempt++;
        startLevel();
      }
    });

    /* модалка */
    modalRoot.addEventListener('click', (e) => {
      if (e.target === modalRoot) { closeModal(); return; }

      const close = e.target.closest('[data-action="close-modal"]');
      if (close) { closeModal(); return; }

      const newRun = e.target.closest('[data-action="new-run"]');
      if (newRun) { closeModal(); startRun(); return; }

      const perk = e.target.closest('[data-perk]');
      if (perk) {
        applyPerk(perk.dataset.perk);
        state.run.level++;
        state.run.attempt = 0;
        closeModal();
        startLevel();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!modalRoot.hidden) closeModal();
      }
    });

    /* размер поля */
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const g = state.game;
        if (g) fitBoard(g.w, g.h);
      }, 120);
    });
  }

  /* ---------------- таймер ---------------- */

  function startTimerLoop() {
    if (state.timerId) return;
    state.timerId = setInterval(() => {
      const g = state.game;
      if (g && g.state === 'playing') {
        timerEl.textContent = pad3(g.elapsed());
      }
    }, 100);
  }

  /* ---------------- старт ---------------- */

  function init() {
    bindEvents();
    updateModeChrome();
    updateFlagButton();
    startClassic();
    startTimerLoop();
  }

  init();
})();
