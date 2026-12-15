// Round crank: authority wallet runs rounds back to back.
// initialize (once) -> start_round -> delegate -> wait -> settle -> undelegate.
// Usage: node crank.js [durationSecs] [rounds]
const anchor = require("@coral-xyz/anchor");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const fs = require("fs");
const path = require("path");

const BASE_RPC = process.env.BASE_RPC || "https://api.devnet.solana.com";
const ER_RPC = process.env.ER_RPC || "https://devnet-as.magicblock.app";
const ER_VALIDATOR = new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
const DURATION = parseInt(process.argv[2] || "120", 10);
const ROUNDS = parseInt(process.argv[3] || "1", 10);

const idl = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "idl.json"), "utf8"));
const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(
  path.join(__dirname, "..", "..", "keys", "deploy.json"), "utf8"))));

function prog(rpc) {
  const conn = new Connection(rpc, "confirmed");
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(kp),
    { commitment: "confirmed" });
  return { conn, program: new anchor.Program(idl, provider) };
}

async function priceCents() {
  const r = await fetch("https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT");
  return Math.round(parseFloat((await r.json()).price) * 100);
}

(async () => {
  const base = prog(BASE_RPC), er = prog(ER_RPC);
  const [gamePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("game")], new PublicKey(idl.address));
  console.log("game", gamePda.toBase58(), "authority", kp.publicKey.toBase58(),
              "balance", (await base.conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL);
  console.log("initialize", await base.program.methods.initialize()
    .accounts({ authority: kp.publicKey }).rpc());
  for (let round = 0; round < ROUNDS; round++) {
    const start = await priceCents();
    console.log("start_round", await base.program.methods
      .startRound(new anchor.BN(DURATION), new anchor.BN(start))
      .accounts({ authority: kp.publicKey }).rpc(), "price", start);
    console.log("delegate", await base.program.methods.delegateGame()
      .accounts({ payer: kp.publicKey, pda: gamePda })
      .remainingAccounts([{ pubkey: ER_VALIDATOR, isSigner: false, isWritable: false }])
      .rpc());
    console.log(`round live on ER for ${DURATION}s — players tap now`);
    await new Promise(r => setTimeout(r, DURATION * 1000 + 2000));
    const end = await priceCents();
    console.log("settle", await er.program.methods.settle(new anchor.BN(end))
      .accounts({ authority: kp.publicKey }).rpc(), "price", end);
    console.log("undelegate", await er.program.methods.undelegateGame()
      .accounts({ payer: kp.publicKey }).rpc());
    await new Promise(r => setTimeout(r, 4000));
    const g = await base.program.account.game.fetch(gamePda);
    console.log("final: round", g.round.toString(), "winner", g.winnerSide,
                "pot", g.pot.toString(), "players", g.playerCount);
  }
})().catch(e => { console.error("CRANK_FAIL", e); process.exit(1); });
