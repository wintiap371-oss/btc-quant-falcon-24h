// SLOW RIDE — BTC Race 24h (btc-race-24h-20261201-1800), V2.
//
// Idea (from the dev-window diagnosis, not from any earlier bot):
//   * The dev window's money is the slow drift, not 1-minute noise.
//     Per-minute log-return stdev is ~7 bps while a full round trip costs
//     ~26 bps, so every fast EMA-cross / breakout / scalp system tested
//     offline lost money (up to -$44) while buy-and-hold made +$25.26.
//     The perfect-foresight ceiling is +$104, and +$57.55 with a single
//     round trip, so the edge is in riding the multi-hour trend and
//     dodging the one big down-leg, not in trading often.
//   * Rule: start long at the first tradeable batch, then hold while the
//     close stays above its 300-minute EMA (a ~5h trend line). Exit in
//     full the first bar the close prints below that EMA, wait 240
//     minutes, and only re-enter once the close is back above the EMA.
//     Two trades on the dev window, max drawdown 1.76%.
//   * No clock, no network, no randomness: every decision is a pure
//     function of the closes seen so far, so the two graded executions
//     agree byte for byte.
//
// Offline (exact harness fill model, validated against grade-local
// buy-and-hold to $0.0002): dev net PnL +$34.89, first half +$24.19,
// second half +$7.08, 2 trades. V1 scored +$29.19.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const EMA_PERIOD = 300;
const COOLDOWN_BARS = 240;
const MAX_SLIPPAGE_BPS = 300;

const k = 2 / (EMA_PERIOD + 1);

let ema: number | null = null;
let priceScale = 5;
let boughtOnce = false;
let cooldownUntil = -1;
let barsSeen = 0;

await runBars({
  onHello(state: BarsState): void {
    const s = state.symbols.get(SYMBOL);
    if (s !== undefined) priceScale = s.price_scale;
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // A filled buy anywhere in this batch's fills marks the first entry done.
    for (const f of batch.fills) {
      if (f.symbol === SYMBOL && f.side === 'buy' && f.status === 'filled') boughtOnce = true;
    }

    const closeRaw = state.close(SYMBOL);
    if (closeRaw === null) return [];
    const close = Number(closeRaw) / 10 ** priceScale;
    ema = ema === null ? close : close * k + ema * (1 - k);
    barsSeen += 1;

    // Warm-up batches build history only; orders on them are rejected.
    if (state.warmingUp) return [];

    const pos = state.positions.get(SYMBOL);
    const holding = pos !== undefined && pos.qty > 0n;

    // The EMA needs a full window of history before it means anything:
    // no exit (and no EMA-based re-entry) until EMA_PERIOD bars seen.
    // Only the unconditional first entry may happen before that.
    if (barsSeen < EMA_PERIOD + 2) {
      if (!holding && !boughtOnce && state.cash > 1_000_000n) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    if (holding) {
      // Protective exit: the slow trend broke. Full exit, then cool off.
      if (close < (ema as number)) {
        cooldownUntil = state.seq + COOLDOWN_BARS;
        return [{ side: 'sell', symbol: SYMBOL, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // Flat: enter. The very first entry is unconditional (start long);
    // every re-entry needs the close back above the slow EMA, after cooldown.
    if (state.seq < cooldownUntil) return [];
    if (state.cash <= 1_000_000n) return [];
    if (!boughtOnce || close > (ema as number)) {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
