# Tug of Market

LONG vs SHORT tug of war on SOL's next 2 minutes. Tap to pull the rope on a
MagicBlock Ephemeral Rollup (zero-fee, instant), and the SOL price direction
decides who splits the pot.

Built for Solana Blitz v11 (MagicBlock), theme "Play the Market:
Entertainment Finance".

**Play it:** https://tug-of-market.vercel.app/
(Demo mode needs no wallet. On-chain mode connects Phantom on devnet.)

## How it works

Two sides, LONG and SHORT, pull a rope for 2 minutes. Every tap drags the
rope toward your side and drops points into the pot; fast tapping builds a
combo up to x3. The rope shows effort, but it is not the verdict: at 0:00
the SOL price direction over the round decides the winning side, and that
side splits the pot among its active pullers by tap share. You can out-pull
the other side 99% and still lose if the market moves against you.

## MagicBlock Ephemeral Rollups

High-frequency tapping is impossible on a normal chain: fees and wallet
popups would kill the game. Tug of Market delegates the Game PDA to a
MagicBlock Ephemeral Rollup (devnet-as) for the round, so every tap is a
zero-fee, ~10 ms on-chain transaction signed by a browser burner keypair,
no popup per tap, and the rope moves in real time for everyone. At settle,
the program undelegates and commits the final state and leaderboard back to
Solana devnet. Fast in the rollup, final on Solana.

Proven end to end on real devnet + ER (gate test, 15 Dec 2026): initialize,
start round, delegate Game PDA to the ER, 15 taps on the ER from 2 wallets
(LONG 10, SHORT 5, rope -5, pot 15), settle on the ER, undelegate, final
state and 2-player leaderboard verified back on the base layer.

- Program (devnet): `75Spob5kCSBTNnqSMMYzxcbAiaKuDd5vb3yDeZL96yqJ`
- Explorer: https://explorer.solana.com/address/75Spob5kCSBTNnqSMMYzxcbAiaKuDd5vb3yDeZL96yqJ?cluster=devnet

## Layout

- `programs/tug-of-market/` — Anchor program (Rust)
- `app/` — vanilla HTML/CSS/JS frontend, no build step
- `client/` — gate test and round crank scripts (Node)
- `tests-magicsvm-rs/` — MagicSVM delegation tests
- `idl.json` — program IDL

## Run locally

Frontend (static):

```bash
cd app && python3 -m http.server 8000
```

Program build (devnet Agave 4.5.0 only accepts sbpf v3 executables):

```bash
cargo build-sbf --arch v3 --tools-version v1.54
```

Client scripts expect a devnet authority keypair at `../keys/deploy.json`
relative to this repo root (not included; generate your own and fund it
from the devnet faucet).

## Tech stack

Anchor (Rust) on Solana devnet, MagicBlock Ephemeral Rollups (devnet-as),
vanilla HTML/CSS/JS, Phantom wallet connect, SOL price from public APIs
with an honestly labeled simulated fallback.

Devnet only. No mainnet funds involved.
