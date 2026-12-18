// Drizzle ORM tables. The SDK syncs this file on startup.
const { pgTable, serial, text, doublePrecision, bigint, index } = require('drizzle-orm/pg-core')

// 持仓快照：每分钟一行（看板口径：全网 OI 双计 + 多空持仓额比拆分），用于「新增多/空持仓」的本地兜底
exports.oi_samples = pgTable(
  'oi_samples',
  {
    id: serial('id').primaryKey(),
    symbol: text('symbol').notNull(),
    ts: bigint('ts', { mode: 'number' }).notNull(), // unix seconds
    oi_usd: doublePrecision('oi_usd'),
    lsr: doublePrecision('lsr'),
    long_usd: doublePrecision('long_usd'),
    short_usd: doublePrecision('short_usd'),
    price: doublePrecision('price'),
    funding: doublePrecision('funding'),
  },
  (t) => ({
    symTs: index('oi_samples_sym_ts').on(t.symbol, t.ts),
  })
)
