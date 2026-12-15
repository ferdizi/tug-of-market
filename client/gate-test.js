// Gate test: full Tug of Market lifecycle on devnet + MagicBlock ER (devnet-as).
// initialize -> start_round -> delegate -> taps on ER -> settle -> undelegate.
// Usage: node gate-test.js [durationSecs]
const anchor = require("@coral-xyz/anchor");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const fs = require("fs");
const path = require("path");

const BASE_RPC = process.env.BASE_RPC || "https://api.devnet.solana.com";
const ER_RPC = process.env.ER_RPC || "https://devnet-as.magicblock.app";
const ER_VALIDATOR = new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
const DURATION = parseInt(process.argv[2] || "20", 10);

const idl = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "idl.json"), "utf8"));
const deployKp = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "..", "keys", "deploy.json"), "utf8"))));

function programFor(rpc, kp) {
  const conn = new Connection(rpc, "confirmed");
  // WebSocket confirm is broken through this machine's proxy (TLS errors);
  // poll signature status over HTTP instead.
  conn.confirmTransaction = async (strategy) => {
    const sig = typeof strategy === "string" ? strategy : strategy.signature;
    for (let i = 0; i < 120; i++) {
      const { value } = await conn.getSignatureStatuses([sig]);
      const st = value && value[0];
      if (st) {
        if (st.err) throw new Error("tx failed " + sig + " " + JSON.stringify(st.err));
        if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")
          return { context: { slot: st.slot }, value: { err: null } };
      }
      await new Promise(r => setTimeout(r, 1000));
    }
    throw new Error("confirm timeout " + sig);
  };
  const wallet = new anchor.Wallet(kp);
  const provider = new anchor.AnchorProvider(conn, wallet, { commitment: "confirmed" });
  return { conn, program: new anchor.Program(idl, provider) };
}

async function solPriceCents() {
  try {
    const r = await fetch("https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT");
    const j = await r.json();
    const cents = Math.round(parseFloat(j.price) * 100);
    return Number.isFinite(cents) && cents > 0 ? cents : 15000;
  } catch { return 15000; }
}

(async () => {
  const base = programFor(BASE_RPC, deployKp);
  const er = programFor(ER_RPC, deployKp);
  const [gamePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("game")], new PublicKey(idl.address));
  console.log("program", idl.address, "\ngame PDA", gamePda.toBase58(),
              "\nauthority", deployKp.publicKey.toBase58());
  const bal = await base.conn.getBalance(deployKp.publicKey);
  console.log("authority balance", bal / LAMPORTS_PER_SOL, "SOL");
  if (bal < 0.05 * LAMPORTS_PER_SOL) throw new Error("authority underfunded");

  // initialize (idempotent)
  let sig = await base.program.methods.initialize()
    .accounts({ authority: deployKp.publicKey }).rpc();
  console.log("initialize", sig);

  const startPrice = await solPriceCents();
  sig = await base.program.methods
    .startRound(new anchor.BN(DURATION), new anchor.BN(startPrice))
    .accounts({ authority: deployKp.publicKey }).rpc();
  console.log("start_round", sig, "price cents", startPrice);

  sig = await base.program.methods.delegateGame()
    .accounts({ payer: deployKp.publicKey, pda: gamePda })
    .remainingAccounts([{ pubkey: ER_VALIDATOR, isSigner: false, isWritable: false }])
    .rpc();
  console.log("delegate_game", sig);

  // two burner players tap on the ER (zero fee)
  const alice = Keypair.generate(); // LONG
  const bob = Keypair.generate();   // SHORT
  for (let i = 0; i < 15; i++) {
    const kp = i % 3 === 2 ? bob : alice;
    const side = i % 3 === 2 ? 1 : 0;
    const p = programFor(ER_RPC, kp).program;
    const s = await p.methods.tap(side).accounts({ player: kp.publicKey }).rpc();
    if (i === 0) console.log("first ER tap", s);
  }
  let game = await er.program.account.game.fetch(gamePda);
  console.log("ER state: rope", game.ropePosition.toString(), "pot", game.pot.toString(),
              "long", game.longTaps.toString(), "short", game.shortTaps.toString(),
              "players", game.playerCount);

  const waitMs = Math.max(0, game.endsAt.toNumber() * 1000 - Date.now()) + 1500;
  console.log("waiting", Math.round(waitMs / 1000), "s for round end");
  await new Promise(r => setTimeout(r, waitMs));

  const endPrice = await solPriceCents();
  sig = await er.program.methods.settle(new anchor.BN(endPrice))
    .accounts({ authority: deployKp.publicKey }).rpc();
  console.log("settle", sig, "end price cents", endPrice);

  sig = await er.program.methods.undelegateGame()
    .accounts({ payer: deployKp.publicKey }).rpc();
  console.log("undelegate_game", sig);

  await new Promise(r => setTimeout(r, 4000));
  game = await base.program.account.game.fetch(gamePda);
  console.log("BASE state after undelegate: round", game.round.toString(),
              "state", game.state, "winner_side", game.winnerSide,
              "pot", game.pot.toString(), "rope", game.ropePosition.toString());
  for (let i = 0; i < game.playerCount; i++) {
    const p = game.players[i];
    console.log(" player", p.wallet.toBase58(), "side", p.side, "taps", p.taps.toString());
  }
  console.log("GATE_TEST_OK");
})().catch(e => { console.error("GATE_TEST_FAIL", e); process.exit(1); });
