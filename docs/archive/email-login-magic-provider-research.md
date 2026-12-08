# 邮箱登录账户：Magic signer/provider 无私钥导出路线

更新时间：2026-09-29

## 结论

找到一条 Polymarket 官方公开过的真实路线：在自己的应用中接入 Magic SDK，让用户用邮箱登录并在 Magic UI 中完成签名；应用使用 `magic.rpcProvider` 作为 ethers/viem signer，再调用 Polymarket CLOB。该路线不要求导出 Magic 私钥，也不使用 Session Key，但它不是“拿现有 Polymarket Cookie 直接调用 API”。用户需要在应用中重新完成 Magic 登录和签名授权。

## 第一方示例

Polymarket 官方的 [`magic-safe-builder-example`](https://github.com/Polymarket/magic-safe-builder-example) README 明确描述了以下流程：

1. Magic Link 邮箱登录，Magic SDK 自动提供非托管 EOA signer；
2. 通过 `magic.rpcProvider` 创建 ethers signer；
3. 使用 signer 调用 CLOB `deriveApiKey()` 或 `createApiKey()` 获取用户 CLOB 凭证；
4. 使用同一 signer 初始化 `ClobClient`，把 Safe 地址作为 funder，并设置 `signatureType = 2`；
5. 通过 `createAndPostOrder()` 由 Magic signer 签名并下单。

示例代码位置：

- [`WalletProvider.tsx`](https://github.com/Polymarket/magic-safe-builder-example/blob/main/providers/WalletProvider.tsx)：`magic.wallet.connectWithUI()`、`magic.rpcProvider` 和 ethers signer。
- [`lib/magic.ts`](https://github.com/Polymarket/magic-safe-builder-example/blob/main/lib/magic.ts)：Magic SDK 初始化，需要应用自己的 publishable API key。
- [`useUserApiCredentials.ts`](https://github.com/Polymarket/magic-safe-builder-example/blob/main/hooks/useUserApiCredentials.ts)：用 signer 派生或创建 CLOB 用户凭证。
- [`useClobClient.ts`](https://github.com/Polymarket/magic-safe-builder-example/blob/main/hooks/useClobClient.ts)：Magic signer + Safe funder + `signatureType = 2`。

该仓库目前已被 GitHub 标记为 **archived**，因此它是第一方历史参考，不是当前 SDK 的版本保证。它展示的是 Safe Wallet（`signature_type=2`）示例。

## 对旧 Proxy Wallet（`signature_type=1`）的适配

官方当前订单文档规定 Proxy Wallet 的订单字段为：`signature_type=1`、`maker=Proxy Wallet`、订单 `signer=Account signer`。因此，如果 Magic SDK 登录后取得的 EOA signer 与用户旧 Proxy Wallet 的派生关系一致，可以把上述 CLOB 初始化中的 `signatureType` 改为 `1`，把 funder 改为 Proxy Wallet 地址，再让 Magic signer 签订单。

这一步是根据官方订单字段映射和官方 Magic signer 示例作出的组合适配；官方归档的 [`magic-proxy-builder-example`](https://github.com/Polymarket/magic-proxy-builder-example) 选择了服务端私钥方案，README 要求从 `reveal.magic.link/polymarket` 获取 Magic 私钥，因此它本身没有提供“无私钥导出”的 Proxy 示例。适配前必须核对：

- Magic 登录后的 EOA 地址；
- Polymarket 账户实际 `walletType` 是否为 `POLY_PROXY`；
- 该 EOA 派生的 Proxy Wallet 是否等于账户持仓/资金地址。

如果账户是 Deposit Wallet，这条 Proxy 适配不适用，应使用官方 Session Key 或 owner signer 路线。

## Builder/Relayer 在此流程中的位置

Magic signer 负责创建 CLOB L1 credentials 和签订单；Builder API Key/Secret/Passphrase 只负责 Builder headers、Builder attribution 或 Builder-authenticated Relayer 请求；Relayer API Key 只负责 Relayer 的 gasless 链上交易。它们都不能代替 Magic signer 对订单的签名。

如果旧 Proxy Wallet 已经部署且交易授权已经完成，单纯的 CLOB 下单链路不需要再申请 Builder API；仍需要 Magic signer 和 CLOB 用户凭证。Builder credentials 主要出现在归档示例的 Safe 部署/批量授权和 Builder attribution 中；当前 SDK 的 Relayer API Key 可以用于部分 gasless 操作，但同样不能代替 signer。

官方来源：

- [官方 API Authentication](https://docs.polymarket.com/getting-started/api#authentication)：CLOB L1 必须由钱包签 EIP-712，L2 只用 CLOB credentials 的 HMAC；下单同时需要 L2 和钱包订单签名。
- [Wallets and Authentication](https://docs.polymarket.com/trading/wallets-auth)
- [Place Orders：钱包类型与签名路径](https://docs.polymarket.com/trading/place-orders#place-a-limit-order)
- [Relayer：Submit a transaction](https://docs.polymarket.com/api-reference/relayer/submit-a-transaction)
- [官方 magic-safe-builder-example](https://github.com/Polymarket/magic-safe-builder-example)
- [官方 magic-proxy-builder-example](https://github.com/Polymarket/magic-proxy-builder-example)

## 风险和实际限制

- 需要创建自己的 Magic 应用并保管 publishable API key；不能把 Polymarket 的登录 Cookie 当作 Magic provider。
- 每次需要的 EIP-712、订单或链上操作仍可能弹出 Magic UI 签名确认；这不是无交互后台机器人。
- 归档示例中的远程 Builder signing endpoint 仅用于演示，生产环境不应把 Builder secret 暴露给浏览器。
- 当前 Polymarket 账户若已迁移为 Deposit Wallet，或 Magic 应用登录后得到的地址不匹配账户 signer，不能继续使用这条路线。
- 不要抓取网页内部签名、复用 Cookie、绕过签名提示，或把任何私钥/API secret 发到聊天中。

