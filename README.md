# Polymarket 个人交易终端

面向「全市场搜索、分类筛选 → 单个事件/市场 → 看盘口并交易」的本地工具。Node.js 24 + TypeScript，原生网页界面，官方 Polymarket SDK 0.11.0。

## 启动

```powershell
npm install
Copy-Item .env.example .env
npm run web -- --port 3000
```

打开 http://127.0.0.1:3000 。已有 .env 时保留原文件，不要覆盖。当前开发预览使用端口 4317。

## 日常使用

- 市场：分类、关键词搜索、成交量/流动性/时间排序、分页。搜索覆盖全部分类，按相关性排列。
- 自选：事件收藏保存在当前浏览器；搜索、分类和排序在刷新后恢复。
- 详情：事件全部市场、Yes/No 或其他结果、六个走势区间、盘口深度、规则、结算来源。点击盘口价格直接填入订单框。
- 持仓与挂单：持仓成本、市值、盈亏、待赎回、账户活动；持仓可跳转对应市场。挂单只覆盖当前签名账户，官网或其他 signer 创建的订单可能不同。
- 成交流水：公开市场成交，支持继续加载；查看历史时暂停自动刷新。
- 默认浅色；右上角可切换深色和中英文市场内容，选择自动保存。

行情由服务端统一订阅 WebSocket，多标签页共享上游连接。每 30 秒进行 REST 快照对账，快照期间缓冲并按交易所时间重放较新的增量；走势每 30 秒刷新。SDK 可能内部重连而不通知消费者，界面同时显示数据年龄，超过 60 秒会标记过期。

## 分类与中文数据来源

- 一级分类从官网当前公开导航读取名称和顺序，五分钟更新一次；细分分组来自官网 /api/tags/filteredBySlug。网页会显示来源链接和更新时间。
- 仅展示事件市场的发现分类；组合、永续合约和突发独立页面不在此范围。体育分类展示可交易事件列表，不复制官网的比分页面。
- “最新”与官网 /zh/new 相同：Gamma /events/keyset，order=startDate、ascending=false；默认排除周期市场及官网排除标签，使用 after_cursor 翻页。可切换每日、每周等周期范围。
- 市场列表、详情和账户标题使用官方 Gamma 的 locale=zh。右上角可切换 English；官网尚未翻译的标题、选项或规则保留原文。Yes/No 等固定结果名称仅翻译显示，token 和订单参数不变。
- 中文关键词使用官网 /api/search-autocomplete，目前最多返回 10 条建议，因此不显示虚假的“加载更多”。英文关键词使用 Gamma /search-v2 完整分页，再补全官方中文标题。搜索框会说明中文结果范围。

这些官网页面及接口可能随网站升级调整；读取失败时显示错误。官网原文可通过详情中的链接核对。

## 交易配置

当前接入方式：用户已有获授权的 Session Key。开发与测试没有发送真实订单或进行钱包授权。

1. 在 .env 中设置看盘钱包 POLYMARKET_WALLET_ADDRESS。
2. 复制 .env.trading.example 为 .env.trading，只在本机填写已授权的签单私钥。
3. .env.trading 的钱包若填写，必须与 .env 相同。设置 POLYMARKET_ENABLE_TRADING=1。未连接时会自动重载此文件，无需重启；已连接后更换密钥或钱包须重启。
4. 点击右上角账户设置 → 检查并连接。展示 API 认证、pUSD 余额、扣除当前 signer 挂单后的可用余额、买入授权、挂单数、地区及只平仓限制。检查不会构单或提交订单。每笔订单仍须预览并明确确认。
5. 也可运行 npm run trading:check 进行相同的账户检查，不启动用户流、不下单。

使用已授权的 Session Key 不需要再次申请或配置 Builder 管理凭证。邮箱或钱包地址本身不能用于签单。Deposit Wallet 的 Session Key 初次注册需要 owner 签名和已获准的 Builder 权限；本项目不包含注册、部署、赎回或链上授权流程。不要把私钥发到聊天中，也不要把交易密钥放进主进程的 .env。配置文件已被 Git 忽略。

充值不走官网页面。官网充值在日本 IP 下会被地区提示拦住；导航里的「钱包」页调用公开的 Bridge 接口，用 .env 里的钱包地址申请收款地址并查询到账。页面只展示 BNB Smart Chain 的 USDT 和 USDC。它不签名、不广播交易，转账仍由你自己的钱包完成。只转该链支持的币，且不要低于接口返回的最低金额；转错币种或地址类型可能无法找回。命令行等价入口是 `npm run deposit`。

订单支持：

- 限价买卖（股数最多两位小数）：GTC、GTD（至少 3 分钟后到期）、Post-only。
- 市价买卖：FAK、FOK；买入填写 pUSD 总花费上限（含费），卖出填写股数；必须设置最高买价或最低卖价。
- 服务端重新检查市场/token、tick、最小数量、可用余额与持仓、地区及只平仓限制。确认时再次复核。限价单名义金额不含手续费，最终约束仍由交易所执行。
- 挂单查询、单笔及当前列表批量撤单，撤单前确认。

交易在独立子进程中进行。签名器只允许认证和订单签名；拒绝普通消息签名与链上交易。使用 SDK 构单后单次 postOrder，不调用自动补授权及重试下单的便捷接口。预览 ID 是幂等键；发送前同步落盘。超时或进程中断后标记结果未知，禁止自动重发。用户核对真实挂单、成交与持仓后，才可解除新单锁定。不要删除 .local/order-journal.json 来消除提示。

## 网络与本机访问

启动顺序为：加载 .env → 设置代理 → 启动服务。优先读取 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY；Windows 上未显式配置时读取已启用的系统代理。可用 POLYMARKET_SYSTEM_PROXY=0 关闭系统代理继承。HTTP 和 SDK WebSocket 使用同一代理设置，loopback 请求不走代理。

服务仅绑定本机 loopback 地址。交易请求校验同源 Origin 和页面会话令牌，WebSocket 校验 Origin，静态文件采用白名单。该服务不提供多用户登录或远程部署功能。

## 检查

```powershell
npm run typecheck
npm test
npm run selftest
```

前两项离线验证。selftest 调用公开 API，仅检查行情与只读账户端点。具体验证记录见 [docs/testing.md](docs/testing.md)。

CLI 保留原有 commands：check-env、geo、markets、search、event、book、price、history、positions、activity、trades、deposit。通过 npm run <command> -- --help 查看参数。

## 代码位置

- src/bootstrap：环境、系统代理及 WebSocket 初始化。
- src/core：公开数据、账户数据、缓存盘口。
- src/server：本地 HTTP/WebSocket、子进程 IPC。
- src/trading：参数校验、订单预览/确认、签名边界、持久幂等记录。
- src/web：界面与交互。
- tests：模拟交易、快照竞争、本地接口及多客户端 WebSocket 测试。

需求范围见 [docs/terminal-requirements.md](docs/terminal-requirements.md)。历史 [trading-design.md](docs/trading-design.md) 是早期研究，接口细节以当前实现及 SDK 类型为准。
