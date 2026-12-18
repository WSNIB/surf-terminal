// xStocks — tokenized equities issued by Backed Finance on Solana.
// Surf data API has no perp/spot market data for these (they trade on Solana DEXes),
// so the dashboard treats them as informational tokens rather than tradeable perps.
//
// 准确性强化（对齐知识库·主题一）：
//  • 发行方唯一真相 = Backed（Backed Assets AG，瑞士）。每枚 = 1 股真实标的，
//    受监管托管方持有储备，法律形式为 tracker certificate；Chainlink Proof of
//    Reserve (PoR) + 链上供应量双向核验 1:1 足额抵押。
//  • 规范地址：Solana 为规范链（SPL, decimals=8）；EVM 各链合约地址完全相同
//    (decimals=18)。下方为知识库快照的规范 mint / EVM 地址，用于「真伪校验」——
//    Jupiter 搜到的 mint 必须与规范 mint 一致，否则判为山寨/仿盘。
//  • 发行方去重：xStocks(Backed) ≠ Dinari(dShares) ≠ Robinhood Stock Tokens ≠
//    Ondo ≠ Swarm。同名标的不同发行方，地址/储备/合规主体都不同，严禁混用。
//  • copycat 过滤：解析到的代币市值 < $1万 或 24h 量 < $1千 判为仿盘，需重查。
//  • 合规边界：禁止美国公民/居民/纳税人持有交易（未按美国证券法注册）。

const ISSUER = 'Backed Finance (Backed Assets AG · 瑞士)'
const RESERVE_MODEL = '1:1 tracker certificate · 受监管托管方持有真实股票储备 · Chainlink PoR + 链上供应量核验'
// 同名标的的其它发行方（用于「发行方去重」提示，严禁混用地址）
const OTHER_ISSUERS = ['Dinari (dShares)', 'Robinhood Stock Tokens', 'Ondo Global Markets', 'Swarm']

// 规范地址表（知识库快照）。sol = Solana 规范 mint(decimals 8)；evm = EVM 各链通用地址(decimals 18)。
// 未收录 evm 的以 null 表示（该标的暂无/未公布 EVM 通用地址）。
const CANON = {
  TSLAX: { sol: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', evm: '0x8ad3c73f833d3f9a523ab01476625f269aeb7cf0' },
  NVDAX: { sol: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh', evm: '0xc845b2894dbddd03858fd2d643b4ef725fe0849d' },
  AAPLX: { sol: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp', evm: '0x9d275685dc284c8eb1c79f6aba7a63dc75ec890a' },
  SPYX: { sol: 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W', evm: '0x90a2a4c76b5d8c0bc892a69ea28aa775a8f2dd48' },
  CRCLX: { sol: 'XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1', evm: '0xfebded1b0986a8ee107f5ab1a1c5a813491deceb' },
  MSTRX: { sol: 'XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ', evm: '0xae2f842ef90c0d5213259ab82639d5bbf649b08e' },
  GOOGLX: { sol: 'XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN', evm: '0xe92f673ca36c5e2efd2de7628f815f84807e803f' },
  COINX: { sol: 'Xs7ZdzSHLU9ftNJsii5fCeJhoRWSC32SQGzGQtePxNu', evm: null },
  METAX: { sol: 'Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu', evm: null },
  MSFTX: { sol: 'XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX', evm: null },
  AMZNX: { sol: 'Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg', evm: null },
  QQQX: { sol: 'Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ', evm: null },
  GLDX: { sol: 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re', evm: null },
  HOODX: { sol: 'XsvNBAYkrDRNhA7wPHQfX3ZUXZyZLdnCQDfHZ56bzpg', evm: null },
  PLTRX: { sol: 'XsoBhf2ufR8fTyNSjqfU71DYGaE6Z3SUGAidpzriAA4', evm: null },
}

const XSTOCKS = [
  // ETFs & macro
  { symbol: 'SPYx', name: 'S&P 500 ETF', underlying: 'SPY', sector: 'ETF · 大盘指数' },
  { symbol: 'QQQx', name: 'Nasdaq 100 ETF', underlying: 'QQQ', sector: 'ETF · 科技指数' },
  { symbol: 'SPCXx', name: 'SPAC & New Issue ETF', underlying: 'SPCX', sector: 'ETF · SPAC 新股' },
  { symbol: 'GLDx', name: 'Gold ETF', underlying: 'GLD', sector: '商品 · 黄金' },
  { symbol: 'TLTx', name: '20+ Yr Treasury Bond ETF', underlying: 'TLT', sector: '债券 · 长期美债' },

  // Big tech
  { symbol: 'AAPLx', name: 'Apple', underlying: 'AAPL', sector: '科技 · 硬件' },
  { symbol: 'NVDAx', name: 'NVIDIA', underlying: 'NVDA', sector: '科技 · 半导体/AI' },
  { symbol: 'MSFTx', name: 'Microsoft', underlying: 'MSFT', sector: '科技 · 软件' },
  { symbol: 'GOOGLx', name: 'Alphabet (Google)', underlying: 'GOOGL', sector: '科技 · 互联网' },
  { symbol: 'AMZNx', name: 'Amazon', underlying: 'AMZN', sector: '科技 · 电商/云' },
  { symbol: 'METAx', name: 'Meta Platforms', underlying: 'META', sector: '科技 · 社交' },
  { symbol: 'NFLXx', name: 'Netflix', underlying: 'NFLX', sector: '科技 · 流媒体' },
  { symbol: 'TSLAx', name: 'Tesla', underlying: 'TSLA', sector: '汽车 · 新能源' },
  { symbol: 'PLTRx', name: 'Palantir', underlying: 'PLTR', sector: '科技 · 数据/AI' },

  // Crypto-adjacent equities
  { symbol: 'COINx', name: 'Coinbase', underlying: 'COIN', sector: '加密 · 交易所' },
  { symbol: 'MSTRx', name: 'MicroStrategy', underlying: 'MSTR', sector: '加密 · BTC 财库' },
  { symbol: 'HOODx', name: 'Robinhood', underlying: 'HOOD', sector: '加密 · 经纪商' },
  { symbol: 'CRCLx', name: 'Circle', underlying: 'CRCL', sector: '加密 · 稳定币发行方' },

  // Financials
  { symbol: 'JPMx', name: 'JPMorgan Chase', underlying: 'JPM', sector: '金融 · 银行' },
  { symbol: 'BACx', name: 'Bank of America', underlying: 'BAC', sector: '金融 · 银行' },
  { symbol: 'BRKBx', name: 'Berkshire Hathaway B', underlying: 'BRK.B', sector: '金融 · 控股' },

  // Healthcare
  { symbol: 'LLYx', name: 'Eli Lilly', underlying: 'LLY', sector: '医疗 · 减肥药' },
  { symbol: 'JNJx', name: 'Johnson & Johnson', underlying: 'JNJ', sector: '医疗' },
  { symbol: 'PFEx', name: 'Pfizer', underlying: 'PFE', sector: '医疗 · 制药' },

  // Consumer / energy
  { symbol: 'WMTx', name: 'Walmart', underlying: 'WMT', sector: '零售' },
  { symbol: 'KOx', name: 'Coca-Cola', underlying: 'KO', sector: '消费' },
  { symbol: 'DISx', name: 'Disney', underlying: 'DIS', sector: '媒体 · 娱乐' },
  { symbol: 'XOMx', name: 'ExxonMobil', underlying: 'XOM', sector: '能源 · 石油' },
].map((s) => {
  const canon = CANON[s.symbol.toUpperCase()] || null
  return {
    ...s,
    issuer: ISSUER,
    issuer_short: 'Backed',
    reserve_model: RESERVE_MODEL,
    chain: 'Solana (规范链)',
    decimals_sol: 8,
    decimals_evm: 18,
    canonical_mint: canon?.sol ?? null, // Solana 规范 mint（真伪校验锚点）
    canonical_evm: canon?.evm ?? null, // EVM 各链通用地址
    product_url: `https://assets.backed.fi/products/${productSlug(s)}`,
    us_restricted: true,
  }
})

// 产品页 slug：Backed 用「公司名-xstock」形式，尽量还原（仅作跳转补充，不作身份来源）
function productSlug(s) {
  const base = s.name
    .toLowerCase()
    .replace(/[()]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${base}-xstock`
}

const XSTOCKS_BY_SYMBOL = new Map(XSTOCKS.map((s) => [s.symbol.toUpperCase(), s]))

function isXStock(symbol) {
  return XSTOCKS_BY_SYMBOL.has(symbol.toUpperCase())
}

function getXStock(symbol) {
  return XSTOCKS_BY_SYMBOL.get(symbol.toUpperCase()) || null
}

// 真伪校验：把 Jupiter 解析到的 mint 与规范 mint 比对。
// base58 大小写敏感，必须完全一致。返回：
//   'verified'   — 与规范 mint 完全一致（Backed 官方）
//   'mismatch'   — 有规范 mint 但不一致（疑似仿盘/错误代币，勿交易）
//   'unverified' — 知识库无规范 mint，无法本地锚定（回退依赖 Jupiter 验证列表 + copycat 阈值）
function verifyMint(symbol, mint) {
  const x = getXStock(symbol)
  if (!x || !x.canonical_mint) return 'unverified'
  if (!mint) return 'unverified'
  return mint === x.canonical_mint ? 'verified' : 'mismatch'
}

// copycat / 仿盘过滤：市值 < $1万 或 24h 量 < $1千 判为可疑。
function isCopycat({ mcap_usd, volume_24h_usd }) {
  const lowCap = mcap_usd != null && mcap_usd < 10_000
  const lowVol = volume_24h_usd != null && volume_24h_usd < 1_000
  return lowCap || lowVol
}

module.exports = {
  XSTOCKS, XSTOCKS_BY_SYMBOL, isXStock, getXStock,
  verifyMint, isCopycat, ISSUER, RESERVE_MODEL, OTHER_ISSUERS,
}
