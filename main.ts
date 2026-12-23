// Emberline: a deterministic hourly paper-trading bot for the
// solana-bars-1h replay (bars-forward-72h). The final window is three
// whole UTC days that do not exist yet when entries close, and a prize
// needs net PnL above the house buy-and-hold baseline, so the design
// goal is asymmetric participation: be invested enough to share an
// up-move, but carry far less than full exposure into a down-move.
//
// How it trades, written fresh for this entry:
//   * A market-regime dial read off SOL itself. The trailing 24-bar
//     SOL return and its distance from a 48-bar average set a target
//     gross exposure between roughly one quarter and three quarters
//     of equity. A falling tape automatically shrinks every order.
//   * The core basket (SOL, JITOSOL, WETH, RAY) is built as a ladder
//     of three rungs spaced hours apart, and a rung is skipped when
//     that symbol has just dropped sharply, leaving cash for a
//     cheaper re-entry instead of averaging into a slide.
//   * Re-entries after a stop-out need a genuine turn: price back
//     above its short average with a positive 6-bar slope. Dip adds
//     on held names require the same stabilisation, never a knife.
//   * Exits are volatility-aware. Each position remembers the hourly
//     volatility at entry; the hard stop and the trailing give-back
//     scale with it, so a quiet asset is cut sooner than a jumpy one.
//   * Memecoins (FARTCOIN, POPCAT, WIF) are never core holdings.
//     One may be probed, small, only on a strong 18-bar advance that
//     is still making progress, and it carries the tightest stop.
//   * Late in the window the bot stops opening new risk and trims
//     into strength, because a fresh position near the end pays two
//     fees for almost no remaining upside.
// Deterministic throughout: no clock, no environment, no randomness;
// every order is a pure function of the bars and fills seen so far.

import { runBars } from './vendor/makefun-bars.ts';

type Order = {
  side: 'buy' | 'sell';
  symbol: string;
  notional_quote_units?: bigint;
  qty?: bigint;
  max_slippage_bps: number;
};

const CORE: Record<string, number> = {
  SOL: 0.34,
  JITOSOL: 0.22,
  WETH: 0.24,
  RAY: 0.2,
};
const MEMES = ['FARTCOIN', 'POPCAT', 'WIF'];
const SLIP = 250;
const LADDER = [0.45, 0.3, 0.25];
const LADDER_AT = [0, 9, 21];

interface Track {
  closes: number[];
  entry: number;
  peak: number;
  entryVol: number;
  rungs: number;
  adds: number;
  trimmed: boolean;
  cooledUntil: number;
  lastBar: number;
  meme: boolean;
}

const tracks = new Map<string, Track>();
let filled = 0;
let firstSeq = -1;

function track(symbol: string): Track {
  let t = tracks.get(symbol);
  if (!t) {
    t = {
      closes: [],
      entry: 0,
      peak: 0,
      entryVol: 0.01,
      rungs: 0,
      adds: 0,
      trimmed: false,
      cooledUntil: -1,
      lastBar: -99,
      meme: MEMES.includes(symbol),
    };
    tracks.set(symbol, t);
  }
  return t;
}

const last = (xs: number[]): number => xs[xs.length - 1] ?? 0;
const ago = (xs: number[], n: number): number =>
  xs[Math.max(0, xs.length - 1 - n)] ?? last(xs);
const ret = (xs: number[], n: number): number => {
  const a = ago(xs, n);
  return a > 0 ? last(xs) / a - 1 : 0;
};
function mean(xs: number[], n: number): number {
  const slice = xs.slice(-n);
  return slice.length ? slice.reduce((s, x) => s + x, 0) / slice.length : 0;
}
function hourlyVol(xs: number[]): number {
  const diffs: number[] = [];
  for (let i = Math.max(1, xs.length - 24); i < xs.length; i++) {
    if (xs[i - 1] > 0) diffs.push(Math.abs(xs[i] / xs[i - 1] - 1));
  }
  if (!diffs.length) return 0.01;
  return Math.min(0.04, Math.max(0.004, mean(diffs, diffs.length)));
}
const clamp = (x: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, x));

await runBars({
  onBatch(state: any, batch: any): Order[] {
    const orders: Order[] = [];
    const seq: number = state.seq;
    for (const bar of batch.bars) {
      const t = track(bar.symbol);
      t.closes.push(Number(BigInt(bar.c)));
      if (t.closes.length > 120) t.closes.shift();
    }
    if (state.warmingUp) return orders;
    if (firstSeq < 0) firstSeq = seq;
    const barNo = seq - firstSeq;
    for (const fill of batch.fills ?? []) {
      if (fill.status === 'filled') filled += 1;
    }

    const equity: bigint = state.equity;
    if (equity <= 0n) return orders;
    const equityNum = Number(equity);
    const cash: bigint = state.cash;
    const held = (symbol: string): number => {
      const pos = state.positions.get(symbol);
      return pos ? Number(state.value(symbol, pos.qty)) / equityNum : 0;
    };
    let exposure = 0;
    for (const symbol of state.positions.keys()) exposure += held(symbol);

    // Regime dial from SOL: trend over a day plus distance from the
    // two-day average. Strong tape -> up to 74% gross; weak -> 26%.
    const sol = track('SOL').closes;
    const solTrend = ret(sol, 24);
    const solStretch = mean(sol, 48) > 0 ? last(sol) / mean(sol, 48) - 1 : 0;
    const regime = clamp(0.48 + solTrend * 2.1 + solStretch * 1.5, 0.18, 0.78);
    const late = barNo >= 60;

    const buy = (symbol: string, fraction: number): boolean => {
      if (orders.length >= 10 || fraction <= 0) return false;
      if (exposure + fraction > regime + 0.06) return false;
      let notional = BigInt(Math.floor(equityNum * fraction));
      const room: bigint = state.weightRoom(symbol);
      if (notional > room) notional = room;
      if (notional > cash) notional = cash;
      if (notional < 2_500_000n) return false;
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: notional,
        max_slippage_bps: SLIP,
      });
      exposure += Number(notional) / equityNum;
      const t = track(symbol);
      const close = last(t.closes);
      const before = held(symbol) * equityNum;
      t.entry =
        t.entry > 0 && before > 0
          ? (t.entry * before + close * Number(notional)) /
            (before + Number(notional))
          : close;
      if (close > t.peak) t.peak = close;
      t.entryVol = hourlyVol(t.closes);
      t.lastBar = barNo;
      return true;
    };

    const sell = (symbol: string, fraction: number): boolean => {
      if (orders.length >= 10) return false;
      const pos = state.positions.get(symbol);
      if (!pos || pos.qty <= 0n) return false;
      let qty = (pos.qty * BigInt(Math.round(fraction * 1000))) / 1000n;
      if (qty <= 0n || qty > pos.qty) qty = pos.qty;
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIP });
      const t = track(symbol);
      t.lastBar = barNo;
      if (fraction >= 0.999) {
        t.entry = 0;
        t.peak = 0;
        t.adds = 0;
        t.trimmed = false;
        t.cooledUntil = barNo + 12;
      }
      return true;
    };

    // 1) Exits: volatility-scaled hard stop, trailing give-back once
    //    well in profit, one strength trim, and a late-window trim.
    for (const symbol of [...state.positions.keys()]) {
      const t = track(symbol);
      const close = last(t.closes);
      if (!close || t.entry <= 0) continue;
      if (close > t.peak) t.peak = close;
      const gain = close / t.entry - 1;
      const peakGain = t.peak / t.entry - 1;
      const giveBack = t.peak > 0 ? close / t.peak - 1 : 0;
      const stop = -(t.meme ? 0.05 : clamp(t.entryVol * 4.6, 0.034, 0.072));
      if (gain <= stop) {
        sell(symbol, 1);
        continue;
      }
      const trailArm = t.meme ? 0.06 : 0.09;
      const trailGive = -(t.meme ? 0.03 : clamp(t.entryVol * 3.5, 0.03, 0.06));
      if (peakGain >= trailArm && giveBack <= trailGive) {
        sell(symbol, 1);
        continue;
      }
      if (!t.trimmed && gain >= (t.meme ? 0.1 : 0.14)) {
        if (sell(symbol, 0.45)) t.trimmed = true;
        continue;
      }
      if (barNo >= 66 && gain >= 0.05 && !t.trimmed) {
        if (sell(symbol, 0.5)) t.trimmed = true;
      }
    }

    // 2) Core ladder: three rungs, each scaled by the regime dial,
    //    skipped into a fresh sharp drop for that symbol.
    if (!late) {
      for (const [symbol, share] of Object.entries(CORE)) {
        const t = track(symbol);
        if (t.rungs >= LADDER.length) continue;
        if (barNo < LADDER_AT[t.rungs]) continue;
        if (barNo < t.cooledUntil) continue;
        if (ret(t.closes, 6) <= -0.045 && t.rungs > 0) {
          t.rungs += 1; // skip this rung; dip logic may re-enter cheaper
          continue;
        }
        const size = share * LADDER[t.rungs] * regime;
        if (buy(symbol, size)) t.rungs += 1;
      }
    }

    // 3) Stabilised dip adds and post-stop re-entries on core names:
    //    below the day high, back above the short average, rising.
    if (!late) {
      for (const symbol of Object.keys(CORE)) {
        const t = track(symbol);
        if (barNo < t.cooledUntil || barNo - t.lastBar < 7) continue;
        if (t.adds >= 3 || t.closes.length < 30) continue;
        const close = last(t.closes);
        const high24 = Math.max(...t.closes.slice(-24));
        const dip = high24 > 0 ? close / high24 - 1 : 0;
        const turning = close >= mean(t.closes, 6) && ret(t.closes, 6) > 0.004;
        const weight = held(symbol);
        if (dip <= -0.035 && dip >= -0.13 && turning && weight < 0.24) {
          if (buy(symbol, 0.045 * regime + 0.015)) t.adds += 1;
        }
      }
    }

    // 3b) Momentum adds: if the tape turns up after a cautious ladder,
    //     a core name in a confirmed 18-bar advance earns one extra
    //     rung, so a regime flip is not watched from the sidelines.
    if (!late && barNo >= 18) {
      for (const symbol of Object.keys(CORE)) {
        const t = track(symbol);
        if (barNo - t.lastBar < 10 || t.adds >= 3) continue;
        if (t.closes.length < 30) continue;
        const advancing =
          ret(t.closes, 18) >= 0.06 &&
          ret(t.closes, 4) > 0 &&
          last(t.closes) >= mean(t.closes, 12);
        if (advancing && held(symbol) < 0.26) {
          if (buy(symbol, 0.05 * regime + 0.02)) t.adds += 1;
        }
      }
    }

    // 4) At most one memecoin probe, only on a strong advance that
    //    has not already rolled over, sized small against the regime.
    const memeHeld = MEMES.some((m) => state.positions.has(m));
    if (!memeHeld && !late && barNo >= 10 && solTrend > -0.02) {
      let best = '';
      let bestRet = 0.1;
      for (const symbol of MEMES) {
        const t = track(symbol);
        if (barNo < t.cooledUntil || t.closes.length < 30) continue;
        const advance = ret(t.closes, 18);
        if (advance > bestRet && ret(t.closes, 4) > 0) {
          best = symbol;
          bestRet = advance;
        }
      }
      if (best) buy(best, 0.028 + regime * 0.02);
    }

    // 5) Guardrail insurance: the minimum-trades bar must clear even
    //    in a tape so weak that every rung was skipped.
    if (barNo >= 52 && filled + orders.length < 8) {
      buy('SOL', 0.02);
      if (filled + orders.length < 8) buy('WETH', 0.02);
    }

    return orders;
  },
});
