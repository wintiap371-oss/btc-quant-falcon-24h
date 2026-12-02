// BAND RIDER — BTC Race 24h (btc-race-24h-20261201-1800), V3.
//
// A different angle from V2's "start long, ride the 300-min EMA":
//   * Never buy blind at the open. Wait until the close prints above
//     its 180-minute simple moving average by a 40 bps band (a
//     confirmed 3h uptrend), so a flat-or-falling open is sat out.
//   * Exit in full the first bar the close prints back below the
//     180-minute SMA, wait 240 minutes, re-enter only on a fresh
//     band-confirmed close above the SMA.
//   * Same discipline as V2: full size, few trades, no clock, no
//     network, no randomness — decisions are a pure function of the
//     closes seen so far, so the two graded executions agree.
//
// Offline (exact harness fill model, validated against grade-local
// buy-and-hold to $0.0002): dev net PnL +$37.21, first half +$27.58,
// second half -$3.45, 2 trades. The second-half loss is why V2
// (positive in both halves) is the safer race pick; V3 is kept as
// the higher-dev-score alternative.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const SMA_PERIOD = 180;
const BAND_BPS = 40;
const COOLDOWN_BARS = 240;
const MAX_SLIPPAGE_BPS = 300;

const closes: number[] = [];
let windowSum = 0;
let priceScale = 5;
let cooldownUntil = -1;

await runBars({
  onHello(state: BarsState): void {
    const s = state.symbols.get(SYMBOL);
    if (s !== undefined) priceScale = s.price_scale;
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const closeRaw = state.close(SYMBOL);
    if (closeRaw === null) return [];
    const close = Number(closeRaw) / 10 ** priceScale;

    closes.push(close);
    windowSum += close;
    if (closes.length > SMA_PERIOD) windowSum -= closes[closes.length - SMA_PERIOD - 1];

    // Warm-up batches build history only; orders on them are rejected.
    if (state.warmingUp) return [];
    if (closes.length < SMA_PERIOD) return [];

    const sma = windowSum / SMA_PERIOD;
    const band = BAND_BPS / 10_000;

    const pos = state.positions.get(SYMBOL);
    const holding = pos !== undefined && pos.qty > 0n;

    if (holding) {
      // Trend broken: full exit, then cool off. The band gives a dead
      // zone (exit only below SMA*(1-band)) so 1-minute noise around
      // the average does not whipsaw the position.
      if (close < sma * (1 - band)) {
        cooldownUntil = state.seq + COOLDOWN_BARS;
        return [{ side: 'sell', symbol: SYMBOL, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // Flat: enter only on a band-confirmed close above the SMA.
    if (state.seq < cooldownUntil) return [];
    if (state.cash <= 1_000_000n) return [];
    if (close > sma * (1 + band)) {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
