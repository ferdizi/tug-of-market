/**
 * chain.js — ALL on-chain integration for Tug of Market lives in this file.
 *
 * Architecture (Solana Blitz v11 / MagicBlock):
 *   - A small Anchor program holds a Game PDA (rope position, pot, deadline,
 *     side scores) and one Player PDA per wallet (side, taps, contribution).
 *   - The Game PDA is DELEGATED to a MagicBlock Ephemeral Rollup (ER), so
 *     join/tap transactions run on the rollup: zero-fee, ~10ms blocks, no
 *     wallet popup per tap (session key signs taps after one approval).
 *   - At round end, settle() reads the SOL price direction, splits the pot
 *     among the winning side's pullers by tap share, then commits +
 *     undelegates the state back to Solana devnet (leaderboard on-chain).
 *
 * STATUS: the Anchor program is being built in parallel; its IDL / program ID
 * do not exist yet. So:
 *   - connectWallet() + getDevnetBalance() below are REAL and working
 *     (Phantom via window.solana, balance via plain devnet JSON-RPC — no
 *     web3.js dependency needed for reads).
 *   - joinRound() / tap() / fetchGameState() / settle() are clearly-marked
 *     STUBS. Each one documents exactly what the program builder must fill in
 *     once the IDL lands. They throw ChainStubError so the UI can show an
 *     honest "program not wired yet — play Demo mode" message instead of
 *     silently pretending.
 *
 * When wiring the real program, the expected shape is:
 *   - Add @coral-xyz/anchor + @solana/web3.js (ESM from a CDN, e.g. esm.sh)
 *     and the generated IDL (./idl/tug_of_market.json).
 *   - Base-layer connection: CONFIG.devnetRpc. ER connection: CONFIG.erRpc
 *     (MagicBlock devnet ER endpoint — confirm from https://docs.magicblock.gg
 *     at wiring time; do not guess it here).
 *   - joinRound: base-layer `join(side)` (creates Player PDA), then delegate
 *     Game PDA to the ER (MagicBlock delegation program CPI / SDK helper).
 *   - tap: ER `tap()` signed by the session key — zero fee, fire-and-forget,
 *     optimistic UI; reconcile from fetchGameState() polling.
 *   - fetchGameState: read Game PDA account from the ER connection, decode
 *     with Anchor, map to the GameState shape documented below.
 *   - settle: after deadline, `settle(priceStart, priceEnd)` (authority/crank
 *     or any caller), then commit + undelegate so the final leaderboard is
 *     readable on devnet. Return the settle tx signature for an explorer link.
 */

export const CONFIG = {
  cluster: "devnet",
  devnetRpc: "https://api.devnet.solana.com",
  // Deployed on devnet 15 Dec 2026, gate test passed (see ../STATUS.md).
  programId: "75Spob5kCSBTNnqSMMYzxcbAiaKuDd5vb3yDeZL96yqJ",
  // MagicBlock Ephemeral Rollup endpoint for devnet (devnet-as).
  erRpc: "https://devnet-as.magicblock.app",
  explorerBase: "https://explorer.solana.com",
};

/** Error thrown by the not-yet-wired program calls. UI catches this by name. */
export class ChainStubError extends Error {
  constructor(fnName) {
    super(
      `${fnName}() is not wired yet: the Anchor program / IDL is still being built. ` +
        `Play Demo mode for the full game, or fill in js/chain.js once the program ID exists.`
    );
    this.name = "ChainStubError";
    this.fnName = fnName;
  }
}

/** Error for wallet problems the user can fix (no Phantom, rejected, …). */
export class WalletError extends Error {
  constructor(message) {
    super(message);
    this.name = "WalletError";
  }
}

/**
 * GameState shape shared by demo mode (main.js) and, later, the ER account:
 * {
 *   phase: "idle" | "running" | "settled",
 *   rope: number,            // -100 (SHORT zone) … 0 (center) … +100 (LONG zone)
 *   pot: number,             // points in the pot
 *   scoreLong: number, scoreShort: number,   // points per side
 *   tapsLong: number, tapsShort: number,
 *   endsAt: number|null,     // epoch ms
 *   priceStart: number|null, priceEnd: number|null,
 *   winner: "long" | "short" | null,
 *   players: [{ id, name, side, taps, points, isYou }]
 * }
 */

let connectedPublicKey = null;

/** Is a Phantom-compatible wallet injected in this browser? */
export function hasWallet() {
  return typeof window !== "undefined" && Boolean(window.solana?.isPhantom || window.solana);
}

/**
 * Connect Phantom on devnet. REAL implementation.
 * Returns { publicKey: string, balanceSol: number|null }.
 * Throws WalletError with a user-readable message when Phantom is missing
 * or the user rejects the connection.
 *
 * Note: Phantom follows the cluster selected inside the wallet; we cannot
 * force devnet from the page. Balance is read from the devnet RPC for the
 * connected address regardless, and the UI tells the user to switch Phantom
 * to Devnet (Settings → Developer Settings → Testnet Mode / Devnet).
 */
export async function connectWallet() {
  if (!hasWallet()) {
    throw new WalletError(
      "No Phantom wallet found in this browser. Install Phantom from phantom.app, " +
        "switch it to Devnet, then reconnect — or just play Demo mode, no wallet needed."
    );
  }
  let resp;
  try {
    resp = await window.solana.connect();
  } catch (err) {
    throw new WalletError(
      err?.code === 4001
        ? "Connection rejected in Phantom. Approve the connection to play on-chain, or use Demo mode."
        : `Phantom connection failed: ${err?.message || err}`
    );
  }
  connectedPublicKey = resp.publicKey.toString();
  const balanceSol = await getDevnetBalance(connectedPublicKey).catch(() => null);
  return { publicKey: connectedPublicKey, balanceSol };
}

/** Disconnect Phantom (best effort) and forget the address. */
export async function disconnectWallet() {
  try {
    await window.solana?.disconnect?.();
  } catch {
    /* wallet already gone — nothing to do */
  }
  connectedPublicKey = null;
}

export function getConnectedPublicKey() {
  return connectedPublicKey;
}

/**
 * REAL devnet balance read via plain JSON-RPC (getBalance). No SDK needed.
 * Returns SOL as a float, or throws on RPC failure.
 */
export async function getDevnetBalance(publicKey) {
  const res = await fetch(CONFIG.devnetRpc, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getBalance",
      params: [publicKey, { commitment: "confirmed" }],
    }),
  });
  if (!res.ok) throw new Error(`Devnet RPC HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(`Devnet RPC: ${json.error.message || "unknown error"}`);
  return json.result.value / 1e9; // lamports → SOL
}

/** Shorten an address for display: AbCd…WxYz */
export function shortAddress(addr) {
  if (!addr || addr.length < 10) return addr || "";
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

/** Solana Explorer link (devnet) for an address or signature. */
export function explorerUrl(kind, value) {
  return `${CONFIG.explorerBase}/${kind}/${value}?cluster=${CONFIG.cluster}`;
}

/* ------------------------------------------------------------------ */
/* REAL program wiring (devnet + MagicBlock ER devnet-as).            */
/* Program: 75Spob5kCSBTNnqSMMYzxcbAiaKuDd5vb3yDeZL96yqJ              */
/* Game PDA seeds ["game"]. Rounds are cranked by the authority       */
/* wallet (client/crank.js): start_round + delegate on base layer,    */
/* taps on the ER, settle + undelegate at the end. Players tap with   */
/* a browser burner keypair: ER txs are zero-fee, so no popup per tap */
/* and the burner needs no funds. First tap registers your side.      */
/* ------------------------------------------------------------------ */

const DISC = {
  tap: [31, 254, 225, 122, 3, 186, 67, 245],
  settle: [175, 42, 185, 87, 144, 131, 102, 212],
  undelegate_game: [40, 145, 154, 66, 48, 111, 127, 1],
};
const MAGIC_PROGRAM = "Magic11111111111111111111111111111111111111";
const MAGIC_CONTEXT = "MagicContext1111111111111111111111111111111";

let web3 = null;
async function loadWeb3() {
  if (!web3) web3 = await import("https://esm.sh/@solana/web3.js@1.98.0");
  return web3;
}

let burner = null;
async function getBurner() {
  const { Keypair } = await loadWeb3();
  if (burner) return burner;
  try {
    const saved = localStorage.getItem("tug-burner");
    if (saved) burner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(saved)));
  } catch { /* fresh burner below */ }
  if (!burner) {
    burner = Keypair.generate();
    try {
      localStorage.setItem("tug-burner", JSON.stringify([...burner.secretKey]));
    } catch { /* private mode: session-only burner */ }
  }
  return burner;
}

async function gamePda() {
  const { PublicKey } = await loadWeb3();
  const [pda] = PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("game")], new PublicKey(CONFIG.programId));
  return pda;
}

let mySide = null;

/**
 * Join the current round on `side` ("long" | "short"). Registration is
 * on-chain at first tap; this records the side and returns the burner
 * identity that will sign taps on the ER.
 */
export async function joinRound(side) {
  mySide = side;
  const kp = await getBurner();
  const state = await fetchGameState().catch(() => null);
  if (!state || state.phase !== "running") {
    throw new WalletError(
      "No round is running on-chain right now. Rounds are cranked by the " +
      "game authority — start the crank (client/crank.js) or play Demo mode.");
  }
  return { playerPda: kp.publicKey.toBase58(), sessionKey: kp.publicKey.toBase58() };
}

/** One tap on the Ephemeral Rollup: zero-fee, burner-signed, no popup. */
export async function tap() {
  if (!mySide) throw new WalletError("Pick LONG or SHORT first.");
  const { Connection, PublicKey, Transaction, TransactionInstruction } = await loadWeb3();
  const kp = await getBurner();
  const pda = await gamePda();
  const data = new Uint8Array([...DISC.tap, mySide === "long" ? 0 : 1]);
  const ix = new TransactionInstruction({
    programId: new PublicKey(CONFIG.programId),
    keys: [
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: kp.publicKey, isSigner: true, isWritable: false },
    ],
    data,
  });
  const conn = new Connection(CONFIG.erRpc, "confirmed");
  const tx = new Transaction().add(ix);
  tx.feePayer = kp.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  tx.sign(kp);
  const signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  return { signature };
}

function decodeGame(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u64 = (o) => Number(dv.getBigUint64(o, true));
  const i64 = (o) => Number(dv.getBigInt64(o, true));
  const state = buf[48];
  const winnerSide = buf[113];
  const playerCount = buf[114];
  const players = [];
  for (let i = 0; i < playerCount; i++) {
    const o = 115 + i * 48;
    players.push({
      id: [...buf.slice(o, o + 32)].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 8),
      name: "player" + (i + 1),
      side: buf[o + 40] === 0 ? "long" : "short",
      taps: u64(o + 32),
      points: u64(o + 32),
      isYou: false,
    });
  }
  return {
    phase: state === 1 ? "running" : state === 2 ? "settled" : "idle",
    rope: Math.max(-100, Math.min(100, -i64(81))),
    pot: u64(89),
    scoreLong: u64(97), scoreShort: u64(105),
    tapsLong: u64(97), tapsShort: u64(105),
    endsAt: i64(57) * 1000,
    priceStart: u64(65) / 100,
    priceEnd: u64(73) ? u64(73) / 100 : null,
    winner: winnerSide === 0 ? "long" : winnerSide === 1 ? "short" : null,
    players,
  };
}

/** Read the Game PDA from the ER (falls back to base layer). */
export async function fetchGameState() {
  const { Connection } = await loadWeb3();
  const pda = await gamePda();
  for (const rpc of [CONFIG.erRpc, CONFIG.devnetRpc]) {
    try {
      const info = await new Connection(rpc, "confirmed").getAccountInfo(pda);
      if (info?.data?.length > 115) return decodeGame(new Uint8Array(info.data));
    } catch { /* try next endpoint */ }
  }
  throw new WalletError("Game account not found on devnet yet — program not deployed or round not initialized.");
}

/**
 * Settle is authority-only on-chain (the crank does it). From the
 * browser this only works if the connected Phantom wallet IS the
 * authority; otherwise it explains honestly instead of faking.
 */
export async function settle(_priceStart, priceEnd) {
  throw new WalletError(
    "Settle is run by the game authority crank at round end " +
    "(client/crank.js), then state commits back to Solana. " +
    "Watch the settle screen — it updates from the ER automatically.");
}
