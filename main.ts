// Solana 1H bar paper bot: cross-sectional momentum with a trend
// filter, volatility-aware sizing and a hard stop, long only.
//
// The scored window is 72 hourly bars, so the bot cannot wait a day
// to learn anything: it ranks the universe every 6 bars on a blend
// of 6/12/24-bar returns (whatever history the warm-up supplied),
// keeps only symbols whose price sits above their own 12-bar mean
// and whose blended momentum is positive, and holds at most three.
// Sizing splits 92% of equity across the picks in inverse
// proportion to their recent hourly volatility, each leg capped by
// the venue's max weight and skipped when the modelled price
// impact of the trade would exceed 60 bps. A position that falls
// 8% below its average cost is sold at the next bar whatever the
// ranking says; cash is a position too, and in a falling tape the
// trend filter simply leaves the bot in it.
//
// Deterministic: no clock, no randomness, no network. Prices are
// compared as scaled bigints from the protocol; only ratios are
// taken as floats, which is exact enough for ranking.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 6; // bars between ranking passes
const MAX_HOLDS = 3;
const HORIZONS = [6, 12, 24] as const;
const HORIZON_WEIGHTS = [0.5, 0.3, 0.2] as const;
const TREND_BARS = 12;
const STOP_LOSS = 0.92; // sell below 92% of average cost
const DEPLOY = 0.92; // fraction of equity the picks may use
const MAX_IMPACT_BPS = 60n;
const MAX_SLIPPAGE_BPS = 300;
const MIN_MOMENTUM = 0.002; // below this the round-trip fees eat the signal

/** Latest close of each symbol per batch seq (null before its first bar). */
const closes = new Map<string, (bigint | null)[]>();
let nextRebalance = 0;
let entering: { symbol: string; share: number }[] | null = null;
/** Seq until which a stopped-out symbol stays benched, by symbol. */
const benchedUntil = new Map<string, number>();

function series(symbol: string): number[] {
  const raw = closes.get(symbol) ?? [];
  const out: number[] = [];
  for (const c of raw) if (c !== null) out.push(Number(c));
  return out;
}

/** Blended momentum and hourly volatility for one symbol, or null. */
function score(symbol: string): { momentum: number; vol: number } | null {
  const px = series(symbol);
  if (px.length < 7) return null;
  const last = px[px.length - 1];
  let momentum = 0;
  let used = 0;
  for (let i = 0; i < HORIZONS.length; i++) {
    const h = HORIZONS[i];
    if (px.length > h) {
      momentum += HORIZON_WEIGHTS[i] * (last / px[px.length - 1 - h] - 1);
      used += HORIZON_WEIGHTS[i];
    }
  }
  if (used === 0) return null;
  momentum /= used;
  const window = px.slice(-Math.min(TREND_BARS, px.length));
  const mean = window.reduce((a, b) => a + b, 0) / window.length;
  if (last <= mean) return null; // trend filter: below its own mean, no buy
  let sq = 0;
  let n = 0;
  for (let i = Math.max(1, px.length - 24); i < px.length; i++) {
    const r = Math.log(px[i] / px[i - 1]);
    sq += r * r;
    n++;
  }
  const vol = n > 0 ? Math.sqrt(sq / n) : 0.01;
  return { momentum, vol: Math.max(vol, 0.002) };
}

/** The picks for this rebalance, best first, with inverse-vol shares. */
function picks(state: BarsState): { symbol: string; share: number }[] {
  const slots = Math.min(MAX_HOLDS, state.hello.caps.max_open_positions, state.hello.caps.max_orders_per_bar);
  const ranked = state.hello.symbols
    .map(({ symbol }) => ({ symbol, s: score(symbol) }))
    .filter((x) => x.s !== null && x.s.momentum > MIN_MOMENTUM && state.seq >= (benchedUntil.get(x.symbol) ?? 0))
    .sort((a, b) => b.s!.momentum / b.s!.vol - a.s!.momentum / a.s!.vol)
    .slice(0, slots);
  const inv = ranked.map((x) => 1 / x.s!.vol);
  const total = inv.reduce((a, b) => a + b, 0);
  return ranked.map((x, i) => ({ symbol: x.symbol, share: total > 0 ? inv[i] / total : 0 }));
}

function buys(state: BarsState, want: { symbol: string; share: number }[]): BuyInput[] {
  const { caps, fees } = state.hello;
  const orders: BuyInput[] = [];
  for (const { symbol, share } of want) {
    if (state.positions.has(symbol) || state.close(symbol) === null) continue;
    const target = (BigInt(Math.round(DEPLOY * share * 10_000)) * state.equity) / BPS;
    const room = state.weightRoom(symbol);
    const slice = target < room ? target : room;
    const spend = slice < state.cash ? slice : state.cash;
    if (spend <= 0n || spend < BigInt(fees.min_notional_quote_units)) continue;
    const impact = state.impactBps(symbol, spend);
    if (impact !== null && impact > MAX_IMPACT_BPS) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
    if (orders.length >= caps.max_orders_per_bar) break;
  }
  return orders;
}

/** Positions trading below the stop, valued at the latest close. */
function stopped(state: BarsState): string[] {
  const out: string[] = [];
  for (const [symbol, p] of state.positions) {
    const value = state.value(symbol, p.qty);
    if (value > 0n && Number(value) < STOP_LOSS * Number(p.cost)) out.push(symbol);
  }
  return out;
}

await runBars({
  onHello(state) {
    nextRebalance = state.warmupBars;
  },
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const list = closes.get(symbol) ?? [];
      list.push(state.close(symbol));
      closes.set(symbol, list);
    }
    if (state.warmingUp) return [];
    const sellAll = (symbols: string[]): OrderInput[] =>
      symbols
        .filter((s) => state.positions.has(s))
        .slice(0, state.hello.caps.max_orders_per_bar)
        .map((symbol) => ({
          side: 'sell' as const,
          symbol,
          qty: state.positions.get(symbol)!.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        }));
    if (entering !== null) {
      const want = entering;
      entering = null;
      return buys(state, want);
    }
    const stops = stopped(state);
    if (stops.length > 0) {
      for (const s of stops) benchedUntil.set(s, batch.seq + 12);
      return sellAll(stops);
    }
    if (batch.seq < nextRebalance) return [];
    nextRebalance = batch.seq + REBALANCE_EVERY;
    const want = picks(state);
    const keep = new Set(want.map((w) => w.symbol));
    const sells = [...state.positions.keys()].filter((s) => !keep.has(s));
    if (sells.length === 0) return buys(state, want);
    entering = want; // buy next bar, once the sell proceeds are cash
    return sellAll(sells);
  },
});
