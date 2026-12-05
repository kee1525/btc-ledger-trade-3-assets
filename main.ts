// BTC Ledger bot: trend-following with a drawdown-aware exposure cap.
//
// Prices arrive quoted in BTC, so buying an asset is a bet that it beats BTC,
// not merely that it rises in dollars. The score is the final BTC balance
// multiplied by one minus the worst equity drawdown, and every trade pays
// 0.3% with a 20%-of-holdings minimum. Those three facts drive the design:
// trade rarely, only on a multi-hour trend, cap total exposure, and leave on
// a wide trailing stop rather than reacting to single candles (the house
// candle-momentum baseline churns hundreds of trades and pays the fee away).
//
// The bot mirrors the ledger exactly (cash, quantities, pending fills at the
// next candle's open, fees) so its exposure and position decisions use the
// same numbers the grader does. Everything is deterministic: no randomness,
// no clock, no network, no files.

const STEP_MS = 15 * 60_000;
const SCALE = 1_000_000_000_000n; // pBTC per BTC, and quantity units per asset unit

// Strategy parameters (see STRATEGY.md).
const LOOKBACK = 32; // steps (8 hours) for the trend return
const ENTRY_RETURN = 0.003; // minimum lookback return to enter
const FAST = 12; // EMA spans, in steps
const SLOW = 48;
const BUY_PCT = 50; // percent of total holdings per entry
const MAX_POSITIONS = 2;
const MAX_EXPOSURE = 1.0; // fraction of equity, pending buys included
const TRAIL_STOP = 0.05; // exit if close falls this far below its peak since entry
const STOP_LOSS = 0.05; // exit if close falls this far below the fill price
const COOLDOWN = 48; // steps before re-entering an asset after an exit
const LAST_BUY_STEP = 280; // of 288; a later buy has almost no time to work
const FORCED_STEP = 240; // if nothing has traded by here, take one small position

type Decision = { action: 'hold' } | { action: 'buy' | 'sell'; pct: number };
const HOLD: Decision = { action: 'hold' };

interface AssetState {
  closes: number[];
  emaFast: number;
  emaSlow: number;
  qty: bigint;
  latest: bigint;
  entryPrice: number;
  peakClose: number;
  cooldownUntil: number;
}

interface Pending {
  asset: string;
  side: 'buy' | 'sell';
  amount: bigint; // spend (pBTC) for a buy, quantity for a sell
  decidedT: number;
}

const assets = new Map<string, AssetState>();
let cash = SCALE; // 1 BTC in pBTC
let pending: Pending[] = [];
let firstT: number | null = null;
let filledTrades = 0;

function stateFor(asset: string): AssetState {
  let s = assets.get(asset);
  if (!s) {
    s = {
      closes: [],
      emaFast: 0,
      emaSlow: 0,
      qty: 0n,
      latest: 0n,
      entryPrice: 0,
      peakClose: 0,
      cooldownUntil: -1,
    };
    assets.set(asset, s);
  }
  return s;
}

function equity(): bigint {
  let e = cash;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.latest > 0n) e += (s.qty * s.latest) / SCALE;
  }
  return e;
}

function exposure(): number {
  const e = equity();
  if (e <= 0n) return 0;
  let held = 0n;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.latest > 0n) held += (s.qty * s.latest) / SCALE;
  }
  for (const p of pending) if (p.side === 'buy') held += p.amount;
  return Number(held) / Number(e);
}

function positionCount(): number {
  let n = 0;
  for (const [asset, s] of assets) {
    if (s.qty > 0n || pending.some((p) => p.asset === asset && p.side === 'buy')) n++;
  }
  return n;
}

// Fill (or drop) this asset's pending order at this candle's open. An order
// decided on the immediately preceding step fills; an older one was rejected
// because the asset had no candle at the next step.
function settlePending(asset: string, t: number, open: bigint): void {
  const s = stateFor(asset);
  const rest: Pending[] = [];
  for (const p of pending) {
    if (p.asset !== asset) {
      rest.push(p);
      continue;
    }
    if (p.decidedT !== t - STEP_MS) continue; // rejected: no candle at next step
    if (p.side === 'buy') {
      const qty = (((p.amount * 9970n) / 10000n) * SCALE) / open;
      if (qty > 0n) {
        cash -= p.amount;
        s.qty += qty;
        s.entryPrice = Number(open);
        s.peakClose = Number(open);
        filledTrades++;
      }
    } else {
      const gross = (p.amount * open) / SCALE;
      cash += (gross * 9970n) / 10000n;
      s.qty -= p.amount;
      filledTrades++;
    }
  }
  pending = rest;
}

function decide(line: string): Decision {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (typeof asset !== 'string' || !Number.isSafeInteger(t)) return HOLD;
  if (typeof open !== 'string' || typeof close !== 'string') return HOLD;
  if (!/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)) return HOLD;
  const openB = BigInt(open);
  const closeB = BigInt(close);
  if (openB <= 0n || closeB <= 0n) return HOLD;

  if (firstT === null) firstT = t as number;
  const step = Math.round(((t as number) - firstT) / STEP_MS);
  const s = stateFor(asset);
  settlePending(asset, t as number, openB);
  s.latest = closeB;

  const closeN = Number(closeB);
  s.closes.push(closeN);
  const aFast = 2 / (FAST + 1);
  const aSlow = 2 / (SLOW + 1);
  s.emaFast = s.closes.length === 1 ? closeN : s.emaFast + aFast * (closeN - s.emaFast);
  s.emaSlow = s.closes.length === 1 ? closeN : s.emaSlow + aSlow * (closeN - s.emaSlow);

  const hasPending = pending.some((p) => p.asset === asset);
  const held = s.qty > 0n;

  if (held && !hasPending) {
    if (closeN > s.peakClose) s.peakClose = closeN;
    const trail = s.peakClose > 0 ? closeN / s.peakClose - 1 : 0;
    const pnl = s.entryPrice > 0 ? closeN / s.entryPrice - 1 : 0;
    if (trail <= -TRAIL_STOP || pnl <= -STOP_LOSS) {
      const want = (equity() * 100n) / 100n;
      let qty = (want * SCALE) / closeB;
      if (qty > s.qty) qty = s.qty;
      if (qty > 0n) {
        pending.push({ asset, side: 'sell', amount: qty, decidedT: t as number });
        s.cooldownUntil = step + COOLDOWN;
        return { action: 'sell', pct: 100 };
      }
    }
    return HOLD;
  }
  if (held || hasPending) return HOLD;

  // Entry: a multi-hour uptrend against BTC, confirmed by the EMA spread.
  if (step >= LAST_BUY_STEP || step < s.cooldownUntil) return HOLD;
  if (positionCount() >= MAX_POSITIONS) return HOLD;
  if (exposure() + BUY_PCT / 100 > MAX_EXPOSURE + 1e-9) return HOLD;

  let signal = false;
  if (s.closes.length > LOOKBACK) {
    const ret = closeN / s.closes[s.closes.length - 1 - LOOKBACK] - 1;
    signal = ret >= ENTRY_RETURN && s.emaFast > s.emaSlow;
  }
  // The prize bar needs at least one filled trade. If no trend ever fired,
  // take one minimum-size position late rather than finish tradeless.
  const forced =
    !signal && filledTrades === 0 && positionCount() === 0 && step >= FORCED_STEP && asset === 'ETH';
  if (!signal && !forced) return HOLD;

  const pct = forced ? 20 : BUY_PCT;
  const spend = (equity() * BigInt(pct)) / 100n;
  const reserved = pending
    .filter((p) => p.side === 'buy')
    .reduce((sum, p) => sum + p.amount, 0n);
  if (spend <= 0n || spend > cash - reserved) return HOLD;
  pending.push({ asset, side: 'buy', amount: spend, decidedT: t as number });
  return { action: 'buy', pct };
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  const out = `${JSON.stringify(decide(line))}\n`;
  if (!process.stdout.write(out)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
