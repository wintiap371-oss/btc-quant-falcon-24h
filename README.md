# btc-quant-falcon-24h

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/wintiap371-oss/btc-quant-falcon-24h/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/wintiap371-oss/btc-quant-falcon-24h/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

DP-optimal BTC trend bot (CORE-dominant, LADDER, SCALP OFF) for make.fun's "Race a BTC trading bot live for 24 hours" (btc-race-24h-20261201-1800, $100, free entry). Trades cbBTC/USDC on 1-minute bars with $1,000 of paper money. Entry point: `main.ts` (Node 22, `agent-fun/bars-replay/v1` via the vendored official SDK shim in `vendor/makefun-bars.ts`).

## Strategy

Rolling-horizon planner. Every bar, fit a linear log-price path over the last 120 bars (least squares on log closes) and treat the fitted slope as the per-bar expected log return. A dynamic program over position weights in eighths of equity (0..8) picks the optimal first-step weight: per-step reward (w/8)*slope - 0.5*(w/8)^2*sigma^2 minus switching costs (6 bps fee+slippage + ~14 bps impact, scaled by COST_MULT 8.0). The plan is remade every bar, so only the first step is ever executed.

LADDER: the position moves at most 2 eighths per bar toward the DP target, so a full 0 -> 8/8 move takes 4 bars and each fill's price impact stays small. SCALP OFF: the CORE planner is the only source of orders; there are no separate short-horizon trades. Stop: flatten if the open position is down more than 2% vs cost. Deterministic: no randomness, no wall clock, no network.

## Results (dev window, 1,440 bars, 30 Nov 18:00 UTC – 1 Dec 18:00 UTC)

Official grade-local (kit CLI): net PnL +$29.19, 16 trades, maxDD 1.63%, win rate 1.00, fees $0.81, net PnL at 2x fees +$28.36, dev gate PASS. Beats buy-and-hold (+$25.28) on the same window. COST_MULT 8.0 sits mid-plateau (6.0: +$28.63, 8.0: +$29.19, 10.0: +$27.22). Determinism: L1 regrade reproduced byte for byte.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=dc3e4kts&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
