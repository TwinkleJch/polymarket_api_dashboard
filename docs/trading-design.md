> 历史研究文档，保留原始调研记录。当前实现、配置和已验证范围请阅读 [README](../README.md) 与 [testing.md](testing.md)；本文早期接口及签名示例不作为运行依据。
>
> 文中的 `src/server`、`src/trading`、`src/web` 指向当时的 Node 版代码，那套已在 2026-10 删除。现在的后端在 `backend/app`，前端在 `web/src`。
>
> **实际采用的接入方式（2026-09-29 核实、2026-09-30 实测成交）**：本账户是旧版 Proxy Wallet（`walletType=1`，`signature_type=1`）。签名私钥由 Magic 保管，在 <https://reveal.magic.link/polymarket> 用登录 Polymarket 的同一个邮箱或 Google 账户登录即可显现，写入 `.env.trading` 的 `POLYMARKET_SIGNER_PRIVATE_KEY` 后直接签单。依据是官方归档示例 [magic-proxy-builder-example](https://github.com/Polymarket/magic-proxy-builder-example) 的 README。**没有使用 Session Key，也没有走 Builder 审批。** 下文第 1 章的 Session Key 流程是当时评估后未采用的备选路线，保留作历史记录。

# 下单功能设计文档

三块功能的设计与实现记录。下单链路已实现并在 2026-09-30 用真实账户成交过一笔，其余演进见 README。

写这份文档的目的是记录当时的协议细节和实现要点，便于日后查证。标为实测的条目来自实际调用，其余注明了出处。

---

## 目录

1. [前置条件：Session Key 授权流程（未采用）](#1-前置条件session-key-授权流程未采用)
2. [下单模块](#2-下单模块)
3. [下单界面](#3-下单界面)
4. [验收清单](#4-验收清单)

---

## 1. 前置条件：Session Key 授权流程（未采用）

> 本章是当时评估的备选路线，**没有采用**。实际采用的是上一段说明的 Magic 私钥 + 旧版 Proxy Wallet（`signature_type=1`）。保留本章是因为其中的 Deposit Wallet 签名包装、180 天有效期等细节仍可作为资料查阅；只有账户迁到 Deposit Wallet 时才需要启用。

### 为什么当时考虑走这条

本工具服务的账户是**邮箱登录**的。当时认为这类账户：

- 私钥由 Polymarket 托管方保管，推断用户拿不到、无法导出
- 所以没法用「owner 私钥直接签单」这条路

**这两条后来都被推翻**：Magic 提供了私钥显现页，用同一个邮箱登录即可取回账户私钥，见文档开头。下面这套 Session Key 方案因此没有落地。

Session Key 机制正好解决这个问题：owner（平台侧替你持有）授权一个**独立的 EOA signer** 代钱包签单。这把我们需要的签名权限从「整把私钥」缩小到「只能下单、不能提币」。

| | owner key | session signer |
|---|---|---|
| 控制权 | 完全 | 只能下单/撤单 |
| 能否提币 | 能 | **不能** |
| 能否授权其他 signer | 能 | 不能 |
| 能否看到对方提交的订单 | **不能** | 只能看自己的 |
| 有效期 | 永久 | **固定 180 天，不可配置更短** |

注意最后几行的不对称：**owner 看不到 session signer 提交的订单**，反之亦然。做对账时要按 signer 分开查，否则会漏。

### 需要的外部审批

**Builder API key 默认没有 session-key 管理权限**，要先申请：

- 邮件到 `builder@polymarket.com`
- 或走 Builder Program 的 Telegram 群
- 有审批周期，**越早发越好**

### 待实现的模块：`src/trading/session-key.ts`

#### 生成 signer

```bash
openssl rand -hex 32        # 生成 32 字节私钥，填进 .env 的 POLYMARKET_SIGNER_PRIVATE_KEY
```

**必须生成新的**。绝不要用主钱包私钥——那就失去了 session key 的全部意义。

#### 授权流程（API 层，逐步）

1. 生成 EVM 密钥对，得到 signer 地址
2. 获取 WALLET nonce（owner 钱包的当前 nonce）
3. 编码调用数据 `authorizeSessionSigner(address, validUntil)`
4. 构造 EIP-712 `GrantBatch` typed data：
   - domain：`name="DepositWallet"`, `version="1"`, `chainId=137`, `verifyingContract=<Deposit Wallet 地址>`
   - message：`{ wallet, nonce, deadline, calls }`
5. owner 签名（平台侧完成，因为我们没有 owner 私钥）
6. 用 **Builder 密钥**生成 HMAC-SHA256 签名
7. `POST /v1/session-signers/authorizations`
8. 轮询 Relayer 交易直到 `STATE_CONFIRMED`
9. 轮询 `GET /v1/user/session-signers` 直到该 signer 出现

#### `validUntil` 的硬约束

```
validUntil = 当前整秒 Unix 时间戳 + 180 天
```

文档明确：**其他值会被拒绝**。不是「最多 180 天」，是**必须正好 180 天**。

```ts
// 正确
const validUntil = Math.floor(Date.now() / 1000) + 180 * 24 * 60 * 60;

// 错误（会被拒）
// Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60   // 30 天不行
```

#### scopes

只申请 `CLOB`：

```ts
scopes: ['CLOB']
```

**不要用 `ALL`**。`ALL` 会连带授权 Combos 和未来新增的交易场所，而且它必须单独使用（不能跟其他 scope 并列）。我们只需要下单，权限越小越好。

#### 用 signer 签单时的签名包装（关键）

Deposit Wallet 的签名跟普通 EOA **不一样**，这是最容易写错的地方。完整链条：

1. 用 signer 创建 CLOB **L1** 签名（`ClobAuthDomain`，chainId 137）
2. 创建或派生 CLOB 凭据：`POST /auth/api-key` 或 `GET /auth/derive-api-key` → 得到 `apiKey`/`secret`/`passphrase`
3. 构造订单 typed data。注意：
   - **`maker` 和 `signer` 都是 Deposit Wallet 地址**（不是 signer 地址）
   - `signatureType = 3`（Deposit Wallet）
4. 用 signer 签署订单，然后用 **`wrapDepositWalletSignature()`** 包装
   - 因为 Deposit Wallet 用的是 ERC-7739，`primaryType` 是 `TypedDataSign`，
     不是直接签 Exchange 的 `Order` 结构
5. 添加 session signer 信封：
   ```
   signer_id = session signer 地址左填充为 bytes32
   inner = abiEncode(["bytes32","bytes32","bytes"], [signer_id, bytes32(0), inner_signature])
   最终 = inner + 固定魔术值 0x6492…6492
   ```
6. 组装请求 body：`side`、`orderType`、`signatureType=3`、`owner = clob_api_key`
7. 计算 CLOB **L2** 签名并提交：
   ```
   message = timestamp + "POST" + "/order" + body
   signature = urlsafe_base64_with_padding(HMAC-SHA256(base64_decode(secret), message))
   ```

#### 查询与撤销

```ts
// 列出当前有效的 session key
GET /v1/user/session-signers
// 返回空数组表示「成功但没有活跃的 key」，不是错误

// 撤销
POST /v1/session-signers/revocations
```

撤销会取消该 key 的挂单，但不影响其他 session key 的订单，**可能耗时数分钟**。

---

## 2. 下单模块

### 文件规划

```
src/trading/
├─ session-key.ts    授权流程（上面那节）
├─ orders.ts         下单/撤单核心
├─ sign.ts           EIP-712 签名 + ERC-7739 包装 + L2 HMAC
├─ exchange.ts       Exchange 合约地址选择
└─ state.ts          订单状态机
```

### 下单前必做的两件事

**① 刷新抵押品授权缓存**

```ts
POST /balance-allowance/update
{ asset_type: "COLLATERAL" }
```

文档明确说批过 approve 之后要同步 CLOB 缓存。**不做这个会被拒单。**

**② 确认 tick size 是最新的**

`tick_size` 会变。价格不是它的整数倍会被直接拒单。而缓存的 tick 可能是旧的。

所以要同时做：
- 启动时拉一次 `/tick-size`
- 监听 WS 的 `tick_size_change` 事件持续更新

`stream.ts` 已经在监听并更新缓存了（`tickSizeChange` 事件），下单模块直接读 `MarketStream.getBook(tokenId).tickSize` 即可。

### 订单参数

#### 限价单

```ts
placeLimitOrder({
  tokenId,            // U256
  side,               // BUY | SELL
  price,              // 必须是 tick size 的整数倍
  size,               // 股数
  expiration?,        // 省略 = GTC；给了时间戳 = GTD
  postOnly?,          // 只做 maker
  builderCode?,       // 32 字节 hex，用于 builder 分成归因
})
```

#### 市价单

```ts
// 买入
placeMarketOrder({
  tokenId, side: BUY,
  amount,             // USD 名义额（不含费）
  maxPrice?,          // 滑点保护
  maxSpend?,          // 含费的总花费上限
})

// 卖出
placeMarketOrder({
  tokenId, side: SELL,
  shares,             // 注意：卖出用 shares，不是 amount
  minPrice?,
})
```

⚠️ **买入用 `amount`（美元），卖出用 `shares`（股数）**。这是个容易出错的不对称，写错了要么花错钱要么卖错量。

### 订单类型

| 类型 | 行为 | 注意 |
|---|---|---|
| **GTC** | 一直有效直到成交或取消 | 默认 |
| **GTD** | 指定到期时间前有效 | **到期时间须 ≥ 3 分钟之后**，且实际会提前 1 分钟失效 |
| **FOK** | 要么全部立即成交，要么完全不成交 | |
| **FAK** | 立即成交，剩余取消 | **市价单默认**。市价单的 `expiration` 必须传 `"0"` |

GTD 那个「提前 1 分钟失效」是安全阈值，不是 bug。有效生命实际最小值约 2 分钟。

### 金额编码

金额要转成**六位小数的整数**：

```
10 股 @ 0.52
  BUY:  makerAmount = 5200000（美元额）, takerAmount = 10000000（股数）
  SELL: makerAmount = 10000000（股数）,  takerAmount = 5200000（美元额）
```

注意 BUY 和 SELL 的 maker/taker 是**反的**。这个在 `orders.ts` 里要写成显式的分支，不要试图用统一公式。

### Exchange 合约地址

由 `neg_risk` 决定，**签错直接失败**：

| 市场类型 | verifyingContract |
|---|---|
| 普通 | `0xE111…996B` |
| 负风险 | `0xe222…0F59` |

`market.negRisk` 或盘口的 `neg_risk` 字段能拿到。`stream.ts` 缓存的 `BookState.negRisk` 可以直接用。

### 响应状态机

```ts
type OrderPostStatus = 'live' | 'matched' | 'delayed' | 'unmatched';
```

| 状态 | 含义 | 处理 |
|---|---|---|
| `live` | 挂在盘口上等成交 | 加入挂单列表，监听 user 流 |
| `matched` | 立即与盘口流动性成交 | 等结算 |
| `delayed` | 可成交但受撮合延迟 | **当 pending 处理**；此时 `makingAmount`/`takingAmount` 可能为空或 0，且没有 `tradeIds` |
| `unmatched` | 可成交但延迟失败 | ⚠️ **下单请求本身是成功的**，只是没成交。不要当成错误重试 |

`unmatched` 这个最容易误判——它不是失败，重试会导致重复下单。

### 响应对象的结构

SDK 把它解析成了判别联合，**不是**原始 wire format：

```ts
// SDK 返回的
{ ok: true, orderId, status, makingAmount, takingAmount, transactionsHashes, tradeIds }
{ ok: false, code, message }

// 原始 wire format（不要用这个判断）
{ success, orderID, errorMsg }
```

字段是 `orderId` 不是 `orderID`。错误码枚举：

```
unmatched | market_not_ready | insufficient_balance_or_allowance |
invalid_nonce | invalid_expiration | post_only_would_cross |
post_only_mode | fok_not_filled | fak_not_filled | unknown
```

`insufficient_balance_or_allowance` 通常意味着**忘了刷 balance-allowance 缓存**。

### 425 重试的陷阱

撮合引擎重启会返回 HTTP 425。要指数退避重试，**但**：

> `SignedOrder` 在提交时已被消费。每次重试都必须**重新构建、重新签名**订单。

不能复用同一个签名。所以重试逻辑必须包住「构建 → 签名 → 提交」整个链路，而不是只重发 HTTP 请求。

`http.ts` 里的重试是 HTTP 层的，不适用于这个场景——下单需要自己的重试包装。

### 撤单

```
POST   /orders          批量下单，一次 1-15 笔
DELETE /order/:id       撤单个
DELETE /orders          批量撤，一次最多 1000 笔（重复 id 会被忽略）
DELETE /cancel-all      撤全部（令牌消耗 = 1 + 已取消数量）
DELETE /cancel-market-orders
```

批量结果**每笔独立判断成功与否**，不是全成功或全失败。

### 结算

成交后是**链上异步结算**：

```ts
await waitForOrderFillSettlement(response, { timeoutMs: 30000 })
// 返回交易哈希数组
```

⚠️ 它**只等这次响应 `tradeIds` 里列出的成交**。挂单后续的成交不在覆盖范围内——那些要靠订阅 user 流。

### 限流

两套独立机制：

**按 IP**（Cloudflare，超限是排队延迟而非拒绝）：
- `POST /order`：5000 req/10s；12000 req/10min
- `POST /orders`：2000 req/10s；21000 req/10min
- `DELETE /cancel-all`：250 req/10s

**按 signer 地址的令牌桶**（独立，且是真正的瓶颈）：

| 等级 | 30天量 | 下单速率/突发 | 撤单速率/突发 |
|---|---|---|---|
| Standard | — | 40/s, 60 | 80/s, 120 |
| Silver | $100k+ | 200/s, 300 | 400/s, 600 |
| Gold | $500k+ | 400/s, 600 | 800/s, 1200 |

响应头 `Poly-RateLimit-Remaining`（高等级可能为负，允许欠额）和 `Poly-RateLimit-Warning`。

---

## 3. 下单界面

### 位置

`src/web/index.html` 的详情页加一个下单面板。当前 `tradingEnabled: false`，前端据此隐藏。

服务端 `/api/config` 需要改成从 `loadTradingConfig()` 读 `tradingEnabled`。

### 关键设计：交易服务隔离

**下单不能在当前这个服务进程里做。**

当前 `src/server/index.ts` 只用公开数据、不含任何凭证、绑定 127.0.0.1。加了私钥之后，这个进程一旦被入侵就是资金风险。

所以拆成两个进程：

```
┌─────────────────────┐         ┌──────────────────────┐
│  web server (3000)  │  HTTP   │  trading (3001)      │
│  只用公开数据        │────────▶│  持有 signer 私钥     │
│  无凭证             │ 仅本地   │  只监听 127.0.0.1     │
│  给浏览器提供界面    │         │  不做任何静态文件服务  │
└─────────────────────┘         └──────────────────────┘
         │
         └── 静态文件 + /api/* ──▶ 浏览器
```

交易服务的要求：

- 只监听 `127.0.0.1`，**不绑 0.0.0.0**
- 不做任何静态文件服务
- 每个请求校验来源（至少检查 `Origin`，或者要求一个启动时生成的随机 token，
  通过本地文件传递给 web server）
- 不把私钥、签名、凭证以任何形式回传给调用方

### 界面元素

```
┌─ 下单 ─────────────────────────────┐
│  [买入] [卖出]                      │  ← 方向切换
│                                     │
│  价格  [ 0.012 ]   tick 0.001      │  ← 默认填中间价，步进按 tick
│  数量  [ 100    ]   最大 [5051]     │  ← 显示可买/可卖上限
│                                     │
│  ─────────────────────────────      │
│  预估成本    $1.20                  │
│  最坏价格    0.0120                 │
│  成交后余额  $3.80                  │
│                                     │
│  类型  [GTC ▾]   □ 只做 maker       │
│                                     │
│  [    确认买入    ]                 │
└─────────────────────────────────────┘
```

### 必须做的客户端校验

下单前本地拦掉这些，避免浪费一次请求和限流令牌：

- [ ] 价格是 `tickSize` 的整数倍（浮点比较要用容差，不能 `===`）
- [ ] 数量 ≥ `minOrderSize`
- [ ] 有足够的余额/持仓
- [ ] 价格在 0-1 之间
- [ ] 买入时 `amount ≤ maxSpend`

**tick size 的浮点陷阱**：

```ts
// 错误 —— 0.3 / 0.1 = 2.9999999999999996
if (price / tickSize % 1 !== 0) throw new Error('价格不符合 tick');

// 正确 —— 用容差
const ratio = price / tickSize;
if (Math.abs(ratio - Math.round(ratio)) > 1e-9) throw new Error('价格不符合 tick');
```

### 确认步骤

下单是**不可逆**操作，且涉及真钱。所以：

- 金额超过阈值时（比如 $100）要求二次确认
- 确认对话框里显示**完整参数**：市场、方向、价格、数量、预估成本、最坏价格
- 不要在确认对话框里显示「确定/取消」这种模糊措辞，要显示「确认买入 100 股 @ 0.012」

### 挂单管理

需要一块「我的挂单」区域：

- 实时显示未成交订单（走 user WS 流）
- 每条可单独撤单
- 显示 `size_matched / original_size` 的进度
- 提供「全部撤单」

注意：user 流需要 CLOB 凭证，**凭证留在交易服务里**，前端通过交易服务的接口拿数据。

### 实时更新

订单状态变化走 user WS 流：

```json
{ "auth": { "apiKey": "...", "secret": "...", "passphrase": "..." }, "type": "user" }
```

⚠️ **连上要立刻发订阅帧**，晚了会被服务端断开。

事件用 `event_type` 区分：

- **order 事件**：`type` = `PLACEMENT` / `UPDATE` / `CANCELLATION`
- **trade 事件**：`status` = `MATCHED_NOT_BROADCASTED` → `MATCHED` → `MINED` → `CONFIRMED`
  - `CONFIRMED` 和 `FAILED` 是**终态**
  - `RETRYING` 的成交之后仍可能被挖出并确认，不能当失败处理

⚠️ **实时流不会重放断连期间的消息**。重连后必须先拉一次 `/data/orders` 和近期成交做对账，再继续应用增量。这跟 `MarketStream` 的做法一致。

---

## 4. 验收清单

权限批下来后，按这个顺序验证：

**阶段一：验证地区与账户状态**

- [ ] 用真实凭证调 `/auth/ban-status/closed-only`，确认账户**没有** `closedOnly` 标记
  - 有的话说明该地区 API 侧仅可平仓，下单会被拒
- [ ] 确认签名类型正确（Deposit Wallet = 3）

**阶段二：验证授权**

- [ ] 生成新 signer 私钥，填进 `.env`
- [ ] 跑授权流程，确认 relayer 交易到 `STATE_CONFIRMED`
- [ ] `GET /v1/user/session-signers` 能查到该 signer
- [ ] **验证这把私钥提不走钱**（这是整个方案的安全前提）

**阶段三：小额验证下单**

- [ ] 选一个 tick size 较大、流动性好的市场
- [ ] 挂一笔**最小额**限价单（远离盘口，不会立即成交）
- [ ] 确认返回 `ok: true` 且 `status: 'live'`
- [ ] 确认挂单出现在 WebSocket user 流
- [ ] 撤掉这笔单，确认 `status: CANCELLATION`

**阶段四：验证成交链路**

- [ ] 挂一笔贴近盘口的单，等它成交
- [ ] 确认 `matched` 状态和 `tradeIds` 非空
- [ ] `waitForOrderFillSettlement` 返回交易哈希
- [ ] 在官网确认持仓变化一致

**阶段五：验证边界**

- [ ] 价格不是 tick 整数倍 → 确认被拒且错误信息可读
- [ ] 数量小于 `minOrderSize` → 确认被拒
- [ ] 余额不足 → 确认返回 `insufficient_balance_or_allowance`
- [ ] 模拟 425 → 确认重试时重新签名（**不要复用签名**）
- [ ] 确认 `unmatched` 状态**不触发重试**

---

## 附：新增的环境变量

```bash
# session signer（自己生成，绝不用主钱包私钥）
POLYMARKET_SIGNER_PRIVATE_KEY=0x...

# Builder 凭证（授权流程需要）
POLYMARKET_BUILDER_API_KEY=
POLYMARKET_BUILDER_SECRET=
POLYMARKET_BUILDER_PASSPHRASE=

# 打开交易功能
POLYMARKET_ENABLE_TRADING=1

# 交易服务的内部 token（启动时随机生成，web server 用它调交易服务）
POLYMARKET_TRADING_TOKEN=
```
