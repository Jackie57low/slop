
(function () {
  "use strict";

  const DIFFICULTIES = {
    beginner:     { cols: 9,  rows: 9,  mines: 10 },
    intermediate: { cols: 16, rows: 16, mines: 40 },
    expert:       { cols: 30, rows: 30, mines: 99 }
  };
  const STORAGE_KEY = "minesweeper.scores.v1";

  // ---------- State ----------
  let state = null;

  function freshState(diffKey) {
    const d = DIFFICULTIES[diffKey];
    return {
      diffKey,
      cols: d.cols,
      rows: d.rows,
      mines: d.mines,
      grid: Array.from({ length: d.cols * d.rows }, () => ({
        mine: false, flag: false, revealed: false, num: 0
      })),
      started: false,   // timer starts on first reveal
      over: false,
      paused: false,
      flagsUsed: 0,
      revealedSafe: 0,
      safeTotal: d.cols * d.rows - d.mines,
      // timing (ms)
      elapsedMs: 0,
      tStart: null,     // performance.now() when current segment began
      timerId: null,
      dom: []
    };
  }

  // ---------- DOM refs ----------
  const board = document.getElementById("board");
  const boardWrap = document.getElementById("boardWrap");
  const msg = document.getElementById("msg");
  const timerEl = document.getElementById("timer");
  const flagsEl = document.getElementById("flags");
  const bestEl = document.getElementById("best");
  const btnPause = document.getElementById("btnPause");
  const btnRestart = document.getElementById("btnRestart");
  const selDiff = document.getElementById("difficulty");
  const scoresOl = document.getElementById("scores");
  const scoresEmpty = document.getElementById("scoresEmpty");
  const btnClearScores = document.getElementById("btnClearScores");

  // ---------- Helpers ----------
  function fmt(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    return m + ":" + String(s % 60).padStart(2, "0");
  }

  function loadScores() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {}; } catch (e) { return {}; }
  }

  function saveScores(data) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (e) { /* private mode */ }
  }

  function allSorted(diffKey) {
    // merge across difficulties, sorted fastest first, capped at top 5
    const data = loadScores();
    return Object.values(data)
      .flat()
      .sort((a, b) => a.ms - b.ms || a.ts - b.ts)
      .slice(0, 5);
  }

  function updateBest() {
    const list = allSorted(state.diffKey); // note: mixes difficulties; we want same-difficulty only:
    const mine = (loadScores()[state.diffKey] || [])[0];
    bestEl.textContent = mine ? fmt(mine.ms) : "–";
  }

  function renderLeaderboard() {
    scoresOl.innerHTML = "";
    const list = allSorted(null);
    scoresEmpty.style.display = list.length ? "none" : "block";
    btnClearScores.style.display = list.length ? "inline-block" : "none";
    list.forEach(function (s, i) {
      const li = document.createElement("li");
      li.innerHTML =
        '<span><b>' + (i + 1) + '.</b> ' + fmt(s.ms) + '</span>' +
        '<span class="scoreMeta">' + s.diff.replace(/\b\w/g, c => c.toUpperCase()) +
        ' · ' + new Date(s.ts).toLocaleDateString() + '</span>';
      scoresOl.appendChild(li);
    });
  }

  function renderStats() {
    timerEl.textContent = fmt(state.elapsedMs);
    flagsEl.textContent = state.mines - state.flagsUsed;
    updateBest();
  }

  // ---------- Board building & rendering ----------
  function cellSizeFor(diffKey) {
    return { beginner: 36, intermediate: 28, expert: 21 }[diffKey];
  }

  function buildBoard() {
    const px = cellSizeFor(state.diffKey);
    board.style.gridTemplateColumns = "repeat(" + state.cols + ", " + px + "px)";
    board.innerHTML = "";
    state.dom = [];
    for (let i = 0; i < state.grid.length; i++) {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "cell";
      el.dataset.i = i;
      el.style.width = px + "px";
      el.style.height = px + "px";
      el.setAttribute("aria-label", "cell " + (i + 1));
      board.appendChild(el);
      state.dom.push(el);
    }
  }

  function paintCell(i) {
    const c = state.grid[i];
    const el = state.dom[i];
    el.className = "cell";
    if (c.revealed || c.mineRevealed) {
      el.classList.add("revealed");
      if (c.mine) {
        el.textContent = "💣";
        el.classList.add("mine");
      } else if (c.num > 0) {
        el.textContent = c.num;
        el.classList.add("n" + c.num);
      } else {
        el.textContent = "";
      }
    } else if (c.flag) {
      el.classList.add("flag");
      el.textContent = "⚑";
    } else {
      el.textContent = "";
    }
  }

  // ---------- Game logic ----------
  function neighbors(i) {
    const x = i % state.cols, y = Math.floor(i / state.cols);
    const out = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < state.cols && ny >= 0 && ny < state.rows) out.push(ny * state.cols + nx);
    }
    return out;
  }

  function placeMines(safeIdx) {
    const pool = [];
    for (let i = 0; i < state.grid.length; i++) if (i !== safeIdx) pool.push(i);
    // Fisher–Yates pick
    for (let k = 0; k < state.mines; k++) {
      const j = Math.floor(Math.random() * pool.length);
      const idx = pool[j];
      pool.splice(j, 1);
      state.grid[idx].mine = true;
    }
    for (let i = 0; i < state.grid.length; i++) {
      if (!state.grid[i].mine) continue;
      let n = 0;
      neighbors(i).forEach(nb => { if (state.grid[nb].mine) n++; });
      state.grid[i].num = n; // unused for mines but harmless
    }
    for (let i = 0; i < state.grid.length; i++) {
      if (state.grid[i].mine) continue;
      neighbors(i).forEach(nb => { if (state.grid[nb].mine) state.grid[i].num++; });
    }
  }

  function floodOpen(startIdx) {
    const stack = [startIdx];
    while (stack.length) {
      const i = stack.pop();
      const c = state.grid[i];
      if (c.revealed || c.mine) continue;
      c.revealed = true;
      state.revealedSafe++;
      paintCell(i);
      if (c.num === 0) {
        neighbors(i).forEach(nb => { if (!state.grid[nb].revealed && !state.grid[nb].mine) stack.push(nb); });
      }
    }
  }

  function checkWin() {
    return state.revealedSafe >= state.safeTotal;
  }

  function onCellClick(e) {
    if (state.over || state.paused) return;
    const i = Number(e.target.dataset.i);
    const c = state.grid[i];
    if (c.revealed || c.mineRevealed || c.flag) return;

    if (!state.started) {           // first click: place mines + start timer
      state.started = true;
      placeMines(i);
      btnPause.disabled = false;
      startTimer();
    }

    if (c.mine) {
      c.revealed = true;
      c.mineRevealed = true;
      paintCell(i);
      gameOver(false, "💥 Boom! You hit a mine.");
      return;
    }

    floodOpen(i);
    if (checkWin()) {
      gameOver(true, "🎉 Cleared in " + fmt(state.elapsedMs) + "!");
    } else {
      paintCellAll();
    }
  }

  function paintCellAll() {
    for (let i = 0; i < state.grid.length; i++) if (!state.grid[i].revealed && !state.grid[i].flag) paintCell(i);
  }

  function onContextMenu(e) {
    e.preventDefault();
    const cell = e.target.closest(".cell");
    if (!cell || state.over || state.paused) return;
    const i = Number(cell.dataset.i);
    const c = state.grid[i];
    if (c.revealed || c.mineRevealed) return;
    c.flag = !c.flag;
    if (c.flag) {
      if (!state.started) { /* first flag before any reveal: allow, timer starts on reveal */ }
      state.flagsUsed++; // counted when set
    } else {
      state.flagsUsed--; // safe: flags only toggle on unrevealed cells; simple accounting below
    }
    paintCell(i);
    renderStats();
  }

  function gameOver(won, message) {
    state.over = true;
    stopTimer(true);
    board.classList.add("over");
    btnPause.disabled = true;
    msg.textContent = message;
    msg.className = won ? "win" : "lose";
    if (!won) {   // reveal all mines
      for (let i = 0; i < state.grid.length; i++) {
        const c = state.grid[i];
        if (c.mine && !c.revealed) { c.mineRevealed = true; paintCell(i); }
      }
    } else {
      saveScore();
    }
    renderStats();
  }

  function saveScore() {
    const data = loadScores();
    if (!data[state.diffKey]) data[state.diffKey] = [];
    data[state.diffKey].push({ ms: state.elapsedMs, ts: Date.now() });
    data[state.diffKey] = data[state.diffKey].sort((a, b) => a.ms - b.ms || a.ts - b.ts).slice(0, 10);
    saveScores(data);
    const rank = allSorted(null).findIndex(s => s.ms === state.elapsedMs && s.ts > 0);
    msg.textContent = "🎉 Cleared in " + fmt(state.elapsedMs) + (rank >= 0 ? " — top-5 time!" : "!");
    msg.className = "win";
    renderLeaderboard();
  }

  // ---------- Timer ----------
  function startTimer() {
    state.tStart = performance.now();
    if (!state.timerId) state.timerId = setInterval(tick, 250);
  }

  function tick() {
    if (state.paused || !state.started) return;
    const now = performance.now();
    state.elapsedMs = now - state.tStart + (state.pausedOffset || 0);
    timerEl.textContent = fmt(state.elapsedMs);
  }

  function stopTimer(finalize) {
    if (state.timerId) { clearInterval(state.timerId); state.timerId = null; }
    if (finalize && !state.over) {
      const now = performance.now();
      state.elapsedMs = now - state.tStart + (state.pausedOffset || 0);
      timerEl.textContent = fmt(state.elapsedMs);
    }
  }

  function pauseGame() {
    if (!state.started || state.over || state.paused) return;
    state.paused = true;
    const now = performance.now();
    state.pausedOffset = (state.pausedOffset || 0) + (now - state.tStart);
    state.tStart = null;
    stopTimer(false);
    timerEl.textContent = fmt(state.elapsedMs); // frozen display
    boardWrap.classList.add("paused");
    btnPause.textContent = "▶ Resume";
    msg.textContent = "⏸ Game paused — your time is frozen.";
  }

  function resumeGame() {
    if (!state.paused || state.over) return;
    state.paused = false;
    boardWrap.classList.remove("paused");
    btnPause.textContent = "⏸ Pause";
    msg.textContent = "";
    state.tStart = performance.now();
    startTimer();
  }

  // ---------- New game ----------
  function newGame(diffKey) {
    if (state && state.timerId) clearInterval(state.timerId);
    state = freshState(diffKey);
    board.classList.remove("over");
    boardWrap.classList.remove("paused");
    buildBoard();
    paintCellAll();
    btnPause.disabled = true;
    btnPause.textContent = "⏸ Pause";
    msg.textContent = "Left-click to reveal · Right-click to flag ⚑ (timer starts on your first click)";
    msg.className = "";
    renderStats();
    flagsEl.textContent = state.mines; // shows remaining flags before first click
  }

  function togglePause() {
    if (btnPause.textContent.includes("Resume") && state.paused) resumeGame();
    else pauseGame();
  }

  // ---------- Wire up events (delegated on the board) ----------
  board.addEventListener("click", onCellClick);
  board.addEventListener("contextmenu", onContextMenu);
  btnPause.addEventListener("click", togglePause);
  btnRestart.addEventListener("click", () => newGame(selDiff.value));
  selDiff.addEventListener("change", () => newGame(selDiff.value));
  btnClearScores.addEventListener("click", function () {
    if (!confirm("Delete all high scores?")) return;
    saveScores({});
    renderLeaderboard();
    updateBest();
  });

  renderLeaderboard();
  newGame("beginner");
})();
