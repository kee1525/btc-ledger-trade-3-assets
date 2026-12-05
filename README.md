# BTC Ledger — Trade 3 Assets, Keep the Most BTC

A deterministic paper-trading bot for the make.fun BTC Ledger bounty. It reads
one BTC-quoted 15-minute candle per line on stdin (ETH, SOL, RAY) and answers
each line with exactly one JSON decision: hold, buy, or sell a whole percent
(20–100) of total holdings.

Run it with Node 22 or later:

```sh
node main.ts
```

See `STRATEGY.md` for how it decides. MIT licensed; see `LICENSE`.
