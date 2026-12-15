/**
 * main.js — Tug of Market UI + Demo-mode game engine.
 *
 * Demo mode is a complete in-browser simulation: you, a bot rival on the
 * opposite side, and a simulated crowd. It mirrors the GameState shape in
 * chain.js so the UI code is identical when the real Ephemeral Rollup state
 * replaces the local engine.
 *
 * Chain mode: Phantom connect + devnet balance are real (chain.js), wired
 * to the deployed devnet program + MagicBlock ER (devnet-as).
 */
import * as chain from "./chain.js";
import { PriceFeed, formatPrice, formatDelta } from "./price.js";

const $ = (id) => document.getElementById(id);
const els = {
  arena: $("arena"), stage: $("stage"), rope: $("rope"), ropeFlag: $("ropeFlag"),
  teamLong: $("teamLong"), teamShort: $("teamShort"), floatLayer: $("floatLayer"),
  stageVerdict: $("stageVerdict"),
  scoreLong: $("scoreLong"), scoreShort: $("scoreShort"),
  tapsLong: $("tapsLong"), tapsShort: $("tapsShort"),
  potValue: $("potValue"), clock: $("clock"), roundLabel: $("roundLabel"),
  priceNow: $("priceNow"), priceStart: $("priceStart"), priceEnd: $("priceEnd"),
  priceDelta: $("priceDelta"), priceSourcePill: $("priceSourcePill"),
  tensionLong: $("tensionLong"), tensionShort: $("tensionShort"), tensionNeedle: $("tensionNeedle"),
  pickLong: $("pickLong"), pickShort: $("pickShort"),
  tapBtn: $("tapBtn"), tapBtnSub: $("tapBtnSub"),
  yourTaps: $("yourTaps"), combo: $("combo"), yourShare: $("yourShare"), walletInfo: $("walletInfo"),
  durationSelect: $("durationSelect"), startBtn: $("startBtn"), resetBtn: $("resetBtn"), soundBtn: $("soundBtn"),
  modeDemo: $("modeDemo"), modeChain: $("modeChain"), modeNote: $("modeNote"),
  walletBtn: $("walletBtn"), walletBanner: $("walletBanner"),
  feed: $("feed"), leaderboard: $("leaderboard"), leaderboardSub: $("leaderboardSub"),
  overlay: $("settleOverlay"), settleEmoji: $("settleEmoji"), settleTitle: $("settleTitle"),
  settleSub: $("settleSub"), settleStart: $("settleStart"), settleEnd: $("settleEnd"),
  settleMove: $("settleMove"), settlePot: $("settlePot"), settleRope: $("settleRope"),
  settleYou: $("settleYou"), settleSplit: $("settleSplit"), settleChainNote: $("settleChainNote"),
  settleAgain: $("settleAgain"), settleClose: $("settleClose"),
  confetti: $("confetti"),
};

const TAP_POINTS = 10;
const CROWD = [
  { name: "degen.sol", emoji: "🦊" },
  { name: "bear.sol", emoji: "🐻" },
  { name: "froggy", emoji: "🐸" },
  { name: "shorty", emoji: "🦉" },
  { name: "moonbag", emoji: "🌙" },
  { name: "rektagain", emoji: "💀" },
];
const LB_KEY = "tug-of-market-leaderboard-v1";

/* ---------------- state ---------------- */
let mode = "demo"; // "demo" | "chain"
let mySide = "long";
let soundOn = true;
let wallet = null; // { publicKey, balanceSol }

const priceFeed = new PriceFeed();

function freshState(roundNo = 0) {
  return {
    phase: "idle", // idle | running | settled
    rope: 0, pot: 0,
    scoreLong: 0, scoreShort: 0, tapsLong: 0, tapsShort: 0,
    endsAt: null, durationMs: 120000,
    priceStart: null, priceEnd: null, winner: null,
    players: [],
    roundNo,
  };
}
let state = freshState();
let botTimers = [];
let comboStreak = 0;
let lastTapAt = 0;
let combo = 1;

function buildPlayers() {
  const rivalSide = mySide === "long" ? "short" : "long";
  const players = [
    { id: "you", name: wallet ? chain.shortAddress(wallet.publicKey) : "you", emoji: "🫵", side: mySide, taps: 0, points: 0, isYou: true },
    { id: "rival", name: "rival-bot", emoji: "🤖", side: rivalSide, taps: 0, points: 0, isYou: false, isRival: true },
  ];
  // Crowd splits across both sides so the pot always has winners to pay.
  CROWD.forEach((c, i) => {
    players.push({
      id: `crowd-${i}`, name: c.name, emoji: c.emoji,
      side: i % 2 === 0 ? mySide : rivalSide,
      taps: 0, points: 0, isYou: false,
    });
  });
  return players;
}
const me = () => state.players.find((p) => p.isYou);

/* ---------------- leaderboard (demo: localStorage) ---------------- */
function loadLeaderboard() {
  try {
    const raw = localStorage.getItem(LB_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* storage unavailable — fall through to seed */ }
  return {
    "degen.sol": { points: 1240, wins: 3, rounds: 5 },
    "bear.sol": { points: 980, wins: 2, rounds: 5 },
    "froggy": { points: 760, wins: 2, rounds: 4 },
    "rival-bot": { points: 640, wins: 1, rounds: 4 },
    "shorty": { points: 410, wins: 1, rounds: 3 },
  };
}
let leaderboardData = loadLeaderboard();
function saveLeaderboard() {
  try { localStorage.setItem(LB_KEY, JSON.stringify(leaderboardData)); } catch { /* ignore */ }
}
function renderLeaderboard() {
  const rows = Object.entries(leaderboardData)
    .sort((a, b) => b[1].points - a[1].points)
    .slice(0, 8);
  const myName = wallet ? chain.shortAddress(wallet.publicKey) : "you (demo)";
  els.leaderboard.innerHTML = rows.length
    ? rows.map(([name, d], i) => `
      <li class="${name === myName ? "is-you" : ""}">
        <span class="lb__rank">${i === 0 ? "👑" : i + 1}</span>
        <span class="lb__name">${escapeHtml(name)}</span>
        <span class="panel__sub">${d.wins}W/${d.rounds}R</span>
        <span class="lb__pts">${d.points.toLocaleString()} pts</span>
      </li>`).join("")
    : `<li class="feed__empty">No settled rounds yet.</li>`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------------- banner ---------------- */
function showBanner(html, kind = "") {
  els.walletBanner.innerHTML = html;
  els.walletBanner.className = `banner${kind ? ` banner--${kind}` : ""}`;
  els.walletBanner.hidden = false;
}
function hideBanner() { els.walletBanner.hidden = true; }

/* ---------------- sound (tiny WebAudio blips, no assets) ---------------- */
let audioCtx = null;
function blip(freq, dur = 0.07, type = "triangle", gain = 0.05) {
  if (!soundOn) return;
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type; osc.frequency.value = freq;
    g.gain.setValueAtTime(gain, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
    osc.connect(g).connect(audioCtx.destination);
    osc.start(); osc.stop(audioCtx.currentTime + dur);
  } catch { /* audio is decoration only */ }
}
function winSound() { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => blip(f, 0.16, "triangle", 0.07), i * 110)); }
function loseSound() { [392, 330, 262].forEach((f, i) => setTimeout(() => blip(f, 0.18, "sawtooth", 0.035), i * 140)); }

/* ---------------- confetti (canvas, no dependency) ---------------- */
const confettiCtx = els.confetti.getContext("2d");
let confettiParts = [];
function sizeConfetti() { els.confetti.width = innerWidth; els.confetti.height = innerHeight; }
addEventListener("resize", sizeConfetti); sizeConfetti();
function launchConfetti(side) {
  const colors = side === "long"
    ? ["#22e58a", "#7df0bd", "#ffc94d", "#ffffff"]
    : ["#ff4d6d", "#ff9db1", "#ffc94d", "#ffffff"];
  for (let i = 0; i < 160; i++) {
    confettiParts.push({
      x: Math.random() * els.confetti.width,
      y: -20 - Math.random() * els.confetti.height * 0.35,
      vx: (Math.random() - 0.5) * 3.2, vy: 2.2 + Math.random() * 3.4,
      w: 6 + Math.random() * 7, h: 8 + Math.random() * 9,
      rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
      color: colors[i % colors.length],
    });
  }
  requestAnimationFrame(confettiTick);
}
function confettiTick() {
  confettiCtx.clearRect(0, 0, els.confetti.width, els.confetti.height);
  confettiParts = confettiParts.filter((p) => p.y < els.confetti.height + 30);
  for (const p of confettiParts) {
    p.x += p.vx; p.y += p.vy; p.vy += 0.045; p.rot += p.vr;
    confettiCtx.save();
    confettiCtx.translate(p.x, p.y); confettiCtx.rotate(p.rot);
    confettiCtx.fillStyle = p.color;
    confettiCtx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
    confettiCtx.restore();
  }
  if (confettiParts.length) requestAnimationFrame(confettiTick);
  else confettiCtx.clearRect(0, 0, els.confetti.width, els.confetti.height);
}

/* ---------------- demo engine ---------------- */
function applyTap(player, { isComboTap = false } = {}) {
  if (state.phase !== "running") return;
  const pts = TAP_POINTS * (player.isYou ? combo : 1);
  player.taps += 1;
  player.points += pts;
  state.pot += pts;
  if (player.side === "long") { state.scoreLong += pts; state.tapsLong += 1; }
  else { state.scoreShort += pts; state.tapsShort += 1; }

  const dir = player.side === "long" ? 1 : -1;
  const pull = (player.isYou ? 0.85 + 0.3 * combo : 0.75) * (0.8 + Math.random() * 0.45);
  state.rope = Math.max(-100, Math.min(100, state.rope + dir * pull));

  addFeed(player, pts);
  floatPoints(player, pts);
  heave(player.side);
  bumpPot();
  if (player.isYou) {
    blip(340 + combo * 90 + Math.random() * 40, 0.06);
    els.stage.classList.remove("is-shaking");
    void els.stage.offsetWidth; // restart animation
    els.stage.classList.add("is-shaking");
  } else if (isComboTap) {
    blip(220, 0.05, "triangle", 0.02);
  }
  render();
}

function scheduleBots() {
  stopBots();
  for (const player of state.players) {
    if (player.isYou) continue;
    const baseMs = player.isRival ? 620 : 1500;
    const loop = () => {
      if (state.phase !== "running") return;
      applyTap(player);
      const msLeft = state.endsAt - Date.now();
      const frenzy = msLeft < 15000 ? 0.55 : 1; // end-of-round scramble
      const next = baseMs * frenzy * (0.55 + Math.random() * 0.95);
      botTimers.push(setTimeout(loop, next));
    };
    botTimers.push(setTimeout(loop, 350 + Math.random() * baseMs));
  }
}
function stopBots() { botTimers.forEach(clearTimeout); botTimers = []; }

function startRound() {
  hideBanner();
  els.overlay.hidden = true;
  els.stageVerdict.hidden = true;
  state = freshState(state.roundNo + 1);
  state.phase = "running";
  state.durationMs = Number(els.durationSelect.value) * 1000;
  state.endsAt = Date.now() + state.durationMs;
  state.priceStart = priceFeed.current();
  state.players = buildPlayers();
  combo = 1; comboStreak = 0; lastTapAt = 0;
  els.feed.innerHTML = "";
  addFeedSystem(`Round ${state.roundNo} started — SOL ${formatPrice(state.priceStart)}. Pull!`);
  setControlsForPhase();
  scheduleBots();
  blip(660, 0.12, "triangle", 0.06);
  render();
}

function settleRound() {
  stopBots();
  state.phase = "settled";
  state.priceEnd = priceFeed.current();
  const moved = state.priceEnd - state.priceStart;
  // Market decides. Exact tie → rope leader takes it (documented in UI copy).
  state.winner = moved > 0 ? "long" : moved < 0 ? "short" : state.rope >= 0 ? "long" : "short";

  const winners = state.players.filter((p) => p.side === state.winner && p.points > 0);
  const winnerPoints = winners.reduce((s, p) => s + p.points, 0) || 1;
  const split = winners
    .map((p) => ({ player: p, payout: Math.floor((state.pot * p.points) / winnerPoints) }))
    .sort((a, b) => b.payout - a.payout);

  // Persist demo leaderboard.
  for (const p of state.players) {
    const key = p.isYou ? (wallet ? chain.shortAddress(wallet.publicKey) : "you (demo)") : p.name;
    leaderboardData[key] ||= { points: 0, wins: 0, rounds: 0 };
    leaderboardData[key].rounds += 1;
  }
  for (const { player, payout } of split) {
    const key = player.isYou ? (wallet ? chain.shortAddress(wallet.publicKey) : "you (demo)") : player.name;
    leaderboardData[key].points += payout;
    leaderboardData[key].wins += 1;
  }
  saveLeaderboard();
  renderLeaderboard();

  const youWon = me()?.side === state.winner;
  const yourPayout = split.find((s) => s.player.isYou)?.payout || 0;

  els.stageVerdict.hidden = false;
  els.stageVerdict.className = `stage__verdict is-${state.winner}`;
  els.stageVerdict.textContent = `${state.winner === "long" ? "▲ LONG" : "▼ SHORT"} WINS THE POT!`;

  els.settleEmoji.textContent = youWon ? "🏆" : "🪢";
  els.settleTitle.textContent = `${state.winner.toUpperCase()} wins!`;
  els.settleTitle.className = `settle__title is-${state.winner}`;
  els.settleSub.textContent = moved === 0
    ? "SOL ended exactly flat — the rope leader takes the pot."
    : `SOL ${moved > 0 ? "rose" : "fell"} over the round, so ${state.winner.toUpperCase()} splits the pot.`;
  els.settleStart.textContent = formatPrice(state.priceStart);
  els.settleEnd.textContent = formatPrice(state.priceEnd);
  els.settleMove.textContent = formatDelta(state.priceStart, state.priceEnd);
  els.settleMove.style.color = moved >= 0 ? "var(--long)" : "var(--short)";
  els.settlePot.textContent = `${state.pot.toLocaleString()} pts`;
  els.settleRope.textContent = state.rope === 0 ? "dead center"
    : `${Math.abs(Math.round(state.rope))}% ${state.rope > 0 ? "LONG" : "SHORT"}`;
  els.settleYou.textContent = youWon ? `+${yourPayout.toLocaleString()} pts 🎉` : "0 pts — rekt";
  els.settleYou.style.color = youWon ? "var(--long)" : "var(--short)";
  els.settleSplit.innerHTML = split.length
    ? split.map(({ player, payout }, i) => `
      <li class="${player.isYou ? "is-you" : ""}">
        <span class="lb__rank">${i + 1}</span>
        <span>${player.emoji}</span>
        <span class="lb__name">${escapeHtml(player.name)}${player.isYou ? " (you)" : ""}</span>
        <span class="panel__sub">${player.taps} taps</span>
        <span class="lb__pts">+${payout.toLocaleString()} pts</span>
      </li>`).join("")
    : `<li class="feed__empty">No active pullers on the winning side.</li>`;
  els.settleChainNote.textContent = mode === "demo"
    ? "Demo settle: pot split computed locally, leaderboard saved in your browser. On-chain, this same split is computed by the program and committed to Solana devnet."
    : "On-chain settle is stubbed in js/chain.js until the Anchor program IDL exists.";
  els.overlay.hidden = false;

  if (youWon) { launchConfetti(state.winner); winSound(); } else loseSound();
  setControlsForPhase();
  render();
}

function resetRound() {
  stopBots();
  state = freshState(state.roundNo);
  state.players = buildPlayers();
  els.overlay.hidden = true;
  els.stageVerdict.hidden = true;
  els.feed.innerHTML = `<li class="feed__empty">No taps yet. Start a round and pull!</li>`;
  setControlsForPhase();
  render();
}

/* ---------------- feed / floats / heave ---------------- */
function addFeed(player, pts) {
  els.feed.querySelector(".feed__empty")?.remove();
  const li = document.createElement("li");
  li.className = `is-${player.side}${player.isYou ? " is-you" : ""}`;
  li.innerHTML = `<span class="feed__who">${player.emoji} ${escapeHtml(player.name)} pulled ${player.side.toUpperCase()}</span>
                  <span class="feed__pts">+${pts} pts</span>`;
  els.feed.prepend(li);
  while (els.feed.children.length > 9) els.feed.lastElementChild.remove();
}
function addFeedSystem(text) {
  els.feed.querySelector(".feed__empty")?.remove();
  const li = document.createElement("li");
  li.innerHTML = `<span class="feed__who">⚑ ${escapeHtml(text)}</span>`;
  els.feed.prepend(li);
}
function floatPoints(player, pts) {
  const el = document.createElement("div");
  el.className = `float-pts float-pts--${player.side}`;
  el.textContent = `+${pts}`;
  const flagPct = 50 + state.rope * 0.38;
  el.style.left = `calc(${flagPct}% + ${(Math.random() - 0.5) * 70}px)`;
  el.style.top = `${38 + Math.random() * 14}%`;
  els.floatLayer.appendChild(el);
  setTimeout(() => el.remove(), 900);
}
function heave(side) {
  const team = side === "long" ? els.teamLong : els.teamShort;
  const pullers = team.querySelectorAll(".puller");
  const p = pullers[Math.floor(Math.random() * pullers.length)];
  p.classList.remove("is-heaving");
  void p.offsetWidth;
  p.classList.add("is-heaving");
}
function bumpPot() {
  const pot = els.potValue.closest(".pot");
  pot.classList.remove("is-bumped");
  void pot.offsetWidth;
  pot.classList.add("is-bumped");
}

/* ---------------- rendering ---------------- */
function fmtClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function render() {
  els.scoreLong.textContent = state.scoreLong.toLocaleString();
  els.scoreShort.textContent = state.scoreShort.toLocaleString();
  els.tapsLong.textContent = state.tapsLong;
  els.tapsShort.textContent = state.tapsShort;
  els.potValue.textContent = state.pot.toLocaleString();

  const flagPct = 50 + state.rope * 0.38; // flag travels 12%…88% of the rope
  els.ropeFlag.style.left = `${flagPct}%`;
  els.ropeFlag.className = `rope__flag${state.rope > 6 ? " is-long" : state.rope < -6 ? " is-short" : ""}`;
  els.rope.style.transform = `translateX(${state.rope * 0.55}px)`;
  els.teamLong.style.transform = `translateX(${Math.max(0, state.rope) * 0.5}px)`;
  els.teamShort.style.transform = `translateX(${-Math.max(0, -state.rope) * 0.5}px)`;
  const longShare = 50 + state.rope / 2;
  els.tensionLong.style.width = `${longShare}%`;
  els.tensionShort.style.width = `${100 - longShare}%`;
  els.tensionNeedle.style.left = `${longShare}%`;

  const you = me();
  els.yourTaps.textContent = you?.taps ?? 0;
  els.combo.textContent = `×${combo}`;
  if (you && state.pot > 0) {
    const sideScore = you.side === "long" ? state.scoreLong : state.scoreShort;
    const share = sideScore > 0 ? Math.floor((state.pot * you.points) / sideScore) : 0;
    els.yourShare.textContent = you.points > 0 ? `~${share.toLocaleString()} pts` : "tap to earn";
  } else els.yourShare.textContent = "—";

  if (state.phase === "running") {
    const msLeft = state.endsAt - Date.now();
    els.clock.textContent = fmtClock(msLeft);
    els.clock.classList.toggle("is-urgent", msLeft <= 10000);
    els.roundLabel.textContent = `Round ${state.roundNo} · ${mode === "demo" ? "demo" : "on-chain"} · pull!`;
  } else if (state.phase === "settled") {
    els.clock.textContent = "0:00";
    els.clock.classList.remove("is-urgent");
    els.roundLabel.textContent = `Round ${state.roundNo} settled`;
  } else {
    els.clock.textContent = fmtClock(Number(els.durationSelect.value) * 1000);
    els.clock.classList.remove("is-urgent");
    els.roundLabel.textContent = "Round not started";
  }
  renderPrice();
}
function renderPrice() {
  const now = priceFeed.current();
  els.priceNow.textContent = formatPrice(now);
  els.priceStart.textContent = formatPrice(state.priceStart);
  els.priceEnd.textContent = formatPrice(state.priceEnd);
  els.priceSourcePill.textContent = priceFeed.isLive
    ? `SOL price: live (${priceFeed.source})`
    : "SOL price: simulated (API unreachable)";
  if (state.priceStart) {
    const ref = state.phase === "settled" ? state.priceEnd : now;
    els.priceDelta.textContent = formatDelta(state.priceStart, ref);
    els.priceDelta.className = `price-delta ${ref > state.priceStart ? "is-up" : ref < state.priceStart ? "is-down" : ""}`;
  } else {
    els.priceDelta.textContent = "—";
    els.priceDelta.className = "price-delta";
  }
}

/* ---------------- controls / phase ---------------- */
function setControlsForPhase() {
  const running = state.phase === "running";
  els.tapBtn.disabled = !running;
  els.tapBtn.classList.toggle("is-short", mySide === "short");
  els.tapBtnSub.textContent = running
    ? `pull for ${mySide.toUpperCase()} · +${TAP_POINTS * combo} pts`
    : state.phase === "settled" ? "round settled — go again!" : "start a round first";
  els.pickLong.disabled = running;
  els.pickShort.disabled = running;
  els.durationSelect.disabled = running;
  els.startBtn.disabled = running;
  els.startBtn.textContent = running ? "⏳ Round running…" : state.phase === "settled" ? "▶ Next round" : "▶ Start round";
}
function pickSide(side) {
  if (state.phase === "running") return;
  mySide = side;
  els.pickLong.classList.toggle("is-picked", side === "long");
  els.pickShort.classList.toggle("is-picked", side === "short");
  els.pickLong.setAttribute("aria-pressed", String(side === "long"));
  els.pickShort.setAttribute("aria-pressed", String(side === "short"));
  state.players = buildPlayers();
  blip(side === "long" ? 520 : 300, 0.08);
  setControlsForPhase();
  render();
}

async function handleTap() {
  if (state.phase !== "running") return;
  if (mode === "chain") {
    try {
      await chain.tap(); // STUB until IDL exists — throws ChainStubError
    } catch (err) {
      showBanner(`⛓️ ${escapeHtml(err.message)}`, "error");
    }
    return;
  }
  const now = performance.now();
  comboStreak = now - lastTapAt < 420 ? comboStreak + 1 : 0;
  lastTapAt = now;
  combo = 1 + Math.min(2, Math.floor(comboStreak / 5));
  els.tapBtn.classList.add("is-pressed");
  setTimeout(() => els.tapBtn.classList.remove("is-pressed"), 70);
  applyTap(me());
  els.tapBtnSub.textContent = `pull for ${mySide.toUpperCase()} · +${TAP_POINTS * combo} pts`;
}

async function handleStart() {
  if (mode === "chain") {
    if (!wallet) {
      showBanner("⛓️ On-chain mode needs Phantom first — hit <strong>Connect Phantom</strong> (devnet), or switch back to Demo mode to play right now.", "error");
      return;
    }
    try {
      await chain.joinRound(mySide); // STUB until IDL exists
      startRound();
    } catch (err) {
      showBanner(
        `⛓️ <strong>Wallet connected, program not wired yet.</strong> ${escapeHtml(err.message)} ` +
        `Your devnet balance read above is real; taps will run on the Ephemeral Rollup once the program lands.`,
        "error"
      );
    }
    return;
  }
  startRound();
}

/* ---------------- mode + wallet ---------------- */
function setMode(next) {
  mode = next;
  els.modeDemo.classList.toggle("is-active", next === "demo");
  els.modeChain.classList.toggle("is-active", next === "chain");
  els.modeDemo.setAttribute("aria-selected", String(next === "demo"));
  els.modeChain.setAttribute("aria-selected", String(next === "chain"));
  els.leaderboardSub.textContent = next === "demo" ? "demo · saved locally" : "commits to devnet at settle";
  els.modeNote.innerHTML = next === "demo"
    ? `Demo mode: you + a bot opponent + a simulated crowd. No wallet, no chain — fully playable. Press <kbd>Space</kbd> to tap.`
    : `On-chain mode: Phantom connect + devnet balance are real. Join/tap/settle call the stubs in <code>js/chain.js</code> until the Anchor program IDL exists — then taps run zero-fee on the MagicBlock Ephemeral Rollup.`;
  if (next === "chain" && !chain.hasWallet()) {
    showBanner(
      `👻 <strong>No Phantom wallet detected.</strong> Install it from <a href="https://phantom.app" target="_blank" rel="noopener">phantom.app</a>, ` +
      `switch Phantom to <strong>Devnet</strong> (Settings → Developer Settings), then connect. ` +
      `No wallet handy? Demo mode is the full game, no install needed.`,
      "error"
    );
  } else if (next === "chain") {
    showBanner("⛓️ On-chain mode: connect Phantom on <strong>Devnet</strong>. Program calls are stubbed until the IDL lands (see <code>js/chain.js</code>).");
  } else {
    hideBanner();
  }
  resetRound();
}

async function handleWallet() {
  if (wallet) {
    await chain.disconnectWallet();
    wallet = null;
    els.walletBtn.textContent = "Connect Phantom";
    els.walletBtn.classList.remove("is-connected");
    els.walletInfo.textContent = "demo wallet";
    showBanner("Wallet disconnected. Demo mode still works without one.", "ok");
    state.players = buildPlayers();
    renderLeaderboard();
    render();
    return;
  }
  els.walletBtn.disabled = true;
  els.walletBtn.textContent = "Connecting…";
  try {
    wallet = await chain.connectWallet();
    const bal = wallet.balanceSol === null ? "balance unavailable" : `${wallet.balanceSol.toFixed(4)} SOL (devnet)`;
    els.walletBtn.textContent = `✓ ${chain.shortAddress(wallet.publicKey)}`;
    els.walletBtn.classList.add("is-connected");
    els.walletInfo.textContent = `${chain.shortAddress(wallet.publicKey)} · ${bal}`;
    showBanner(
      `✅ Connected <strong>${escapeHtml(chain.shortAddress(wallet.publicKey))}</strong> — devnet balance <strong>${escapeHtml(bal)}</strong>. ` +
      `Make sure Phantom itself is set to Devnet. ` +
      `<a href="${chain.explorerUrl("address", wallet.publicKey)}" target="_blank" rel="noopener">View on Solana Explorer ↗</a>`,
      "ok"
    );
    state.players = buildPlayers();
    renderLeaderboard();
    render();
  } catch (err) {
    showBanner(
      `👻 ${escapeHtml(err.message)} ` +
      (chain.hasWallet() ? "" : `Get Phantom at <a href="https://phantom.app" target="_blank" rel="noopener">phantom.app</a>.`),
      "error"
    );
  } finally {
    els.walletBtn.disabled = false;
    if (!wallet) els.walletBtn.textContent = "Connect Phantom";
  }
}

/* ---------------- game-state polling ----------------
 * Demo: poll the local engine. Chain: poll the ER via chain.fetchGameState()
 * (stub for now — errors are swallowed here because handleStart already
 * surfaces the stub message; polling must not spam banners). */
async function pollGameState() {
  if (mode === "chain" && state.phase === "running") {
    try {
      const remote = await chain.fetchGameState();
      Object.assign(state, remote);
    } catch { /* stub — local state stays authoritative until wired */ }
  }
  if (state.phase === "running" && Date.now() >= state.endsAt) settleRound();
  render();
}
setInterval(pollGameState, 200);

/* ---------------- wire up ---------------- */
els.pickLong.addEventListener("click", () => pickSide("long"));
els.pickShort.addEventListener("click", () => pickSide("short"));
els.tapBtn.addEventListener("pointerdown", (e) => { e.preventDefault(); handleTap(); });
els.startBtn.addEventListener("click", handleStart);
els.resetBtn.addEventListener("click", resetRound);
els.modeDemo.addEventListener("click", () => setMode("demo"));
els.modeChain.addEventListener("click", () => setMode("chain"));
els.walletBtn.addEventListener("click", handleWallet);
els.durationSelect.addEventListener("change", render);
els.soundBtn.addEventListener("click", () => {
  soundOn = !soundOn;
  els.soundBtn.textContent = soundOn ? "🔊" : "🔇";
  els.soundBtn.setAttribute("aria-pressed", String(soundOn));
});
els.settleClose.addEventListener("click", () => { els.overlay.hidden = true; });
els.settleAgain.addEventListener("click", () => { els.overlay.hidden = true; handleStart(); });
els.overlay.addEventListener("click", (e) => { if (e.target === els.overlay) els.overlay.hidden = true; });
addEventListener("keydown", (e) => {
  if (e.code === "Space" && !els.overlay.hidden) return;
  if (e.code === "Space" && !/SELECT|INPUT|TEXTAREA/.test(document.activeElement?.tagName || "")) {
    e.preventDefault();
    if (!e.repeat) handleTap();
  }
  if (e.code === "Escape") els.overlay.hidden = true;
});

priceFeed.onUpdate(renderPrice);
priceFeed.start();
state.players = buildPlayers();
renderLeaderboard();
setControlsForPhase();
render();
