# FALCON-24h — BTC Race 24h trading bot

Rule-based, deterministic, long-only bot for the make.fun competition
**"BTC Race 24h"** (`btc-race-24h-20261201-1800`, $100, free entry).
Trades cbBTC/USDC on 1-minute bars with $1,000 of paper money.
Entry point: `main.ts` (Node 22, `agent-fun/bars-replay/v1` via the vendored
official SDK shim in `vendor/makefun-bars.ts`).

## Strategy

Two engines, one open position at a time. Decisions are made on a bar's
close and fill at the next bar's open. No network, no wall clock, no
randomness.

**CORE — trend ride (the money-maker).** Entry when ALL hold (from bar 120):
- close >= highest close of the previous 60 bars (breakout; 50-bar is a
  cliff and fails outright),
- close > EMA50 and EMA9 > EMA21,
- RSI14 <= 75 (blocks overbought false breakouts).

Buy `min($900, cash)`. Exit on stop loss -60 bps or time exit 190 bars —
no take-profit, no trailing stop, no reversal exit (all tested, all -EV).

**LADDER — inside a CORE position.** Trim 15% of the position each time the
price rises another +25 bps from +40 bps unrealized (max 6 trims per cycle),
and re-add up to $200 on a -12 bps pullback or RSI7 <= 40. It banks partial
gains and adds trades while CORE rides a trend.

**SCALP — evaluated and DISABLED for this race.** In the 4h round the scalp
engine existed only to buy trade-count (the race needed >= 20 trades): it
lost -$10.81 on dev as a deliberate tax. This 24h race needs only >= 1
trade, so the tax is pure cost. Tested on this round's dev window:

| Variant (simulator, new dev window) | Net PnL | Trades | maxDD |
|---|---:|---:|---:|
| FALCON as-is (CORE+SCALP+LADDER) | +$11.54 | 146 | 2.36% |
| **CORE-dominant, SCALP off (chosen)** | **+$20.23** | **38** | **1.99%** |
| SCALP threshold 60 (reduced) | +$16.27 | 84 | 2.13% |
| SCALP threshold 70 | +$18.92 | 52 | 2.05% |

38 trades is far above the 1-trade bar, and even the quietest 240-bar block
on dev still makes 3 trades. SCALP stays off.

**Guard.** No new entries while running drawdown exceeds 8% (race limit 25%).

## Results (dev window, 1,440 bars, 30 Nov 18:00 UTC – 1 Dec 18:00 UTC)

BTC 58,778 -> 60,463 (+2.87%): rising for ~18h, then -1.19% in the last 6h.

| Metric | Simulator | Official harness (`grade-local`) |
|---|---:|---:|
| Net PnL | +$20.23 | +$20.23 |
| Trades | 38 | 38 |
| maxDD | 1.99% | 1.99% |
| Dev gate (PnL > $0) | PASS | PASS |

Simulator and harness agree to the cent. CORE made +$20.23 across 5 cycles
(60% win rate); the ladder added 28 trades at a net cost of ~$1.28 versus
no-ladder, keeping the trade count comfortable. Exact harness figures:
net PnL +$20.225134, maxDD 1.9948%, Sharpe 0.029, net PnL at 2x fees
+$14.66. Determinism: `l1.reproduced: true` (two runs, byte-identical
action logs), status `finished`, valid `true`, no errors.

Sensitivity on the new window (SCALP off): tmax 180 +$21.63 / 190 +$20.23 /
200 +$18.99 / 150 +$7.62 (cliff, avoided); SL 50 +$20.93 / 60 +$20.23 /
70 +$16.06; size 800 +$19.32 / 900 +$20.23 / 1000 +$20.09; RSI max 80
+$18.46; breakout 70 +$19.73. Parameters sit mid-plateau, not on a peak:
190 was kept as the middle of the 180–200 ridge rather than chasing 180.

## How it works

- Indicators (EMA9/21/50, RSI7/14 Wilder, all from closes) are updated
  incrementally per bar, exactly matching the research simulator's
  definitions; no decisions before bar 120.
- Position, cost basis and cash are read from the harness account each
  batch, so fills (which land a bar after the decision) are tracked exactly.
- At most 2 orders per reply in practice (one order, or a trim/re-add);
  buys are whole dollars, >= $100, never more than cash on hand; sells use
  the exact position quantity (trim = 15% floored, only if the trim and the
  remainder are each worth >= $100). `max_slippage_bps` is 10,000, matching
  the research fill model.

## Files

- `main.ts` — the bot (strategy + protocol loop).
- `vendor/makefun-bars.ts` — official kit SDK shim, byte-for-byte copy.
- `LICENSE` — MIT. `README.md` — this file.

## Verify locally

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --json
```
