# Surf 清算终端

本仓库保存 Surf 清算终端的两份代码：

| 目录 | 说明 |
| --- | --- |
| \`rebuilt/\` | 重构后的 Next.js 版 Surf 清算终端。包含全网一级链上交易所（Hyperliquid、Aster、Lighter）与二级交易所（Binance、Bybit、OKX 等）的清算点 / 强平带，以及五层分析、指标解读、全网多空、主力套路、现货持有量、订单计划、派生指标等分析功能。已移除外部交易所直连接口和自动交易。 |
| \`original/\` | 原始归档代码备份（Vite + React 前端、Express 后端），仅作留存参考。 |

> 说明：Surf 没有逐仓强平价热力图，强平带由持仓量、多空比和杠杆模型估算，界面上标注为“估算”。

## 快速开始（rebuilt/）

需要 Node.js 22.18 或更高版本。

\`\`\`bash
cd rebuilt
npm install
\`\`\`

配置 Surf API Key（二选一）：

- 运行 \`surf auth\`，按提示登录或保存 API Key；
- 或在 \`rebuilt/\` 目录下新建 \`.env.local\`，写入 \`SURF_API_KEY=你的Key\`。\`.env.local\` 已被 \`.gitignore\` 忽略，请勿提交到仓库。

构建并启动（生产模式）：

\`\`\`bash
npm run build
npm run start
\`\`\`

然后在浏览器打开 http://127.0.0.1:3000 。开发模式可用 \`npm run dev\`。
