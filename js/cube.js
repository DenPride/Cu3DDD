/* ============================================================
   САПЁР 3D — куб из кубиков
   Правила: у каждой клетки до 26 соседей, числа 1..26.
   ============================================================ */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const SIZES = {
    4: { mines: 10 },
    5: { mines: 18 },
    6: { mines: 48 },
  };

  const START_COINS = 30;
  const HINT_COST = 10;
  const WIN_REWARD = { 4: 15, 5: 25, 6: 40 };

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

  function loadCoins() {
    const value = Number(store.get('cubeCoins', START_COINS));
    if (!Number.isFinite(value)) return START_COINS;
    return Math.max(0, Math.floor(value));
  }

  /* ---------------- состояние ---------------- */

  const state = {
    n: 5,
    mines: SIZES[5].mines,
    total: 125,
    game: null,

    hover: -1,
    hoverSelect: false,
    selection: null,
    slice: { side: 'z+', depth: 0 },
    handled: false,
    endTimer: null,
    flagMode: false,
    autoRotate: true,
    pauseRotateUntil: 0,
    dragging: false,

    sound: store.get('cubeSound', true),
    best: store.get('cubeBest', {}),
    coins: loadCoins(),

    camera: { yaw: -0.65, pitch: 0.48, radius: 14, zoomed: false },
  };

  /* ---------------- DOM ---------------- */

  const stage = $('#stage');
  const canvas = $('#scene');
  const boardOverlay = $('#boardOverlay');
  const selectionBar = $('#selectionBar');
  const selectionLabel = $('#selectionLabel');
  const clearSelectionBtn = $('#clearSelectionBtn');
  const modalRoot = $('#modalRoot');
  const mineCounterEl = $('#mineCounter');
  const timerEl = $('#timer');
  const modeInfoEl = $('#modeInfo');
  const statusEl = $('#status');
  const statsLineEl = $('#statsLine');
  const sizeBar = $('#sizeBar');
  const autoRotateInput = $('#autoRotate');
  const flagModeBtn = $('#flagModeBtn');
  const resetViewBtn = $('#resetViewBtn');
  const restartBtn = $('#restartBtn');
  const soundBtn = $('#soundBtn');
  const walletEl = $('#wallet');
  const coinBalanceEl = $('#coinBalance');
  const hintBtn = $('#hintBtn');
  const hintCostEl = $('#hintCost');
  const sliceBar = $('#sliceBar');
  const sliceSides = $('#sliceSides');
  const sliceRange = $('#sliceRange');
  const sliceValue = $('#sliceValue');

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

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function heatColor(n) {
    const t = clamp((n - 1) / 25, 0, 1);
    const hue = 190 - 190 * t;
    const light = 66 - 10 * t;
    return `hsl(${hue}, 100%, ${light}%)`;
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
    open() { this.tone(480 + Math.random() * 90, 0.04, 'triangle', 0.016); },
    hint() {
      this.tone(880, 0.06, 'triangle', 0.015);
      this.tone(1320, 0.09, 'triangle', 0.012, 0.06);
    },
    flag(on) { this.tone(on ? 760 : 470, 0.055, 'square', 0.012); },
    boom() {
      if (!this.on || !this.ctx) return;
      const dur = 0.5;
      const buffer = this.ctx.createBuffer(1, this.ctx.sampleRate * dur, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 2.3);
      }
      const src = this.ctx.createBufferSource();
      const g = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 820;
      g.gain.value = 0.24;
      src.buffer = buffer;
      src.connect(filter).connect(g).connect(this.ctx.destination);
      src.start();
    },
    win() {
      [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.18, 'triangle', 0.026, i * 0.085));
    },
  };

  /* ============================================================
     ЛОГИКА 3D-САПЁРА
     ============================================================ */

  function buildNeighbors(n) {
    const total = n * n * n;
    const res = new Array(total);
    const idx = (x, y, z) => (z * n + y) * n + x;

    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const list = [];
          for (let dz = -1; dz <= 1; dz++) {
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0 && dz === 0) continue;
                const nx = x + dx, ny = y + dy, nz = z + dz;
                if (nx >= 0 && nx < n && ny >= 0 && ny < n && nz >= 0 && nz < n) {
                  list.push(idx(nx, ny, nz));
                }
              }
            }
          }
          res[idx(x, y, z)] = list;
        }
      }
    }
    return res;
  }

  class Game3D {
    constructor(n, mines) {
      this.n = n;
      this.mines = mines;
      this.total = n * n * n;
      this.neigh = buildNeighbors(n);
      this.board = null;
      this.state = 'idle';     // idle | playing | won | lost
      this.startedAt = null;
      this.finishedAt = null;
      this.revealed = 0;
    }

    isOver() { return this.state === 'won' || this.state === 'lost'; }

    elapsed() {
      if (this.startedAt == null) return 0;
      const end = this.finishedAt == null ? performance.now() : this.finishedAt;
      return Math.max(0, (end - this.startedAt) / 1000);
    }

    _start(first) {
      const n = this.n;
      const total = this.total;
      const b = {
        n, total,
        mines: this.mines,
        mine: new Uint8Array(total),
        num: new Int8Array(total),
        opened: new Uint8Array(total),
        flags: new Uint8Array(total),
      };

      /*
       * Первый клик безопасен и открывает зону 3×3×3:
       * исключаем из расстановки саму клетку и всех её 26 соседей.
       */
      const safe = new Uint8Array(total);
      safe[first] = 1;
      const near = this.neigh[first];
      for (let k = 0; k < near.length; k++) safe[near[k]] = 1;

      const pool = [];
      for (let i = 0; i < total; i++) if (!safe[i]) pool.push(i);

      const count = Math.min(this.mines, pool.length);
      for (let i = 0; i < count; i++) {
        const j = i + Math.floor(Math.random() * (pool.length - i));
        const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
      }
      for (let i = 0; i < count; i++) b.mine[pool[i]] = 1;
      b.mines = count;

      for (let i = 0; i < total; i++) {
        if (b.mine[i]) { b.num[i] = -1; continue; }
        let c = 0;
        const nb = this.neigh[i];
        for (let k = 0; k < nb.length; k++) if (b.mine[nb[k]]) c++;
        b.num[i] = c;
      }

      this.board = b;
      this.state = 'playing';
      this.startedAt = performance.now();
      this.revealed = 0;
      this._flood(first);
      this._checkWin();
    }

    _flood(start, allowed) {
      const b = this.board;
      if (!b) return;
      const stack = [start];
      while (stack.length) {
        const i = stack.pop();
        if (b.opened[i] || b.mine[i]) continue;
        b.opened[i] = 1;
        this.revealed++;
        if (b.num[i] === 0) {
          const nb = this.neigh[i];
          for (let k = 0; k < nb.length; k++) {
            const j = nb[k];
            if (b.opened[j] || b.mine[j]) continue;
            if (allowed && !allowed.has(j)) continue; // не выходим за локальный куб
            stack.push(j);
          }
        }
      }
    }

    open(i, allowed) {
      if (this.isOver()) return { type: 'noop' };

      if (!this.board) {
        this._start(i);
        return { type: 'start' };
      }

      const b = this.board;
      if (b.opened[i]) return { type: 'noop' };
      if (b.flags[i]) return { type: 'noop' };

      if (b.mine[i]) {
        b.opened[i] = 1;
        this.state = 'lost';
        this.finishedAt = performance.now();
        return { type: 'boom', index: i };
      }

      this._flood(i, allowed);
      if (this._checkWin()) return { type: 'win' };
      return { type: 'reveal' };
    }

    /* Подсказка открывает ровно одну безопасную клетку, без авто-открытия соседей. */
    reveal(i) {
      if (this.isOver() || !this.board) return { type: 'noop' };

      const b = this.board;
      if (b.opened[i] || b.flags[i] || b.mine[i]) return { type: 'noop' };

      b.opened[i] = 1;
      this.revealed++;
      if (this._checkWin()) return { type: 'win' };
      return { type: 'reveal' };
    }

    flag(i) {
      if (!this.board) return { type: 'needstart' };
      if (this.isOver()) return { type: 'noop' };
      const b = this.board;
      if (b.opened[i]) return { type: 'noop' };

      b.flags[i] = b.flags[i] ? 0 : 1;
      return { type: b.flags[i] ? 'flag' : 'unflag' };
    }

    flagCount() {
      if (!this.board) return 0;
      let c = 0;
      for (let i = 0; i < this.board.total; i++) if (this.board.flags[i]) c++;
      return c;
    }

    remaining() {
      return (this.board ? this.board.mines : this.mines) - this.flagCount();
    }

    _checkWin() {
      if (!this.board) return false;
      if (this.revealed >= this.board.total - this.board.mines) {
        this._win();
        return true;
      }
      return false;
    }

    _win() {
      this.state = 'won';
      this.finishedAt = performance.now();
      const b = this.board;
      for (let i = 0; i < b.total; i++) if (b.mine[i]) b.flags[i] = 1;
    }
  }

  /* ============================================================
     THREE.JS
     ============================================================ */

  let renderer = null;
  let scene = null;
  let camera = null;
  let cubeGroup = null;
  let labelsGroup = null;
  let selectionBox = null;

  const cubeMeshes = [];
  const labelSprites = [];

  let sharedGeo = null;
  let edgeGeo = null;
  let edgeMat = null;
  let edgeMatOpen = null;
  let edgeMatSelect = null;
  let edgeMatDim = null;

  const labelMats = {};
  const labelMatsDim = {};
  let dotMat = null;
  let dotMatDim = null;
  let flagMat = null;
  let flagMatDim = null;
  let mineMat = null;
  let mineMatDim = null;
  let wrongMat = null;
  let wrongMatDim = null;
  const texCache = {};

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  /* ---------- текстуры ---------- */

  function numberTexture(n) {
    if (texCache['n' + n]) return texCache['n' + n];

    const S = 160;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');
    const color = heatColor(n);
    const cx = S / 2, cy = S / 2;

    x.save();
    x.beginPath();
    x.arc(cx, cy, S * 0.41, 0, Math.PI * 2);
    x.fillStyle = 'rgba(3, 8, 18, 0.84)';
    x.fill();
    x.lineWidth = 9;
    x.strokeStyle = color;
    x.shadowColor = color;
    x.shadowBlur = 24;
    x.stroke();
    x.restore();

    x.save();
    x.font = `800 ${n > 9 ? 58 : 74}px "Segoe UI", Arial, sans-serif`;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillStyle = color;
    x.shadowColor = color;
    x.shadowBlur = 20;
    x.fillText(String(n), cx, cy + 3);
    x.restore();

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    texCache['n' + n] = tex;
    return tex;
  }

  function iconTexture(kind) {
    if (texCache[kind]) return texCache[kind];

    const S = 160;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');

    if (kind === 'flag') {
      x.strokeStyle = '#b49bff';
      x.lineWidth = 11;
      x.lineCap = 'round';
      x.shadowColor = '#8b6bff';
      x.shadowBlur = 18;
      x.beginPath();
      x.moveTo(58, 122);
      x.lineTo(58, 38);
      x.stroke();
      x.beginPath();
      x.moveTo(59, 40);
      x.lineTo(116, 58);
      x.lineTo(59, 78);
      x.closePath();
      x.fillStyle = '#b49bff';
      x.fill();
    } else if (kind === 'mine') {
      x.shadowColor = '#ff4d6d';
      x.shadowBlur = 26;
      x.beginPath();
      x.arc(80, 90, 34, 0, Math.PI * 2);
      x.fillStyle = '#26070e';
      x.fill();
      x.lineWidth = 9;
      x.strokeStyle = '#ff4d6d';
      x.stroke();

      x.shadowBlur = 0;
      x.beginPath();
      x.arc(69, 79, 9, 0, Math.PI * 2);
      x.fillStyle = 'rgba(255,255,255,0.38)';
      x.fill();

      x.strokeStyle = '#ffc857';
      x.lineWidth = 8;
      x.lineCap = 'round';
      x.shadowColor = '#ffc857';
      x.shadowBlur = 18;
      x.beginPath();
      x.moveTo(96, 64);
      x.quadraticCurveTo(114, 44, 104, 28);
      x.stroke();
      x.beginPath();
      x.arc(104, 25, 8, 0, Math.PI * 2);
      x.fillStyle = '#ffc857';
      x.fill();
    } else if (kind === 'wrong') {
      x.strokeStyle = '#ff4d6d';
      x.lineWidth = 14;
      x.lineCap = 'round';
      x.shadowColor = '#ff4d6d';
      x.shadowBlur = 22;
      x.beginPath();
      x.moveTo(48, 48);
      x.lineTo(112, 112);
      x.moveTo(112, 48);
      x.lineTo(48, 112);
      x.stroke();
    } else {
      /* empty */
      x.beginPath();
      x.arc(80, 80, 15, 0, Math.PI * 2);
      x.fillStyle = 'rgba(110, 225, 255, 0.85)';
      x.shadowColor = '#38e8ff';
      x.shadowBlur = 22;
      x.fill();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    texCache[kind] = tex;
    return tex;
  }

  function spriteMaterial(tex, opacity = 1) {
    return new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      opacity,
      depthTest: true,
      depthWrite: false,
      alphaTest: 0.02,
    });
  }

  function initTextures() {
    for (let n = 1; n <= 26; n++) {
      const tex = numberTexture(n);
      labelMats['n' + n] = spriteMaterial(tex);
      labelMatsDim['n' + n] = spriteMaterial(tex, 0.16);
    }
    const emptyTex = iconTexture('empty');
    const flagTex = iconTexture('flag');
    const mineTex = iconTexture('mine');
    const wrongTex = iconTexture('wrong');

    dotMat = spriteMaterial(emptyTex);
    dotMatDim = spriteMaterial(emptyTex, 0.16);
    flagMat = spriteMaterial(flagTex);
    flagMatDim = spriteMaterial(flagTex, 0.16);
    mineMat = spriteMaterial(mineTex);
    mineMatDim = spriteMaterial(mineTex, 0.16);
    wrongMat = spriteMaterial(wrongTex);
    wrongMatDim = spriteMaterial(wrongTex, 0.16);
  }

  /* ---------- сцена ---------- */

  function initThree() {
    if (typeof THREE === 'undefined') return false;

    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch (e) {
      return false;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(stage.clientWidth || 800, stage.clientHeight || 500, false);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0x000000, 0);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(45, (stage.clientWidth || 800) / (stage.clientHeight || 500), 0.1, 300);

    scene.add(new THREE.HemisphereLight(0x9dc8ff, 0x080d18, 0.55));

    const key = new THREE.DirectionalLight(0xffffff, 0.78);
    key.position.set(9, 15, 11);
    scene.add(key);

    const rim = new THREE.DirectionalLight(0x38e8ff, 0.62);
    rim.position.set(-13, -5, -11);
    scene.add(rim);

    const fill = new THREE.PointLight(0x4dffa6, 0.5, 70);
    fill.position.set(11, -12, 9);
    scene.add(fill);

    const violet = new THREE.PointLight(0xa98bff, 0.36, 60);
    violet.position.set(-9, 10, 7);
    scene.add(violet);

    cubeGroup = new THREE.Group();
    scene.add(cubeGroup);

    labelsGroup = new THREE.Group();
    scene.add(labelsGroup);

    sharedGeo = new THREE.BoxGeometry(0.88, 0.88, 0.88);
    edgeGeo = new THREE.EdgesGeometry(sharedGeo);
    edgeMat = new THREE.LineBasicMaterial({ color: 0x6fa8ff, transparent: true, opacity: 0.38, depthWrite: false });
    edgeMatOpen = new THREE.LineBasicMaterial({ color: 0x3d7fb5, transparent: true, opacity: 0.2, depthWrite: false });
    edgeMatSelect = new THREE.LineBasicMaterial({ color: 0x4dffa6, transparent: true, opacity: 0.9, depthWrite: false });
    edgeMatDim = new THREE.LineBasicMaterial({ color: 0x284a63, transparent: true, opacity: 0.1, depthWrite: false });

    const selGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
    const selMat = new THREE.LineDashedMaterial({
      color: 0x4dffa6,
      dashSize: 0.2,
      gapSize: 0.13,
      transparent: true,
      opacity: 0.8,
      depthTest: false,
      depthWrite: false,
    });
    selectionBox = new THREE.LineSegments(selGeo, selMat);
    selectionBox.computeLineDistances();
    selectionBox.renderOrder = 999;
    selectionBox.visible = false;
    scene.add(selectionBox);

    initTextures();

    resize();
    if (window.ResizeObserver) new ResizeObserver(resize).observe(stage);
    window.addEventListener('resize', resize);

    renderer.setAnimationLoop(renderLoop);
    return true;
  }

  function resize() {
    if (!renderer || !camera) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return;

    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();

    if (!state.camera.zoomed) fitRadius(state.n);
    updateCamera();
  }

  function fitRadius(n) {
    if (!camera) return;
    const radiusWorld = Math.sqrt(3) * n / 2;
    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
    const fov = Math.min(vFov, hFov);
    state.camera.radius = Math.max((radiusWorld / Math.sin(fov / 2)) * 1.0, n * 1.6);
    state.camera.zoomed = false;
  }

  function updateCamera() {
    if (!camera) return;
    const c = state.camera;
    const cp = Math.cos(c.pitch);
    const sp = Math.sin(c.pitch);
    camera.position.set(
      c.radius * cp * Math.sin(c.yaw),
      c.radius * sp,
      c.radius * cp * Math.cos(c.yaw)
    );
    camera.lookAt(0, 0, 0);
  }

  /* ---------- срез внешних слоёв ---------- */

  const SLICE_SIDE_NAMES = {
    'x-': 'X−',
    'x+': 'X+',
    'y-': 'Y−',
    'y+': 'Y+',
    'z-': 'Z−',
    'z+': 'Z+',
  };

  function layersText(n) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return `${n} слой`;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} слоя`;
    return `${n} слоёв`;
  }

  function isSlicedAway(i) {
    const d = state.slice.depth;
    if (!d) return false;

    const n = state.n;
    const x = i % n;
    const y = Math.floor(i / n) % n;
    const z = Math.floor(i / (n * n));

    switch (state.slice.side) {
      case 'x-': return x < d;
      case 'x+': return x >= n - d;
      case 'y-': return y < d;
      case 'y+': return y >= n - d;
      case 'z-': return z < d;
      case 'z+': return z >= n - d;
      default: return false;
    }
  }

  function updateSliceUi() {
    const max = Math.max(0, state.n - 1);
    state.slice.depth = clamp(Math.round(Number(state.slice.depth) || 0), 0, max);
    const d = state.slice.depth;

    if (sliceRange) {
      sliceRange.max = String(max);
      sliceRange.value = String(d);
      sliceRange.setAttribute(
        'aria-valuetext',
        d ? `${layersText(d)}, сторона ${SLICE_SIDE_NAMES[state.slice.side]}` : 'срез выключен'
      );
    }

    if (sliceValue) sliceValue.textContent = d ? layersText(d) : 'выкл';
    if (sliceBar) sliceBar.classList.toggle('is-active', d > 0);

    if (sliceSides) {
      $$('button[data-side]', sliceSides).forEach((btn) => {
        const on = btn.dataset.side === state.slice.side;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
  }

  function setSlice(side, depth) {
    if (side && SLICE_SIDE_NAMES[side]) state.slice.side = side;
    const max = Math.max(0, state.n - 1);
    state.slice.depth = clamp(Math.round(Number(depth) || 0), 0, max);

    updateSliceUi();
    state.hover = -1;
    state.hoverSelect = false;

    if (state.selection && isSlicedAway(state.selection.center)) resetSelection();
    syncBoard();
  }

  function disposeCubeVisuals() {
    for (let i = 0; i < cubeMeshes.length; i++) {
      const mesh = cubeMeshes[i];
      if (mesh) mesh.material.dispose();
    }
    cubeMeshes.length = 0;
    labelSprites.length = 0;

    while (cubeGroup.children.length) cubeGroup.remove(cubeGroup.children[0]);
    while (labelsGroup.children.length) labelsGroup.remove(labelsGroup.children[0]);
  }

  function buildCube(n) {
    disposeCubeVisuals();

    const half = (n - 1) / 2;
    state.total = n * n * n;
    state.hover = -1;

    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const i = (z * n + y) * n + x;

          const mat = new THREE.MeshStandardMaterial({
            color: 0x101d38,
            emissive: 0x050c1a,
            emissiveIntensity: 0.6,
            metalness: 0.12,
            roughness: 0.58,
          });

          const mesh = new THREE.Mesh(sharedGeo, mat);
          mesh.position.set(x - half, y - half, z - half);
          mesh.userData.i = i;

          const edges = new THREE.LineSegments(edgeGeo, edgeMat);
          mesh.add(edges);

          cubeGroup.add(mesh);
          cubeMeshes[i] = mesh;

          const sprite = new THREE.Sprite(labelMats.n1);
          sprite.position.copy(mesh.position);
          sprite.visible = false;
          sprite.userData = { target: 0.6, spawn: 0 };
          labelsGroup.add(sprite);
          labelSprites[i] = sprite;
        }
      }
    }
  }

  /* ---------- визуализация клеток ---------- */

  const STYLE = {
    hidden: { color: 0x122241, emissive: 0x050c1a, ei: 0.6, opacity: 1, transparent: false, scale: 0.92, edges: true },
    hiddenHover: { color: 0x1d3660, emissive: 0x38e8ff, ei: 0.95, opacity: 1, transparent: false, scale: 1.0, edges: true },
    flag: { color: 0x3b2a6e, emissive: 0x8b6bff, ei: 1.05, opacity: 0.78, transparent: true, scale: 0.95, edges: true },
    open: { color: 0x0a1a2e, emissive: 0x1a6a8a, ei: 0.5, opacity: 0.22, transparent: true, scale: 0.86, edges: true },
    empty: { color: 0x0a1a2e, emissive: 0x1a6a8a, ei: 0.4, opacity: 0.18, transparent: true, scale: 0.86, edges: true },
    mine: { color: 0x5a0f1e, emissive: 0xff2d55, ei: 1.55, opacity: 0.84, transparent: true, scale: 1.0, edges: true },
    wrong: { color: 0x3a0f1a, emissive: 0xff2d55, ei: 0.85, opacity: 0.78, transparent: true, scale: 0.94, edges: true },
    numberHover: { color: 0x123b4a, emissive: 0x4dffa6, ei: 1.25, opacity: 0.55, transparent: true, scale: 0.9, edges: true },
    selected: { color: 0x0e4a3a, emissive: 0x4dffa6, ei: 1.4, opacity: 0.62, transparent: true, scale: 0.92, edges: true },
  };

  function cellKind(i) {
    const g = state.game;
    const b = g && g.board;
    if (!b) return { kind: 'hidden', num: 0 };

    if (g.state === 'lost' && b.mine[i]) return { kind: 'mine', num: 0 };
    if (g.state === 'lost' && b.flags[i] && !b.mine[i]) return { kind: 'wrong', num: 0 };
    if (b.flags[i] && !b.opened[i]) return { kind: 'flag', num: 0 };
    if (b.opened[i]) return { kind: b.num[i] > 0 ? 'open' : 'empty', num: b.num[i] };
    return { kind: 'hidden', num: 0 };
  }

  function applyStyle(i, kind) {
    const mesh = cubeMeshes[i];
    if (!mesh) return;

    mesh.visible = !isSlicedAway(i);

    const sel = state.selection;
    const inSel = sel ? sel.cells.has(i) : false;
    const isCenter = sel ? sel.center === i : false;
    const selectingHover = kind === 'open' && state.hover === i && state.hoverSelect;

    let s;
    if (kind === 'hidden' && state.hover === i) s = STYLE.hiddenHover;
    else if (selectingHover) s = STYLE.numberHover;
    else if (kind === 'open' && isCenter) s = STYLE.selected;
    else s = STYLE[kind];

    const m = mesh.material;
    m.color.setHex(s.color);
    m.emissive.setHex(s.emissive);
    m.emissiveIntensity = s.ei;
    m.opacity = s.opacity;

    if (m.transparent !== s.transparent) {
      m.transparent = s.transparent;
      m.needsUpdate = true;
    }
    m.depthWrite = !s.transparent;

    if (sel && !inSel && !selectingHover) {
      /* всё, что вне локального куба, приглушаем */
      m.color.multiplyScalar(0.42);
      m.emissive.multiplyScalar(0.28);
      m.emissiveIntensity *= 0.5;
      if (m.transparent) m.opacity *= 0.32;
    } else if (sel && inSel && !isCenter) {
      m.emissiveIntensity += 0.12;
    }

    mesh.scale.setScalar(s.scale);

    const edge = mesh.children[0];
    if (edge) {
      edge.visible = s.edges;
      if (selectingHover || isCenter) edge.material = edgeMatSelect;
      else if (sel && !inSel) edge.material = edgeMatDim;
      else if (kind === 'open' || kind === 'empty') edge.material = edgeMatOpen;
      else edge.material = edgeMat;
    }
  }

  function dimmed(i) {
    return !!(state.selection && !state.selection.cells.has(i));
  }

  function setLabel(i, kind, num) {
    const sprite = labelSprites[i];
    if (!sprite) return;

    if (isSlicedAway(i)) {
      sprite.visible = false;
      return;
    }

    let mat = null;
    let target = 0.6;
    const dim = dimmed(i);
    const nums = dim ? labelMatsDim : labelMats;

    if (kind === 'open' && num > 0) {
      mat = nums['n' + num];
      target = state.selection && state.selection.center === i ? 0.64 : 0.58;
    } else if (kind === 'empty') {
      mat = dim ? dotMatDim : dotMat;
      target = 0.2;
    } else if (kind === 'flag') {
      mat = dim ? flagMatDim : flagMat;
      target = 0.56;
    } else if (kind === 'mine') {
      mat = dim ? mineMatDim : mineMat;
      target = 0.6;
    } else if (kind === 'wrong') {
      mat = dim ? wrongMatDim : wrongMat;
      target = 0.56;
    }

    if (!mat) {
      sprite.visible = false;
      return;
    }

    if (sprite.material !== mat) sprite.material = mat;
    sprite.userData.target = target;

    if (!sprite.visible) {
      sprite.visible = true;
      sprite.userData.spawn = performance.now();
      sprite.scale.setScalar(0.001);
    }
  }

  function paintCell(i) {
    const info = cellKind(i);
    applyStyle(i, info.kind);
    setLabel(i, info.kind, info.num);
  }

  function syncBoard() {
    for (let i = 0; i < state.total; i++) paintCell(i);
    refreshHud();
  }

  function setHover(i, selectMode = false) {
    const nextSelect = !!selectMode;
    if (state.hover === i && state.hoverSelect === nextSelect) return;
    const old = state.hover;
    state.hover = i;
    state.hoverSelect = nextSelect;
    if (old >= 0) paintCell(old);
    if (i >= 0) paintCell(i);
  }

  /* ---------- локальный куб 3×3×3 ---------- */

  function selectionAround(center) {
    const n = state.n;
    const x = center % n;
    const y = Math.floor(center / n) % n;
    const z = Math.floor(center / (n * n));
    const minX = Math.max(0, x - 1), maxX = Math.min(n - 1, x + 1);
    const minY = Math.max(0, y - 1), maxY = Math.min(n - 1, y + 1);
    const minZ = Math.max(0, z - 1), maxZ = Math.min(n - 1, z + 1);

    const cells = new Set();
    for (let cz = minZ; cz <= maxZ; cz++) {
      for (let cy = minY; cy <= maxY; cy++) {
        for (let cx = minX; cx <= maxX; cx++) {
          cells.add((cz * n + cy) * n + cx);
        }
      }
    }

    return {
      center,
      cells,
      minX, maxX, minY, maxY, minZ, maxZ,
      count: cells.size,
    };
  }

  function positionSelectionBox() {
    if (!selectionBox || !state.selection) return;
    const sel = state.selection;
    const n = state.n;
    const half = (n - 1) / 2;
    const cx = (sel.minX + sel.maxX) / 2 - half;
    const cy = (sel.minY + sel.maxY) / 2 - half;
    const cz = (sel.minZ + sel.maxZ) / 2 - half;
    selectionBox.position.set(cx, cy, cz);
    selectionBox.scale.set(
      sel.maxX - sel.minX + 1 + 0.06,
      sel.maxY - sel.minY + 1 + 0.06,
      sel.maxZ - sel.minZ + 1 + 0.06
    );
    selectionBox.material.opacity = 0.8;
    selectionBox.visible = true;
  }

  function resetSelection() {
    state.selection = null;
    state.hover = -1;
    state.hoverSelect = false;
    if (selectionBox) selectionBox.visible = false;
    if (selectionBar) selectionBar.hidden = true;
  }

  function selectLocalCube(i) {
    const g = state.game;
    const b = g && g.board;
    if (!b || g.isOver() || isSlicedAway(i)) return;
    if (!b.opened[i] || b.num[i] <= 0) return;

    if (state.selection && state.selection.center === i) {
      clearSelection();
      return;
    }

    state.selection = selectionAround(i);
    state.hover = -1;
    state.hoverSelect = false;
    positionSelectionBox();

    if (selectionBar) selectionBar.hidden = false;
    if (selectionLabel) selectionLabel.textContent = `Куб 3×3×3 · ${state.selection.count} клеток`;

    Sound.init();
    Sound.resume();
    Sound.tone(620, 0.05, 'sine', 0.012);
    syncBoard();
  }

  function clearSelection() {
    if (!state.selection) return;
    resetSelection();
    syncBoard();
  }

  /* ---------- цикл рендера ---------- */

  function renderLoop(now) {
    if (!renderer || !scene || !camera) return;

    if (state.autoRotate && !state.dragging && now > state.pauseRotateUntil) {
      state.camera.yaw += 0.0018;
      if (lastPointer && now - lastHoverAt > 90) {
        lastHoverAt = now;
        updateHover(lastPointer.x, lastPointer.y);
      }
    }

    updateCamera();

    if (selectionBox && selectionBox.visible) {
      selectionBox.material.opacity = 0.55 + 0.25 * (0.5 + 0.5 * Math.sin(now * 0.005));
    }

    for (let i = 0; i < labelSprites.length; i++) {
      const s = labelSprites[i];
      if (!s || !s.visible) continue;
      const t = Math.min(1, (now - s.userData.spawn) / 240);
      const e = 1 - Math.pow(1 - t, 3);
      s.scale.setScalar(Math.max(0.001, s.userData.target * e));
    }

    renderer.render(scene, camera);
  }

  /* ============================================================
     ИГРОВОЙ ЦИКЛ
     ============================================================ */

  function newGame(n) {
    closeModal();
    hideOverlay();

    clearTimeout(state.endTimer);
    state.endTimer = null;
    state.handled = false;
    resetSelection();

    state.n = n;
    state.mines = SIZES[n].mines;
    state.total = n * n * n;
    state.slice.depth = 0;
    state.game = new Game3D(n, state.mines);
    state.hover = -1;
    state.dragging = false;
    state.camera.yaw = -0.65;
    state.camera.pitch = 0.48;

    buildCube(n);
    fitRadius(n);
    updateCamera();
    updateSizeButtons();
    updateSliceUi();
    syncBoard();

    timerEl.textContent = '000';
    stage.classList.remove('is-shaking');
    store.set('cubeSize', n);
  }

  function doOpen(i) {
    const g = state.game;
    if (!g || g.isOver()) return;

    Sound.init();
    Sound.resume();

    const allowed = state.selection ? state.selection.cells : null;
    const res = g.open(i, allowed);
    if (res.type === 'noop') return;

    if (res.type === 'boom') {
      Sound.boom();
      state.hover = -1;
      stage.classList.add('is-shaking');
      setTimeout(() => stage.classList.remove('is-shaking'), 460);
      syncBoard();
      const game = g;
      state.endTimer = setTimeout(() => { if (state.game === game) endGame(); }, 430);
      return;
    }

    if (res.type === 'win') {
      Sound.win();
      syncBoard();
      const game = g;
      state.endTimer = setTimeout(() => { if (state.game === game) endGame(); }, 220);
      return;
    }

    Sound.open();
    syncBoard();
  }

  function doReveal(i) {
    const g = state.game;
    if (!g || !g.board || g.isOver()) return { type: 'noop' };

    Sound.init();
    Sound.resume();

    const res = g.reveal(i);
    if (res.type === 'noop') return res;

    if (res.type === 'win') {
      Sound.win();
      syncBoard();
      const game = g;
      state.endTimer = setTimeout(() => { if (state.game === game) endGame(); }, 220);
      return res;
    }

    Sound.open();
    syncBoard();
    return res;
  }

  function doFlag(i) {
    const g = state.game;
    if (!g) return;

    Sound.init();
    Sound.resume();

    if (!g.board) {
      flashStatus('Сначала откройте любой кубик');
      return;
    }

    const res = g.flag(i);
    if (res.type === 'flag') Sound.flag(true);
    else if (res.type === 'unflag') Sound.flag(false);
    else return;

    syncBoard();
  }

  function endGame() {
    state.endTimer = null;
    const g = state.game;
    if (!g || state.handled) return;
    state.handled = true;

    const won = g.state === 'won';
    const sec = g.elapsed();
    resetSelection();

    let reward = 0;
    if (won) {
      const prev = state.best[state.n];
      if (typeof prev !== 'number' || sec < prev) {
        state.best[state.n] = sec;
        store.set('cubeBest', state.best);
      }
      reward = WIN_REWARD[state.n] || 0;
      addCoins(reward);
    }

    syncBoard();

    const best = state.best[state.n];
    const isRecord = won && (best === sec);
    const rewardText = reward ? ` · +${reward} 🪙` : '';

    showResult({
      icon: won ? '🏆' : '💥',
      title: won ? 'Куб разминирован!' : 'Бум!',
      tone: won ? 'result__title--win' : 'result__title--lose',
      sub: won
        ? `${isRecord ? 'Новый рекорд для этого размера!' : `Лучшее время: ${clock(best)}`}${rewardText}`
        : 'Мина внутри куба. Попробуйте другой маршрут.',
      stats: [
        statBox(clock(sec), 'Время'),
        statBox(`${state.n}³`, 'Размер'),
        statBox(String(g.board ? g.board.mines : state.mines), 'Мин'),
      ].join(''),
      actions: [
        { action: 'again', label: 'Заново', primary: true },
        { action: 'share', label: 'Поделиться' },
      ],
    });
  }

  /* ============================================================
     HUD
     ============================================================ */

  function bestChip() {
    const best = state.best[state.n];
    if (typeof best !== 'number') return '';
    return `<span class="chip chip--gold">🏆 Рекорд <b>${clock(best)}</b></span>`;
  }

  function updateCoinUi(bump = false) {
    if (coinBalanceEl) coinBalanceEl.textContent = String(state.coins);
    if (hintCostEl) hintCostEl.textContent = `−${HINT_COST}`;

    if (walletEl) {
      walletEl.title = `Монеты: ${state.coins} · подсказка: ${HINT_COST} · победа: +15/+25/+40`;
      walletEl.setAttribute('aria-label', `Игровые монеты: ${state.coins}`);
      if (bump) {
        walletEl.classList.remove('is-bump');
        void walletEl.offsetWidth;
        walletEl.classList.add('is-bump');
        clearTimeout(updateCoinUi._bumpTimer);
        updateCoinUi._bumpTimer = setTimeout(() => walletEl.classList.remove('is-bump'), 420);
      }
    }

    if (!hintBtn) return;
    const over = !state.game || state.game.isOver();
    const ready = !!(state.game && state.game.board);
    const enough = state.coins >= HINT_COST;
    hintBtn.disabled = over || !ready || !enough;
    hintBtn.setAttribute('aria-label', `Купить подсказку за ${HINT_COST} монет`);
    hintBtn.title = over
      ? 'Партия завершена — начните новую игру'
      : !ready
        ? 'Сначала откройте любую клетку'
        : enough
          ? `Открыть случайную безопасную клетку за ${HINT_COST} монет`
          : `Не хватает монет: нужно ${HINT_COST}`;
  }

  function addCoins(amount) {
    const value = Math.max(0, Math.floor(Number(amount) || 0));
    if (!value) return;
    state.coins += value;
    store.set('cubeCoins', state.coins);
    updateCoinUi(true);
  }

  function spendCoins(amount) {
    const value = Math.floor(Number(amount) || 0);
    if (value <= 0 || state.coins < value) return false;
    state.coins -= value;
    store.set('cubeCoins', state.coins);
    updateCoinUi(true);
    return true;
  }

  function cellCoords(i) {
    const n = state.n;
    const x = i % n + 1;
    const y = Math.floor(i / n) % n + 1;
    const z = Math.floor(i / (n * n)) + 1;
    return `${x}·${y}·${z}`;
  }

  function hintCandidates() {
    const g = state.game;
    if (!g || g.isOver()) return [];

    const b = g.board;
    if (!b) return [];

    const selected = state.selection ? state.selection.cells : null;
    const list = [];

    for (let i = 0; i < b.total; i++) {
      if (isSlicedAway(i)) continue;
      if (selected && !selected.has(i)) continue;
      if (b.opened[i] || b.flags[i] || b.mine[i]) continue;
      list.push(i);
    }

    return list;
  }

  function isHintCellVisible(i) {
    const mesh = cubeMeshes[i];
    if (!mesh || !canvas || !camera) return false;

    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;

    const point = new THREE.Vector3();
    mesh.getWorldPosition(point);
    point.project(camera);
    if (point.z < -1 || point.z > 1) return false;

    const clientX = rect.left + (point.x + 1) * 0.5 * rect.width;
    const clientY = rect.top + (1 - point.y) * 0.5 * rect.height;
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
      return false;
    }

    const target = resolveTarget(clientX, clientY, 'action');
    return target.type === 'cell' && target.index === i;
  }

  function buyHint() {
    const g = state.game;
    if (!g) return;

    if (g.isOver()) {
      flashStatus('Партия уже завершена');
      return;
    }
    if (!g.board) {
      flashStatus('Сначала откройте любую клетку');
      return;
    }
    if (state.coins < HINT_COST) {
      updateCoinUi();
      flashStatus(`Не хватает монет: нужно ${HINT_COST} 🪙`);
      return;
    }

    const pool = hintCandidates();
    if (!pool.length) {
      flashStatus('Нет доступных безопасных клеток для подсказки');
      return;
    }

    const visiblePool = pool.filter(isHintCellVisible);
    const sourcePool = visiblePool.length ? visiblePool : pool;
    const index = sourcePool[Math.floor(Math.random() * sourcePool.length)];
    if (!spendCoins(HINT_COST)) return;

    Sound.hint();
    const res = doReveal(index);

    if (res.type === 'noop' || !g.board || !g.board.opened[index]) {
      if (g.state === 'playing') {
        addCoins(HINT_COST);
        flashStatus('Подсказка не сработала — монеты возвращены');
      }
      return;
    }

    if (g.state === 'playing') {
      const clue = g.board.num[index] > 0 ? `цифра ${g.board.num[index]}` : 'пусто';
      flashStatus(`💡 Подсказка: клетка ${cellCoords(index)} · ${clue} · −${HINT_COST} 🪙`);
    }
  }

  function refreshHud() {
    const g = state.game;
    const b = g && g.board;

    mineCounterEl.textContent = pad3(g ? g.remaining() : state.mines);
    timerEl.textContent = pad3(g ? g.elapsed() : 0);

    modeInfoEl.textContent = `Куб ${state.n}×${state.n}×${state.n} · ${b ? b.mines : state.mines} мин · 26 соседей`;

    if (!b) {
      statusEl.textContent = 'Первый клик безопасен — откроет зону 3×3×3';
    } else if (g.state === 'playing') {
      statusEl.textContent = `Осталось мин: ${g.remaining()}`;
    } else if (g.state === 'won') {
      statusEl.textContent = `Куб разминирован за ${clock(g.elapsed())}`;
    } else {
      statusEl.textContent = 'Бум! Попробуйте другой маршрут';
    }

    const chips = [bestChip()];

    if (b) {
      chips.push(`<span class="chip chip--accent">🧊 ${b.total} клеток</span>`);
      chips.push(`<span class="chip chip--violet">🔢 числа 1–26</span>`);
    } else {
      chips.push(`<span class="chip chip--accent">🧊 ${state.total} клеток</span>`);
      chips.push('<span class="chip">🛡 Первый клик безопасен</span>');
    }

    statsLineEl.innerHTML = chips.join('');
    updateCoinUi();
  }

  function flashStatus(text) {
    statusEl.textContent = text;
    clearTimeout(flashStatus._t);
    flashStatus._t = setTimeout(refreshHud, 2000);
  }

  function updateSizeButtons() {
    $$('#sizeBar button').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.size) === state.n);
    });
  }

  function updateFlagButton() {
    flagModeBtn.classList.toggle('is-on', state.flagMode);
    flagModeBtn.setAttribute('aria-pressed', state.flagMode ? 'true' : 'false');
    flagModeBtn.innerHTML = state.flagMode ? '🚩 Флажок: вкл' : '🚩 Флажок';
  }

  /* ============================================================
     ОВЕРЛЕИ
     ============================================================ */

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

  function hideOverlay() {
    boardOverlay.hidden = true;
    boardOverlay.innerHTML = '';
  }

  function openModal(html) {
    modalRoot.innerHTML = `<div class="modal">${html}</div>`;
    modalRoot.hidden = false;
  }

  function closeModal() {
    modalRoot.hidden = true;
    modalRoot.innerHTML = '';
  }

  function showFallback(message) {
    boardOverlay.innerHTML = `
      <div class="result">
        <div class="result__icon">🧊</div>
        <h2 class="result__title">3D недоступен</h2>
        <p class="result__sub">${message}</p>
        <div class="result__actions">
          <a class="btn btn--primary" href="index.html">Играть в 2D</a>
        </div>
      </div>`;
    boardOverlay.hidden = false;
  }

  /* ============================================================
     ВВОД
     ============================================================ */

  const pointers = new Map();
  let drag = null;
  let pinchDist = 0;
  let longTimer = null;
  let longFired = false;
  let lastPointer = null;
  let lastHoverAt = 0;

  function pauseRotate() {
    state.pauseRotateUntil = performance.now() + 1500;
    if (state.autoRotate) {
      state.autoRotate = false;
      autoRotateInput.checked = false;
    }
  }

  function radiusLimits() {
    return { min: state.n * 1.7, max: state.n * 6.5 };
  }

  function raycastHits(clientX, clientY) {
    if (!renderer || !state.game) return null;
    if (state.game.isOver()) return null;

    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);

    return raycaster.intersectObjects(cubeMeshes, false)
      .filter((hit) => hit.object.visible !== false);
  }

  /*
   * action — клик: цифра выбирает локальный куб, скрытая клетка открывается/флажится
   * flag   — ПКМ/удержание: только флажок, цифры не выбираются
   * hover  — подсветка цели
   */
  function resolveTarget(clientX, clientY, mode = 'action') {
    const hits = raycastHits(clientX, clientY);
    if (!hits || !hits.length) return { type: 'none' };

    const g = state.game;
    const b = g.board;
    if (!b) return { type: 'cell', index: hits[0].object.userData.i };

    const isFlag = mode === 'flag';
    const isHover = mode === 'hover';
    const sel = state.selection;

    for (let k = 0; k < hits.length; k++) {
      const i = hits[k].object.userData.i;

      if (b.opened[i]) {
        if (b.num[i] > 0) {
          /* открытая цифра — это кнопка локального куба 3×3×3 */
          if (isFlag) return { type: 'none' };
          if (!isHover && sel && sel.center === i) return { type: 'deselect', index: i };
          return { type: 'select', index: i };
        }
        continue; // пустая открытая клетка — стекло, пропускаем
      }

      /* скрытая клетка вне выбранного куба недоступна */
      if (sel && !sel.cells.has(i)) return { type: 'none' };
      return { type: 'cell', index: i };
    }

    return { type: 'none' };
  }

  function updateHover(clientX, clientY) {
    if (!state.game || state.game.isOver()) {
      setHover(-1);
      canvas.style.cursor = 'grab';
      return;
    }

    const t = resolveTarget(clientX, clientY, 'hover');
    if (t.type === 'cell') {
      setHover(t.index, false);
      canvas.style.cursor = 'pointer';
    } else if (t.type === 'select') {
      setHover(t.index, true);
      canvas.style.cursor = 'pointer';
    } else {
      setHover(-1);
      canvas.style.cursor = 'grab';
    }
  }

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    Sound.init();
    Sound.resume();
    pauseRotate();

    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1) {
      drag = {
        id: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        lx: e.clientX,
        ly: e.clientY,
        moved: false,
      };
      longFired = false;

      if (e.pointerType !== 'mouse' && state.game && state.game.board && !state.game.isOver()) {
        const px = e.clientX, py = e.clientY;
        clearTimeout(longTimer);
        longTimer = setTimeout(() => {
          if (drag && !drag.moved) {
            longFired = true;
            const t = resolveTarget(px, py, 'flag');
            if (t.type === 'cell') doFlag(t.index);
            if (navigator.vibrate) navigator.vibrate(14);
          }
        }, 460);
      }
    } else if (pointers.size === 2) {
      const pts = Array.from(pointers.values());
      pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      drag = null;
      clearTimeout(longTimer);
      state.dragging = false;
      stage.classList.remove('is-dragging');
    }
  }

  function onPointerMove(e) {
    lastPointer = { x: e.clientX, y: e.clientY };
    if (pointers.has(e.pointerId)) {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (pointers.size === 2) {
      const pts = Array.from(pointers.values());
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (pinchDist > 0 && d > 0) {
        const lim = radiusLimits();
        state.camera.radius = clamp(state.camera.radius * (pinchDist / d), lim.min, lim.max);
        state.camera.zoomed = true;
      }
      pinchDist = d;
      pauseRotate();
      return;
    }

    if (drag && drag.id === e.pointerId) {
      const dx = e.clientX - drag.lx;
      const dy = e.clientY - drag.ly;
      drag.lx = e.clientX;
      drag.ly = e.clientY;

      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 6) {
        drag.moved = true;
        state.dragging = true;
        stage.classList.add('is-dragging');
        clearTimeout(longTimer);
      }

      if (drag.moved) {
        state.camera.yaw -= dx * 0.0075;
        state.camera.pitch = clamp(state.camera.pitch + dy * 0.0075, -1.45, 1.45);
        setHover(-1);
        pauseRotate();
      }
      return;
    }

    updateHover(e.clientX, e.clientY);
  }

  function onPointerUp(e) {
    const wasDrag = drag;
    pointers.delete(e.pointerId);
    clearTimeout(longTimer);

    if (pointers.size < 2) pinchDist = 0;

    if (wasDrag && wasDrag.id === e.pointerId) {
      drag = null;
      state.dragging = false;
      stage.classList.remove('is-dragging');

      if (!wasDrag.moved && !longFired) {
        const t = resolveTarget(e.clientX, e.clientY, 'action');
        if (t.type === 'select') {
          selectLocalCube(t.index);
        } else if (t.type === 'deselect') {
          clearSelection();
        } else if (t.type === 'cell') {
          if (state.flagMode) doFlag(t.index);
          else doOpen(t.index);
        }
      }
      updateHover(e.clientX, e.clientY);
    }

    longFired = false;
  }

  function onPointerCancel(e) {
    pointers.delete(e.pointerId);
    clearTimeout(longTimer);
    if (pointers.size < 2) pinchDist = 0;
    drag = null;
    state.dragging = false;
    stage.classList.remove('is-dragging');
  }

  /* ============================================================
     ПОДЕЛИТЬСЯ
     ============================================================ */

  function shareText() {
    const g = state.game;
    const won = g && g.state === 'won';
    const sec = g ? g.elapsed() : 0;
    return [
      '🧊 САПЁР 3D',
      `Куб ${state.n}×${state.n}×${state.n} · ${state.mines} мин · 26 соседей`,
      `${won ? '🏆' : '💥'} ${clock(sec)}`,
    ].join('\n');
  }

  async function doShare() {
    const text = shareText();
    try {
      if (navigator.share) {
        await navigator.share({ text });
        return;
      }
    } catch (e) { /* ignore */ }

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

  /* ============================================================
     ПРАВИЛА
     ============================================================ */

  function showHelp() {
    openModal(`
      <div class="modal__head">
        <div>
          <h2 class="modal__title">Сапёр 3D</h2>
          <p class="modal__sub">Куб из кубиков: у каждой клетки до 26 соседей</p>
        </div>
        <button type="button" class="modal__close" data-action="close-modal" aria-label="Закрыть">✕</button>
      </div>
      <div class="modal__body">
        <p>Поле — куб ${state.n}×${state.n}×${state.n}. Внутри спрятаны мины. Число на открытом кубике показывает, сколько мин находится среди его соседей — от 1 до 26.</p>

        <div class="cube-help-grid">
          <div class="cube-help-card"><b>1–8</b>мало мин вокруг</div>
          <div class="cube-help-card"><b>9–17</b>средняя плотность</div>
          <div class="cube-help-card"><b>18–26</b>почти всё вокруг заминировано</div>
          <div class="cube-help-card"><b>0</b>пустая клетка, открывает соседей</div>
        </div>

        <h3>Управление</h3>
        <ul>
          <li><kbd>ЛКМ</kbd> — открыть скрытый кубик. Открытая пустая клетка (0) пропускает клик вглубь.</li>
          <li><kbd>Клик по цифре</kbd> — выделить локальный куб 3×3×3. Внутри него можно открывать клетки и ставить флажки, остальные клетки временно недоступны. Повторный клик по цифре, <kbd>Esc</kbd> или <kbd>×</kbd> снимает выделение.</li>
          <li><kbd>🪙 Монеты</kbd> — игровая валюта. За победу начисляется <kbd>15</kbd> / <kbd>25</kbd> / <kbd>40</kbd> монет для кубов 4³ / 5³ / 6³. Баланс сохраняется между играми.</li>
          <li><kbd>💡 Подсказка</kbd> — после первого открытия стоит <kbd>10</kbd> монет и открывает ровно одну случайную безопасную клетку в видимой области. Если выбран локальный куб 3×3×3, подсказка ищет клетку внутри него.</li>
          <li><kbd>Срез</kbd> — ползунок скрывает внешние слои с выбранной стороны (X/Y/Z), чтобы добраться до внутренних кубиков. <kbd>0</kbd> — срез выключен.</li>
          <li><kbd>ПКМ</kbd> — поставить или снять флажок.</li>
          <li>Перетаскивание мышью — вращать куб, колесо — приближать и отдалять.</li>
          <li>На телефоне: тап — открыть, удержание — флажок, два пальца — масштаб.</li>
        </ul>

        <h3>Правила</h3>
        <ul>
          <li>Первый клик безопасен: он открывает зону 3×3×3.</li>
          <li>Открывайте кубики, пока не останутся только мины. Все безопасные клетки открыты — победа.</li>
          <li>Флажок можно ставить на скрытый кубик. Он блокирует случайное открытие.</li>
          <li>Ошибка на мине заканчивает игру и показывает все мины.</li>
        </ul>

        <h3>Зачем куб</h3>
        <p>В 2D у клетки 8 соседей, в 3D — 26. Поэтому числа здесь больше, а думать нужно объёмно: слой за слоем, грань за гранью.</p>
      </div>
    `);
  }

  /* ============================================================
     СОБЫТИЯ
     ============================================================ */

  function bindEvents() {
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);
    canvas.addEventListener('pointerleave', () => {
      lastPointer = null;
      if (!drag) setHover(-1);
    });

    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      pauseRotate();
      const t = resolveTarget(e.clientX, e.clientY, 'flag');
      if (t.type === 'cell') doFlag(t.index);
    });

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      pauseRotate();
      const lim = radiusLimits();
      const k = Math.exp(e.deltaY * 0.0012);
      state.camera.radius = clamp(state.camera.radius * k, lim.min, lim.max);
      state.camera.zoomed = true;
    }, { passive: false });

    /* размер */
    $$('#sizeBar button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const n = Number(btn.dataset.size);
        if (n === state.n) return;
        newGame(n);
      });
    });

    /* автовращение */
    autoRotateInput.checked = state.autoRotate;
    autoRotateInput.addEventListener('change', () => {
      state.autoRotate = autoRotateInput.checked;
    });

    /* подсказка */
    if (hintBtn) hintBtn.addEventListener('click', buyHint);

    /* срез */
    if (sliceSides) {
      $$('button[data-side]', sliceSides).forEach((btn) => {
        btn.addEventListener('click', () => {
          setSlice(btn.dataset.side, state.slice.depth || 1);
        });
      });
    }
    if (sliceRange) {
      sliceRange.addEventListener('input', () => {
        setSlice(state.slice.side, Number(sliceRange.value));
      });
    }

    /* флажок */
    flagModeBtn.addEventListener('click', () => {
      state.flagMode = !state.flagMode;
      updateFlagButton();
    });

    /* снять локальный куб */
    if (clearSelectionBtn) {
      clearSelectionBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearSelection();
      });
    }

    /* сброс камеры */
    resetViewBtn.addEventListener('click', () => {
      state.camera.yaw = -0.65;
      state.camera.pitch = 0.48;
      fitRadius(state.n);
      pauseRotate();
    });

    /* новая игра */
    restartBtn.addEventListener('click', () => {
      newGame(state.n);
      pauseRotate();
    });

    /* звук */
    soundBtn.textContent = state.sound ? '🔊' : '🔇';
    soundBtn.classList.toggle('is-off', !state.sound);
    Sound.on = state.sound;
    soundBtn.addEventListener('click', () => {
      state.sound = !state.sound;
      Sound.on = state.sound;
      store.set('cubeSound', state.sound);
      soundBtn.textContent = state.sound ? '🔊' : '🔇';
      soundBtn.classList.toggle('is-off', !state.sound);
      soundBtn.setAttribute('aria-label', state.sound ? 'Выключить звук' : 'Включить звук');
      if (state.sound) { Sound.init(); Sound.resume(); Sound.flag(true); }
    });

    /* правила */
    $('#helpBtn').addEventListener('click', showHelp);

    /* оверлей результата */
    boardOverlay.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;

      if (btn.dataset.action === 'again') {
        hideOverlay();
        newGame(state.n);
      } else if (btn.dataset.action === 'share') {
        doShare();
      }
    });

    /* модалка */
    modalRoot.addEventListener('click', (e) => {
      if (e.target === modalRoot) { closeModal(); return; }
      if (e.target.closest('[data-action="close-modal"]')) closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!modalRoot.hidden) {
        closeModal();
      } else if (state.selection) {
        clearSelection();
      }
    });

    /* таймер */
    setInterval(() => {
      const g = state.game;
      if (g && g.state === 'playing') timerEl.textContent = pad3(g.elapsed());
    }, 100);
  }

  /* ============================================================
     СТАРТ
     ============================================================ */

  function init() {
    const saved = parseInt(store.get('cubeSize', 5), 10);
    state.n = SIZES[saved] ? saved : 5;
    state.mines = SIZES[state.n].mines;
    state.total = state.n ** 3;

    if (!initThree()) {
      showFallback('Браузер не смог создать WebGL-контекст. Попробуйте другой браузер или включите аппаратное ускорение.');
      return;
    }

    bindEvents();
    updateFlagButton();
    newGame(state.n);
    updateSizeButtons();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
