// Local logic test against solana-test-validator (no ER delegation;
// taps run on the local base layer through the same instructions).
const anchor = require("@coral-xyz/anchor");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const fs = require("fs");
const path = require("path");

const RPC = "http://127.0.0.1:8899";
const idl = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "idl.json"), "utf8"));
const deployKp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "..", "keys", "deploy.json"), "utf8"))));

function prog(kp) {
  const conn = new Connection(RPC, "confirmed");
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(kp),
    { commitment: "confirmed" });
  return { conn, program: new anchor.Program(idl, provider) };
}

(async () => {
  const { conn, program } = prog(deployKp);
  const [gamePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("game")], new PublicKey(idl.address));
  console.log("game PDA", gamePda.toBase58());
  let sig = await program.methods.initialize()
    .accounts({ authority: deployKp.publicKey }).rpc();
  console.log("initialize", sig);
  sig = await program.methods.startRound(new anchor.BN(12), new anchor.BN(15000))
    .accounts({ authority: deployKp.publicKey }).rpc();
  console.log("start_round", sig);
  const alice = Keypair.generate(), bob = Keypair.generate();
  for (let i = 0; i < 15; i++) {
    const kp = i % 3 === 2 ? bob : alice;
    await prog(kp).program.methods.tap(i % 3 === 2 ? 1 : 0)
      .accounts({ player: kp.publicKey }).rpc();
  }
  let game = await program.account.game.fetch(gamePda);
  console.log("state: rope", game.ropePosition.toString(), "pot", game.pot.toString(),
              "long", game.longTaps.toString(), "short", game.shortTaps.toString(),
              "players", game.playerCount);
  const waitMs = Math.max(0, game.endsAt.toNumber() * 1000 - Date.now()) + 1500;
  console.log("waiting", Math.round(waitMs / 1000), "s");
  await new Promise(r => setTimeout(r, waitMs));
  sig = await program.methods.settle(new anchor.BN(15100))
    .accounts({ authority: deployKp.publicKey }).rpc();
  console.log("settle", sig);
  game = await program.account.game.fetch(gamePda);
  console.log("settled: state", game.state, "winner_side", game.winnerSide,
              "(0=LONG expected, price up)", "pot", game.pot.toString());
  for (let i = 0; i < game.playerCount; i++) {
    const p = game.players[i];
    console.log(" player", p.wallet.toBase58(), "side", p.side, "taps", p.taps.toString());
  }
  console.log("LOCAL_TEST_OK");
})().catch(e => { console.error("LOCAL_TEST_FAIL", e); process.exit(1); });
