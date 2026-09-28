# polymarket-tool

Polymarket 市场浏览与交易工具。目标：替代官网的日常使用（看全市场、看盘口、看自己账户、下单）。

当前状态：**只读功能全部可用；下单待 session-key 权限审批。**

---

## 快速开始

```bash
npm install
cp .env.example .env      # 填入你的 Deposit Wallet 地址
npm run selftest          # 验证只读链路
npm run web               # 启动网页控制台 http://127.0.0.1:3000
```

网页控制台是主界面：市场浏览 / 实时盘口 / 价格历史 / 账户持仓 / 成交流水。
CLI 用于调试和脚本化。

---

## 命令一览

```bash
# 市场
npm run markets                      # 热门事件（--tag politics --sort liquidity）
npm run search -- "trump"            # 搜索
npm run market -- <slug>             # 事件详情（含所有市场的 tokenId）
npm run book -- <tokenId> --watch    # 实时盘口
npm run price -- <tokenId>           # 价格 + tick size + 最小下单量
npm run history -- <tokenId> --interval 1d

# 账户（用你的地址，无需密钥）
npm run positions
npm run activity

# 诊断
npm run check-env    # 配置 + 连通性 + 时钟偏移
npm run geo          # 地区判定
npm run selftest     # 8 项只读自检

# 网页控制台
npm run web          # --port 3000
```

---

## 环境变量

密钥**只**从环境变量读，绝不硬编码、绝不进日志（`src/core/redact.ts` 做双重脱敏：按 key 名 + 按值形状）。

```bash
# 必需（第一阶段）
POLYMARKET_WALLET_ADDRESS=0x...     # 你的 Deposit Wallet 地址

# 下单用（第二阶段，待权限审批）
POLYMARKET_SIGNER_PRIVATE_KEY=0x... # 专门签单的 session signer 私钥

# Builder 凭证（申请权限 / 代建钱包）
POLYMARKET_BUILDER_API_KEY=
POLYMARKET_BUILDER_SECRET=
POLYMARKET_BUILDER_PASSPHRASE=

# 行为开关
POLYMARKET_ENABLE_TRADING=0         # 默认关闭，防误操作
LOG_LEVEL=info
```

**⚠️ 永远不要把 `.env` 提交进 git，也不要把私钥贴进任何对话。** 已在 `.gitignore` 里忽略。

---

## 踩过的坑（改代码前务必读）

这些都不是猜测，是实测出来的。改相关代码时不要"顺手修掉"，先确认原因。

### 1. Node 的 fetch 不读 HTTPS_PROXY

挂代理的机器上，`node_modules` 装好后所有请求会以 `TypeError: fetch failed` / `getaddrinfo ENOTFOUND` 告终，而 `curl` 却正常——因为 curl 读代理环境变量，Node 的内置 fetch 不读。

解法：`src/bootstrap/proxy.ts` 用 undici 的 `EnvHttpProxyAgent` 装全局 dispatcher。**所有入口的第一行必须是 `import '../bootstrap/index.js'`**，否则代理装不上。

注意 `NODE_USE_ENV_PROXY=1` 只在**进程启动前**设才有效（运行时设无效，Node 启动时就读掉了）。

### 2. Gamma 的 outcomes / clobTokenIds 是双重 JSON 编码

```
"outcomes": "[\"Yes\", \"No\"]"     ← 字符串，不是数组
```

直接当数组用会静默拿到错误结果（字符串有 length，遍历得到字符）。统一走 `gamma.ts` 的 `parseJsonArray()`。

而且 `outcomes[i]` 与 `clobTokenIds[i]` 靠**下标对应**，没有 id 关联——任何过滤都会破坏对应关系。

### 3. CLOB 的 `/price?side=` 语义反直觉

```
side=buy  → 返回 best_bid (0.976)
side=sell → 返回 best_ask (0.987)
```

参数名描述的是**单子方向**，不是**盘口边**。

### 4. 盘口数组顺序不可依赖

实测 `bids` 是价格升序、`asks` 是价格降序，但文档没有承诺。`clob.ts` 和 `stream.ts` 都在本地重新排序。

### 5. Data API v2 只认 cursor

传 `offset` 会直接 400：

```
"'offset' is not a query param on this API: pages are cursor-only,
 pass 'cursor' from a prior response's next_cursor"
```

游标是不透明字符串，只能原样回传，不能自己构造。

### 6. v1 和 v2 的字段命名不同

- Gamma: `camelCase`（`clobTokenIds`、`orderMinSize`）
- CLOB: `snake_case`（`asset_id`、`min_order_size`）
- Data API v1: `camelCase`；**v2: `snake_case`**（`proxy_wallet`、`condition_id`）

`account.ts` 的归一化函数两边都认，避免某端点悄悄切版本导致静默拿到 `undefined`。

### 7. WS 心跳由 SDK 内部处理，不要自己发

实测：SDK 的 market 流每 10s 发 PING、user 流每 5s，30s 无 PONG 判定失效。**自己再发一套会冲突。**

（注意：直接连交易所 WS 才需要手动发 `"PING"` 文本帧；走 SDK 则不用。）

### 8. WS 不重放断连期间的消息

所以 `MarketStream` 重连后**必须先拉 REST 快照对账**，否则本地盘口会跟真实盘口永久漂移且不会自愈。

### 9. 用 setChildren 而不是原生 replaceChildren

原生的 `replaceChildren(null)` 会把 null **转成字符串 "null"** 插进 DOM，而不是跳过。代码里到处是 `cond ? el(...) : null`，必须走 `app.js` 的 `setChildren()` 包装。（这个 bug 实际发生过。）

### 9b. 持仓 API 的 status=OPEN 不等于「只剩真持仓」

实测：

```
不传 status       → OPEN + REDEEMABLE 合并返回
status=OPEN       → 同样是合并返回（本账户：4 个 OPEN + 53 个 REDEEMABLE）
status=REDEEMABLE → 只有已结算未赎回的
status=CLOSED     → 已归档的历史持仓
```

**`status=OPEN` 会带上已结算未赎回的持仓**，导致列表混入大量历史噪音（本账户 57 条里只有 4 条是真持仓）。

要拿「当前真正持有」必须在**本地按 status 过滤**。`fetchAllPositions` 默认做这个（`includeRedeemable` 控制是否包含），`/api/positions` 返回 `{ open, redeemable, valuable }` 三组供前端分开渲染。

另外 **REDEEMABLE 不代表你赢了** —— 输的那一侧也是 REDEEMABLE，只是价值为 0。只有现价 `> 0.5` 的才值得提醒去赎回（`valuableRedeemable()`）。

### 9c. Windows 上 pkill 杀不掉 node 进程

改了服务端代码后重启，会看到 `EADDRINUSE: address already in use 127.0.0.1:3000`——旧进程还活着，跑的是旧代码，于是你会对着"改了没生效"困惑很久。

用这个杀：

```bash
PID=$(netstat -ano | grep ":3000.*LISTENING" | head -1 | awk '{print $NF}')
taskkill //F //PID $PID
```

（注意 Git Bash 里 `//F` 要双斜杠，避免被路径转换吃掉。）

### 10. geoblock 端点是前端信号，不是 API 判据

`GET polymarket.com/api/geoblock` 返回的 `blocked` 只决定**官网前端**要不要显示地区提示，**不代表 API 能不能交易**。

实测：东京机房 IP 返回 `blocked: true`，但 Gamma / CLOB / Data API 全部正常。

地区限制在 API 层的真实机制是**账户级 `closedOnly` 状态**（端点 `/auth/ban-status/closed-only`，需认证）——受监管地区能平仓、不能开新仓。

日本的定位：**仅前端受限，API 不受限，可正常交易。**

两个**无效的探测方式**（试过了，别再试）：
- `?country=XX` → 全部返回 `blocked:true` 且 `ip:null`，只回显
- `?ip=X.X.X.X` → 同样只回显，返回的 country 永远是调用方自己的

### 11. POST /order 的检查顺序是「参数 → 认证 → 地区」

所以**无法**用伪造凭证从公开探测判定地区状态：
- 无认证 → `{"error":"missing address header"}` 401
- 伪造 L2 头 → `{"error":"maker is required"}` 400（先撞到参数校验）

必须用合法凭证才能真正验证。

### 12. HTTP 425 要重试，但要重新签名

撮合引擎重启返回 425，属临时错误。但 `SignedOrder` 在提交时已被消费，**每次重试都必须重新构建、重新签名**，不能复用。`http.ts` 处理了退避，签名重建在 trading 模块里做。

---

## 架构

```
src/
├─ bootstrap/       代理 + 环境变量，必须最先加载
│   ├─ proxy.ts     undici EnvHttpProxyAgent 全局 dispatcher
│   └─ index.ts
├─ core/            界面无关的核心逻辑
│   ├─ config.ts    密钥唯一入口，缺失时给修法
│   ├─ redact.ts    脱敏（按 key 名 + 按值形状）
│   ├─ logger.ts    所有输出必经之路
│   ├─ http.ts      425 重试、退避抖动、限流头
│   ├─ gamma.ts     市场发现
│   ├─ clob.ts      盘口/价格/历史
│   ├─ account.ts   持仓/活动/成交
│   ├─ stream.ts    WS 订单簿常驻 + 重连对账
│   ├─ geoblock.ts  地区判定
│   └─ format.ts    格式化
├─ server/          HTTP + WS 服务
│   ├─ index.ts     路由 + 自研极简 WS（无第三方依赖）
│   └─ main.ts      入口
├─ web/             网页控制台（原生 DOM，无构建步骤）
└─ cli/             命令行
```

**安全边界**：

- 服务端**只用公开数据**，不含任何私钥
- 前端永远拿不到凭证
- WS 多路复用：所有前端共享**一条**到交易所的订阅，由服务端维护订单簿状态再广播

**服务默认绑定 127.0.0.1。** 这个服务没有任何认证，暴露到公网等于把所有订阅和账户查询公开。要暴露必须先加认证层。

---

## 下单功能（待审批）

### 前置条件

邮箱登录的账户**没有可导出的私钥**，必须走 Session Key：

1. 生成一把**新的**私钥作为 session signer（`openssl rand -hex 32`）
2. 在 polymarket.com → Settings → Builders 拿 Builder 凭证
3. 发邮件到 **builder@polymarket.com** 申请开通 session-key 管理权限（有审批周期）
4. 用 owner 授权这把 signer（180 天固定有效期，只能针对 Deposit Wallet）

⚠️ **不要把 owner 私钥或主钱包私钥放进这个工具。** Session Key 的设计目的就是让交易进程拿不到提币权限。

### 授权流程（API 层）

1. 生成 EVM 密钥对
2. 获取 WALLET nonce
3. 编码 `authorizeSessionSigner(address, validUntil)`
4. 构造 EIP-712 `GrantBatch` typed data（域 `DepositWallet`，chainId 137）
5. owner 签名
6. 用 Builder 密钥生成 HMAC-SHA256 签名
7. `POST /v1/session-signers/authorizations`
8. 轮询 Relayer 交易到 `STATE_CONFIRMED`
9. 轮询 `/v1/user/session-signers` 直到出现该 signer

`validUntil` 必须**正好**是「当前整秒时间戳 + 180 天」，其他值会被拒。

### 下单要点

- 下单前必须 `POST /balance-allowance/update` 刷抵押品授权缓存，**不做会拒单**
- `negRisk` 决定 Exchange 合约地址（普通 vs 负风险），签错直接失败
- 价格必须是 **tick size** 的整数倍；tick 会变，要听 WS 的 `tick_size_change`
- 最小下单量看盘口返回的 `minOrderSize`
- 响应状态：`live`（挂着）/ `matched`（成交）/ `delayed`（延迟撮合，当 pending 处理）/ `unmatched`（延迟失败但**下单请求本身成功**）
- 批量 `POST /orders` 一次最多 15 笔

### 限流

- 按 IP：CLOB 通用 9000/10s，`/book` 1500/10s，身份验证端点 100/10s
- 按 signer 地址的令牌桶（独立于 IP）：Standard 等级 **40 次下单/秒、60 突发**，撤单 80/秒
- 超限是**排队延迟**而非拒绝，响应头 `Poly-RateLimit-Remaining` / `Poly-RateLimit-Warning`

---

## 已知待改进

- 盘口在 `--watch` 模式下用 REST 轮询，应改为走 WS。
- 市场列表无分页，只显示前 30 个事件。
- 没有自选/收藏功能。
- 已结算持仓（53 条）目前全量渲染，数据量再大会拖慢页面。可以考虑默认折叠 + 懒展开。
