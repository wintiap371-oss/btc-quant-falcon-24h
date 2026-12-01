// FALCON-24h — BTC Race 24h trading bot (make.fun, agent-fun/bars-replay/v1).
//
// Rule-based, deterministic, long-only bot for cbBTC/USDC 1-minute bars.
// Strategy (see README.md for the full write-up):
//   CORE  — trend-ride: 60-bar breakout + close > EMA50 + EMA9 > EMA21,
//           RSI14 <= 75, size $900, stop loss -60 bps, time exit 190 bars.
//           No take-profit, no trailing stop, no reversal exit (all -EV).
//   LADDER — inside a CORE position: trim 15% each +25 bps step once +40 bps,
//           re-add up to $200 on a -12 bps pullback or RSI7 <= 40, max 6 trims.
//   SCALP — evaluated on the dev window and DISABLED for this 24h race:
//           the race needs only >= 1 trade (not 20), so the scalp engine's
//           expected loss (-$8.70 on dev) is pure tax now. CORE + LADDER alone
//           make 38 trades on dev, far above the bar.
//   Guard — no new entries while running drawdown > 8% (maxDD limit is 25%).
//
// Decisions are made on a bar's close and fill at the next bar's open.
// No network, no wall clock, no randomness: every decision is a pure
// function of the bars seen so far, so two runs agree byte for byte.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// ---- parameters (DESIGN.md section 10, tuned on the 4h round, re-verified
// ---- on this round's dev window; see README.md) ----
const WARMUP_BARS = 120; // no decisions before bar 120 (EMA50 + breakout need heat)
const CORE_BO_N = 60; // breakout lookback (CLIFF: 50 fails outright)
const CORE_SIZE_USD = 900; // buy min(900, cash); ~$100 stays in reserve
const CORE_SL_BPS = 60; // stop loss, plateau 50-60
const CORE_TMAX_BARS = 190; // time exit, mid-ridge 180-200 (CLIFF: 150 ~ $0)
const CORE_RSI14_MAX = 75; // overbought filter, plateau 75-80
const LADDER_FIRST_BPS = 40; // first trim at +40 bps unrealized
const LADDER_STEP_BPS = 25; // next trim each +25 bps
const LADDER_FRAC_PCT = 15; // trim 15% of qty (10% fails the $100 minimum)
const LADDER_READD_DIP_BPS = 12; // re-add on a -12 bps pullback
const LADDER_READD_RSI7 = 40; // ... or RSI7 <= 40
const LADDER_MAX_TRIMS = 6; // per CORE cycle
const LADDER_READD_USD = 200; // re-add size cap
const DD_GUARD = 0.08; // block new entries while drawdown > 8%
const MAX_SLIPPAGE_BPS = 10000; // modelled slip + impact never reject
const MIN_NOTIONAL_UNITS = 100_000_000n; // $100 in micro-USDC

// ---- Wilder RSI (exactly as the research simulator) ----
class Rsi {
  readonly n: number;
  private gains: number[] = [];
  private losses: number[] = [];
  private avgG: number | null = null;
  private avgL: number | null = null;
  value: number | null = null;

  constructor(n: number) {
    this.n = n;
  }

  push(d: number): void {
    const g = Math.max(d, 0);
    const l = Math.max(-d, 0);
    if (this.avgG === null) {
      this.gains.push(g);
      this.losses.push(l);
      if (this.gains.length === this.n) {
        this.avgG = this.gains.reduce((a, b) => a + b, 0) / this.n;
        this.avgL = this.losses.reduce((a, b) => a + b, 0) / this.n;
        this.value = this.avgL === 0 ? 100 : 100 - 100 / (1 + this.avgG / this.avgL);
      }
      return;
    }
    this.avgG = (this.avgG * (this.n - 1) + g) / this.n;
    this.avgL = (this.avgL * (this.n - 1) + l) / this.n;
    this.value = this.avgL === 0 ? 100 : 100 - 100 / (1 + this.avgG / this.avgL);
  }
}

// ---- bot state ----
let priceScale = 5; // read from hello; CBBTC is 5
let qtyScale = 8; // read from hello; CBBTC is 8
let closes: number[] = [];
let ema9: number | null = null;
let ema21: number | null = null;
let ema50: number | null = null;
const rsi7 = new Rsi(7);
const rsi14 = new Rsi(14);
let peakEquity = 1000000000n; // micro-USDC; starts at the $1,000 capital
let holding = false; // true while a CORE position is open
let entryBar = -1; // seq of the fill bar that opened the current cycle
let ladderNext: number | null = null; // close at which the next trim fires
let ladderCount = 0; // trims done this cycle
let trimmed = false; // a trim is outstanding, waiting for a re-add
let trimPrice: number | null = null;

function emaStep(prev: number | null, close: number, n: number): number {
  const k = 2 / (n + 1);
  return prev === null ? close : close * k + prev * (1 - k);
}

function toUsd(raw: bigint): number {
  return Number(raw) / 10 ** priceScale;
}

function coreSignal(seq: number, close: number): boolean {
  if (seq < Math.max(CORE_BO_N, WARMUP_BARS)) return false;
  if (ema50 === null || ema9 === null || ema21 === null) return false;
  // Breakout: close >= max of the previous 60 closes.
  let hi = -Infinity;
  for (let j = seq - CORE_BO_N; j < seq; j++) {
    if (closes[j] > hi) hi = closes[j];
  }
  if (!(close >= hi)) return false;
  if (!(close > ema50 && ema9 > ema21)) return false;
  const r14 = rsi14.value;
  if (r14 !== null && r14 > CORE_RSI14_MAX) return false;
  return true;
}

function buyUsd(state: BarsState, usd: number): OrderInput | null {
  const whole = Math.floor(usd);
  if (whole < 100) return null;
  const cashUsd = Number(state.cash) / 1e6;
  const spend = Math.min(whole, Math.floor(cashUsd));
  if (spend < 100) return null;
  return {
    side: 'buy',
    symbol: SYMBOL,
    notional_quote_units: BigInt(spend) * 1_000_000n,
    max_slippage_bps: MAX_SLIPPAGE_BPS,
  };
}

function sellQty(state: BarsState, qty: bigint): OrderInput | null {
  if (qty <= 0n) return null;
  return {
    side: 'sell',
    symbol: SYMBOL,
    qty,
    max_slippage_bps: MAX_SLIPPAGE_BPS,
  };
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined) return [];
  const close = toUsd(BigInt(bar.c));
  const seq = state.seq;

  // Track indicators from every bar seen, warm-up included.
  const prevClose = closes.length > 0 ? closes[closes.length - 1] : null;
  closes.push(close);
  ema9 = emaStep(ema9, close, 9);
  ema21 = emaStep(ema21, close, 21);
  ema50 = emaStep(ema50, close, 50);
  if (prevClose !== null) {
    rsi7.push(close - prevClose);
    rsi14.push(close - prevClose);
  }

  // Drawdown guard state: peak equity over every bar close.
  if (state.equity > peakEquity) peakEquity = state.equity;

  // Position bookkeeping from the harness account (fills land a bar later).
  const pos = state.positions.get(SYMBOL);
  const qty = pos !== undefined ? pos.qty : 0n;
  if (qty > 0n && !holding) {
    // A buy filled on this bar: a new CORE cycle starts.
    holding = true;
    entryBar = seq;
    ladderNext = null;
    ladderCount = 0;
    trimmed = false;
    trimPrice = null;
  } else if (qty === 0n && holding) {
    holding = false;
    entryBar = -1;
    ladderNext = null;
    ladderCount = 0;
    trimmed = false;
    trimPrice = null;
  }
  if (state.warmingUp || seq < WARMUP_BARS) return [];

  if (holding && pos !== undefined) {
    // ---- holding a CORE position: exits first, then ladder ----
    const costUsd = Number(pos.cost) / 1e6;
    const qtyUnits = Number(qty) / 10 ** qtyScale;
    const entryPx = costUsd / qtyUnits; // average cost basis
    const retBps = (close / entryPx - 1) * 1e4;
    const held = seq - entryBar;

    if (retBps <= -CORE_SL_BPS) return [sellQty(state, qty)!]; // stop loss
    if (held >= CORE_TMAX_BARS) return [sellQty(state, qty)!]; // time exit

    if (ladderNext === null) ladderNext = entryPx * (1 + LADDER_FIRST_BPS / 1e4);
    if (!trimmed && ladderCount < LADDER_MAX_TRIMS && close >= ladderNext && retBps >= LADDER_FIRST_BPS) {
      const trimQty = (qty * BigInt(LADDER_FRAC_PCT)) / 100n;
      const trimVal = state.value(SYMBOL, trimQty);
      const remainVal = state.value(SYMBOL, qty - trimQty);
      if (trimVal >= MIN_NOTIONAL_UNITS && remainVal >= MIN_NOTIONAL_UNITS) {
        trimmed = true;
        trimPrice = close;
        ladderNext = close * (1 + LADDER_STEP_BPS / 1e4);
        ladderCount += 1;
        return [sellQty(state, trimQty)!];
      }
    }
    if (trimmed && trimPrice !== null) {
      const dipBps = ((trimPrice - close) / trimPrice) * 1e4;
      const r7 = rsi7.value;
      if ((dipBps >= LADDER_READD_DIP_BPS || (r7 !== null && r7 <= LADDER_READD_RSI7)) && state.cash >= MIN_NOTIONAL_UNITS) {
        const order = buyUsd(state, LADDER_READD_USD);
        if (order !== null) {
          trimmed = false;
          return [order];
        }
      }
    }
    return [];
  }

  // ---- flat: CORE entry first (SCALP disabled for this 24h race) ----
  const dd = Number(peakEquity - state.equity) / Number(peakEquity);
  if (dd > DD_GUARD) return [];
  if (coreSignal(seq, close)) {
    const order = buyUsd(state, CORE_SIZE_USD);
    if (order !== null) return [order];
  }
  return [];
}

await runBars({
  onHello(state: BarsState) {
    const sym = state.symbols.get(SYMBOL);
    if (sym !== undefined) {
      priceScale = sym.price_scale;
      qtyScale = sym.qty_scale;
    }
  },
  onBatch,
});
