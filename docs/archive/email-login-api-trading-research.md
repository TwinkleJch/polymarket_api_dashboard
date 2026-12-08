# 邮箱登录账户通过 API 下单：官方资料核查

更新时间：2026-09-29

## 结论

邮箱登录账户**不是因为“邮箱登录”就天然不能通过 API 下单**。关键是账户的钱包类型，以及程序是否能拿到一个被该钱包接受的签名器：

- 旧版 **Proxy Wallet（`POLY_PROXY`，`signature_type=1`）** 的 CLOB 订单格式是官方支持的。订单的 `maker` 是 Proxy Wallet 地址，`signer` 是账户签名地址；订单由签名地址签 EIP-712，随后用 CLOB L2 凭证提交。
- 但是 Relayer API Key 只用于 Relayer 的 gasless 链上交易请求（例如钱包部署、授权、转账等），**不是 CLOB 订单签名密钥，也不能代替订单 signer**。有 Relayer Key 本身不能让程序直接下单。
- 旧版邮箱/Magic 账户能否走 `signature_type=1`，取决于是否有可由程序调用的账户 signer。官方示例仍要求 `PRIVATE_KEY`、`funder` 和 `signature_type=1`；邮箱地址、登录 Cookie、Relayer API Key 都不能替代这个签名器。
- 新版 Deposit Wallet 的官方自动化路径是 owner 授权 Session Key；Session Keys 当前只适用于 Deposit Wallet，并且授权管理需要 Builder API key（官方文档称 Beta 阶段需申请管理权限）。这不是旧 Proxy Wallet 的通用旁路。

因此，对当前邮箱账户最实际的判断顺序是：先确认 `walletType`。如果是旧 `POLY_PROXY`，再确认你是否拥有该账户的合法 signer（或有官方支持的签名集成）；如果只有邮箱登录会话和 Relayer Key，公开文档没有提供“直接拿会话下单”的 API。不能通过伪造 `signature_type=1` 绕过签名验证。

## 官方资料核对

### 1. 钱包类型与账户连接

官方《Wallets and Authentication》把钱包分为：

- Deposit Wallet：2026-05-04 及以后部署的账户钱包默认使用；
- Proxy Wallet：通过 polymarket.com 的 Magic Link 或 Google 登录创建的旧版智能钱包；
- Safe Wallet：MetaMask、Rabby 等外部 signer 创建的旧版智能钱包。

同一页的 SDK `AccountIdentity` 返回 `signer`、`wallet`、`walletType`，其中 `POLY_PROXY` 的枚举值是 `1`。这说明“公开 profile 上的地址”本身不足以判断类型，应以 SDK 解析出的 `walletType` 为准。账户创建时间只能作为线索；迁移、部署时间和账户实际 wallet type 才是决定因素。

来源：[Wallets and Authentication](https://docs.polymarket.com/trading/wallets-auth#connect-your-account)

### 2. `signature_type=1` 与旧 Proxy Wallet

官方 `Polymarket/py-clob-client` README 的 Proxy Wallet 示例明确写出：

```python
client = ClobClient(
    HOST,
    key=PRIVATE_KEY,
    chain_id=137,
    signature_type=1,  # email/Magic wallet signatures
    funder=PROXY_FUNDER,  # holds the funds
)
client.set_api_creds(client.create_or_derive_api_creds())
```

README 对参数的说明是：`funder` 是实际持有资金的 Proxy Wallet 地址；`signature_type=1` 表示 Email/Magic wallet signatures。创建或派生 CLOB API credentials 仍然要求用 signer 做 L1 签名。下单时还要由 signer 对订单 EIP-712 typed data 签名，再通过 L2 headers 发往 CLOB。

来源：[官方 py-clob-client README（Proxy Wallet、signature_type=1）](https://github.com/Polymarket/py-clob-client#start-trading-proxy-wallet)

### 3. CLOB 订单与 Relayer API 的边界

官方《Place Orders》对账户钱包的订单字段作了明确映射：

| 钱包 | `signature_type` | `maker` | 订单签名地址 |
| --- | ---: | --- | --- |
| Deposit Wallet | `3` | Deposit Wallet | Deposit Wallet |
| Proxy Wallet | `1` | Proxy Wallet | Account signer |
| Safe Wallet | `2` | Safe Wallet | Account signer |
| EOA | `0` | EOA | EOA |

该页还明确说明：Proxy Wallet、Safe Wallet 和 EOA 使用标准订单签名；Deposit Wallet 才需要 ERC-7739 包装。订单提交是 `POST https://clob.polymarket.com/order`，使用 CLOB API key、passphrase、L2 HMAC headers；Relayer 不出现在这一步。

来源：[官方 Place Orders：Select the Exchange and Signing Path](https://docs.polymarket.com/trading/place-orders#place-a-limit-order)

官方 Relayer `POST /submit` 文档的用途则是提交和跟踪 gasless 链上交易。其认证方式是 `RELAYER_API_KEY` + `RELAYER_API_KEY_ADDRESS`（或 Builder headers），请求体是 `SAFE`/`PROXY` 交易，返回 `transactionID` 和状态。文档没有把该 Key 定义为 CLOB order signer，也没有把它作为 `/order` 的认证方式。

来源：[官方 Relayer API：Submit a transaction](https://docs.polymarket.com/api-reference/relayer/submit-a-transaction)

### 4. Deposit Wallet 与 Session Key 的限制

官方《Session Keys》写明：Session Key 是 Deposit Wallet Owner 授权的独立 signer；**Session Keys work only with Deposit Wallets**。授权需要 Builder API key；文档当前标注 Session Keys 处于 Beta，并要求相应的 Session Key 管理权限。使用 Session Key 下 CLOB 订单的前提仍是先完成授权，然后由 session signer 签订单并用 CLOB credentials 提交。

来源：[官方 Session Keys](https://docs.polymarket.com/trading/session-keys)

### 5. Builder API Key、Secret、Passphrase 能做什么

Builder 三件套是 Builder 身份的请求鉴权材料，不是用户钱包的订单 signer。官方 Builder Overview 把 Builder 定义为“把用户订单路由到 Polymarket 的应用”，流程仍然是用户在应用中下单、应用附加 Builder Code、再把订单提交给 CLOB。Builder Code 会作为订单字段参与签名；它不能替代用户对订单 EIP-712 typed data 的签名。

Builder headers（API key、timestamp、passphrase、HMAC signature）可以用于 Builder-authenticated 的 Relayer 请求，以及 Builder 专用的统计/归因接口。Relayer API Key 是另一种 Relayer 鉴权方式。两者都不能单独调用 CLOB `/order` 来授权花费用户资金；CLOB `/order` 仍需要用户账户的 CLOB L2 credentials 和已签名订单。

来源：[官方 Builder Overview](https://docs.polymarket.com/programs/builders/overview)、[官方 Place Orders：Builder Attribution](https://docs.polymarket.com/trading/place-orders#builder-attribution)、[官方 Relayer：Submit a transaction](https://docs.polymarket.com/api-reference/relayer/submit-a-transaction)

## 对当前账户的适用性

1. 如果当前邮箱账户的 `walletType` 是 `POLY_PROXY`：理论上可按官方旧 Proxy Wallet CLOB 流程下单，但还必须有账户 signer 的合法签名能力、对应 funder（Proxy Wallet）地址，以及 CLOB L2 credentials。仅凭邮箱登录状态和 Relayer API Key 不够。
2. 如果是 `DEPOSIT_WALLET`：应走 Deposit Wallet + Session Key（或 owner signer）路径；Relayer Key 可用于 gasless 钱包操作/授权，但不产生订单签名。
3. 如果是 `EOA` 或 `GNOSIS_SAFE`：分别走官方 `signature_type=0` 或 `2`，并由对应 EOA/外部 signer 签名；邮箱登录本身不会提供这种 signer。
4. 公开 profile、钱包地址、Relayer API Key 的创建结果不能单独证明账户已经具备 CLOB 下单 signer。不要在聊天、邮件或代码中提交私钥、Builder secret/passphrase、Relayer secret、邮箱验证码或登录 Cookie。
5. 即使另有 Builder API Key、Secret、Passphrase，它们也只是 Builder/Relayer 请求的服务端鉴权材料；不会让邮箱登录会话自动变成 CLOB signer，也不会绕过 `signature_type=1` 订单签名要求。

## 对问题“有没有别的邮箱登录 API 下单方式”的回答

截至上述官方资料，存在的是**旧 Proxy Wallet 的标准 CLOB API 路径**，而不是一个绕过 signer 的邮箱会话接口。可行方案只有：

- 使用旧 Proxy Wallet 的官方 signer 集成，并按 `signature_type=1` 构单、签名、提交；或
- 使用 Deposit Wallet，获得官方支持的 Session Key 授权后由 Session Key 签名下单；或
- 改用自己控制私钥的 EOA/其他官方支持 signer。

没有公开、受官方文档支持的方式能仅用“邮箱+密码/邮箱会话+Relayer API Key”直接调用 CLOB `/order`。所谓抓取网页签名、复用浏览器会话或把 Relayer Key 当订单私钥的做法不属于上述官方路径，也无法作为可靠实现。

