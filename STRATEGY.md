# Strategy

Prices are quoted in BTC, so a buy is a bet that the asset beats BTC over the
holding period, not that it rises in dollars. The score is the final BTC
balance times one minus the worst equity drawdown. Every trade pays 0.3% and
must be at least 20% of total holdings, filling at the next candle's open.

That arithmetic punishes churn: reacting to single 15-minute candles trades
hundreds of times and pays the fee away. This bot instead:

- **Enters rarely.** Only when an asset's BTC-quoted close is up at least
  0.2% over the last 32 steps (8 hours) and its 8-step EMA is above its
  32-step EMA.
- **Sizes for the drawdown term.** Each entry is 40% of total holdings, at
  most two positions, and total exposure (including pending buys) is capped
  at 80% of equity, so a single bad leg cannot dominate the equity curve.
- **Exits wide.** A position is sold in full only on a 3% trailing stop from
  its highest close since entry, or a 2.5% loss from its fill price. After
  an exit the asset cools down for 48 steps (12 hours) before it can be
  re-entered, which prevents stop-out/re-entry whipsaw.
- **Stops buying late.** No new entries after step 280 of 288; a position
  opened later has almost no time to overcome its fee.
- **Always trades at least once.** The prize bar requires a filled trade, so
  if no trend fired by step 240 the bot takes one minimum-size (20%) ETH
  position rather than finishing tradeless.

The bot mirrors the ledger exactly — cash, quantities, pending fills at the
next open, and fees, all in integer pBTC — so its exposure decisions use the
same numbers as the grader. It is deterministic: no randomness, no clock, no
network, no files.
