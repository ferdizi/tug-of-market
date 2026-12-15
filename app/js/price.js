/**
 * price.js — SOL/USD price for display and round settle.
 *
 * Tries public, keyless APIs in order:
 *   1. Binance public ticker  (SOLUSDT)
 *   2. CoinGecko simple price (solana/usd)
 * If both fail (offline, rate-limited, CORS), falls back to a simulated
 * random walk seeded at a plausible SOL price, so the game is always
 * playable and demoable. The UI labels the source honestly ("live" vs
 * "simulated") — never present a simulated price as a real one.
 *
 * Note for settle honesty: in demo mode the winner is decided by whatever
 * price this module reports at start vs end. On-chain, the program builder
 * decides the authoritative price source (see chain.js settle stub).
 */

const BINANCE_URL = "https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT";
const COINGECKO_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd";

const SIM_SEED = 58.0; // plausible SOL price if we have never seen a real one (Dec 2026: ~$57)
const SIM_VOLATILITY = 0.0016; // per-tick stdev of the simulated walk (~0.16%)

export class PriceFeed {
  constructor() {
    this.price = null; // last known price (number)
    this.source = "simulated"; // "binance" | "coingecko" | "simulated"
    this.lastLiveAt = 0;
    this._simPrice = SIM_SEED;
    this._listeners = new Set();
    this._timer = null;
  }

  onUpdate(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit() {
    for (const fn of this._listeners) fn(this.price, this.source);
  }

  get isLive() {
    return this.source !== "simulated";
  }

  /** Fetch once from the public APIs. Returns price or null. */
  async fetchLive() {
    try {
      const res = await fetch(BINANCE_URL, { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        const p = parseFloat(json.price);
        if (Number.isFinite(p) && p > 0) return this._accept(p, "binance");
      }
    } catch {
      /* fall through to CoinGecko */
    }
    try {
      const res = await fetch(COINGECKO_URL, { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        const p = json?.solana?.usd;
        if (Number.isFinite(p) && p > 0) return this._accept(p, "coingecko");
      }
    } catch {
      /* fall through to simulated */
    }
    return null;
  }

  _accept(price, source) {
    this.price = price;
    this.source = source;
    this._simPrice = price; // keep the walk anchored to reality
    this.lastLiveAt = Date.now();
    this._emit();
    return price;
  }

  /** One step of the simulated walk (used when live data is unavailable,
   *  and as gentle interpolation so the display never looks frozen). */
  _walk() {
    const drift = (Math.random() - 0.5) * 2 * SIM_VOLATILITY;
    this._simPrice = Math.max(1, this._simPrice * (1 + drift));
    if (this.source === "simulated" || Date.now() - this.lastLiveAt > 30000) {
      this.price = this._simPrice;
      if (Date.now() - this.lastLiveAt > 30000) this.source = "simulated";
      this._emit();
    }
    return this.price;
  }

  /**
   * Start polling: live fetch every 8s, simulated tick every 1s so the
   * price strip always moves a little during a round. In live mode the
   * 1s tick only re-anchors the walk; the displayed price stays the last
   * real fetch (honest), unless live data goes stale (>30s).
   */
  start() {
    if (this._timer) return;
    this.fetchLive().then((p) => {
      if (p === null) {
        this.price = this._simPrice;
        this.source = "simulated";
        this._emit();
      }
    });
    let ticks = 0;
    this._timer = setInterval(() => {
      ticks += 1;
      if (ticks % 8 === 0) this.fetchLive();
      else this._walk();
    }, 1000);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  /** Current price, fetching/walking synchronously if we have nothing yet. */
  current() {
    if (this.price === null) {
      this.price = this._simPrice;
      this.source = "simulated";
    }
    return this.price;
  }
}

export function formatPrice(p) {
  if (p === null || p === undefined || !Number.isFinite(p)) return "$—";
  return `$${p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatDelta(start, now) {
  if (!start || !now) return "—";
  const pct = ((now - start) / start) * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(3)}%`;
}
