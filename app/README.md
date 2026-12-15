# Tug of Market — frontend

A 2-minute tug of war for the market, built for **Solana Blitz v11 (MagicBlock)**
— "Play the Market: Entertainment Finance".

**LONG vs SHORT.** Pick a side on SOL's next 2 minutes, then tap like mad:
every tap drags the rope toward your side and drops 10 pts into the pot
(fast tapping builds a combo up to ×3). At 0:00 the **SOL price direction**
is the verdict — the winning side splits the pot among its active pullers
by tap share, and the leaderboard commits to Solana devnet.

Taps are designed to run on a **MagicBlock Ephemeral Rollup**: zero-fee,
~10 ms blocks, no wallet popup per tap. That's the point of the game — a
normal chain can't do high-frequency tapping.

## Run it locally

No build step, no dependencies. It's plain HTML/CSS/JS (ES modules), so it
just needs to be *served* over HTTP (ES modules don't load from `file://`):

```bash
cd app
python3 -m http.server 8000
# open http://localhost:8000
```

Any static server works (`npx serve .`, VS Code Live Server, etc.).

## Demo mode (no wallet, no chain)

Demo mode is the default and is the **full game**, playable end to end:

- You vs a bot rival on the opposite side, plus a simulated crowd pulling
  on both sides, so the rope, pot, feed and split all behave like a real round.
- Pick LONG or SHORT, hit **Start round**, and tap the big button
  (or mash `Space`). Round length: 2:00 real round, 0:30 quick demo,
  0:10 lightning test (handy for recording the demo video).
- SOL price is fetched live from Binance/CoinGecko public APIs; if they're
  unreachable it falls back to a simulated price walk and the UI labels it
  "simulated" honestly.
- At 0:00 you get the settle screen: price start → end, move %, winner,
  and the pot split by tap share. Leaderboard persists in `localStorage`.

This is the fallback for the demo video if the chain side isn't ready:
record a 0:30 round, show the rope moving, the settle, and the split.

## On-chain mode (Phantom, devnet)

Switch to **⛓️ On-chain** in the header:

- **Connect Phantom** is real: `window.solana` connect + devnet balance read
  via plain JSON-RPC. No Phantom installed → clear install message, and
  Demo mode still works. Remember to set Phantom itself to **Devnet**
  (Settings → Developer Settings); a page can't force the wallet's cluster.
- **Program calls are wired** in [`js/chain.js`](js/chain.js) to the deployed
  devnet program `75Spob5kCSBTNnqSMMYzxcbAiaKuDd5vb3yDeZL96yqJ` and the
  MagicBlock ER endpoint `https://devnet-as.magicblock.app`. Full lifecycle
  (delegate, ER taps, settle, undelegate, leaderboard commit) passed the
  gate test on real devnet + ER on 15 Dec 2026; see `../STATUS.md`.
  Taps are signed by a browser burner keypair, so no wallet popup per tap.

## Deploy (static hosting)

The whole `app/` folder is the site. No env vars, no build command.

**Vercel**
- Drag-and-drop: <https://vercel.com/new> → drop the `app/` folder, or
- CLI: `cd app && npx vercel --prod` (framework preset: *Other*, no build
  command, output directory `.`).

**Netlify**
- Drag-and-drop: <https://app.netlify.com/drop> → drop the `app/` folder, or
- CLI: `cd app && npx netlify deploy --prod --dir=.`

## Files

| File | What |
| --- | --- |
| `index.html` | Single page: arena, controls, feed, leaderboard, settle overlay |
| `css/styles.css` | Dark arena theme, rope/team animations, responsive layout |
| `js/main.js` | UI + demo-mode engine (bot rival + crowd), confetti, sounds |
| `js/chain.js` | **All** chain integration: Phantom, devnet balance, ER program calls |
| `js/price.js` | SOL price: Binance → CoinGecko → simulated walk fallback |

## Honesty notes

- Devnet / demo points only. No real funds anywhere in this frontend.
- A simulated price is always labeled "simulated" in the UI; a live price
  shows its source.
- Chain mode never fakes success — errors surface honestly in the UI.
