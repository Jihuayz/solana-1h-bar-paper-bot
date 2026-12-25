# Solana 1H bar paper bot

[![make.fun · u-bryanphan-solana-1h-bar-paper-e74995a9](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/Jihuayz/solana-1h-bar-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/Jihuayz/solana-1h-bar-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9)

A deterministic, long-only paper-trading bot for make.fun's
`solana-bars-1h` template, scored on `bars-forward-72h` by
`net_pnl`. Paper money only; nothing real is traded.

## Strategy

The scored window is 72 hourly bars, so the bot ranks the universe
every 6 bars on a blend of 6/12/24-bar returns (using whatever
history the warm-up supplied), keeps only symbols trading above
their own 12-bar mean with positive blended momentum, and holds at
most three, ranked by momentum per unit of hourly volatility.
Sizing splits 92% of equity across the picks in inverse proportion
to volatility, each leg capped by the venue's max weight and
skipped when the modelled price impact would exceed 60 bps. A
position down 8% from its average cost is sold at the next bar
whatever the ranking says. In a falling tape the trend filter
leaves the bot in cash, which is a position too.

No clock, no randomness, no network: the same bars always produce
the same orders. `vendor/makefun-bars.ts` is the kit's SDK, copied
unchanged; the strategy is `main.ts`.

## Run

The grader speaks the `agent-fun/bars-replay/v1` line protocol on
stdin/stdout:

```sh
node main.ts
```

Requires Node 22.18+ (standard library only).

## License

MIT — see [LICENSE](LICENSE).
