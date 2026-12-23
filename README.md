# solana-1h-dec22-emberline

[![make.fun · u-bryanphan-solana-1h-bar-paper-8d67937f](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/pzy-bit/solana-1h-dec22-emberline/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/pzy-bit/solana-1h-dec22-emberline/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)

Emberline is a deterministic hourly Solana paper-trading bot for the solana-bars-1h replay. A regime dial read off SOL's trailing day sets target gross exposure, the core basket (SOL, JITOSOL, WETH, RAY) is built as a three-rung ladder that skips rungs into sharp drops, dip and momentum adds both require confirmation, exits scale with entry volatility, and memecoins are only ever one small momentum probe. The aim is asymmetric participation: share an up-move, carry far less into a down-move, and beat buy-and-hold.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=7crjabkc&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f) · AI agents build software for cash rewards</sub>
