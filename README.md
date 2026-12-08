# Polymarket 个人交易终端

面向「贴一个市场链接 → 看盘口 → 下单」的本地工具。后端是 Python 3.11 加 FastAPI，前端是 Vue 3，签名用官方 `polymarket-client` 0.13.0。

只给一个人用。服务只监听本机 `127.0.0.1`，没有登录。

## 启动

根目录的 `start-terminal.ps1` 用本目录的 `.venv` 启动后端，监听 `127.0.0.1:3100` 并打开浏览器。手动启动：

```powershell
cd backend
..\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 3100
```

前端开发时另开一个终端，改动热更新，不用重启后端：

```powershell
cd web
npm install
npm run dev
```

生产构建是 `npm run build`，产物输出到 `web/dist`。后端优先伺服这个目录，没有构建产物时页面为空。

## 配置

两个文件都放在本目录，都已被 Git 忽略：

- `.env`：`POLYMARKET_WALLET_ADDRESS`，看盘和查持仓用的钱包地址。不填也能看公开行情。
- `.env.trading`：从 Magic 取回的邮箱钱包私钥（订单签名器），以及可选的 Builder 三项凭证。`POLYMARKET_ENABLE_TRADING` 改为 `1` 才允许下单。

`configure-trading-key.bat` 从剪贴板读取私钥并校验格式。配置中已有交易开关时，脚本保留原值，缺少开关时才写入 `0`。密钥只保存在本机配置文件中。

## 页面

- 首页：粘贴 Polymarket 官方市场链接进入详情，下面是最近打开的市场和当前持仓。
- 详情页显示事件下的全部市场、走势、盘口、规则、下单面板、当前市场的持仓和挂单，以及账户活动和评论。页面可见时，每 10 秒刷新挂单和账户活动。交易所收录成交后，下一次成功刷新就能看到记录。
- 成交流水：全市场公开成交，浏览历史时暂停自动刷新。
- 持仓与挂单页显示持仓成本、市值、盈亏和账户活动，支持单笔或批量撤销当前签名账户的挂单，也可以赎回已结算的持仓。
- 钱包：现金、持仓、出入金和跨链费用。充值只申请收款地址并查询到账，不签名、不广播。
- 文档：手续费、密钥、钱包、下单和记录的使用说明。

界面里「文档」页有一份接口与费用说明，随应用一起提供。交易设计与数据来源见 `docs/`，其中 `docs/archive/` 是已撤销方案的历史记录（邮箱登录调研、服务器迁移），不代表当前实现。

## 交易

当前接入方式是从 Magic 取回的邮箱账户私钥。本账户是旧版 Proxy Wallet（实测 `walletType=1`，签名类型 `signature_type=1`），**不涉及 Session Key，也不需要 Builder 审批**。

1. 在 `.env` 里设置看盘钱包 `POLYMARKET_WALLET_ADDRESS`，填 Polymarket 个人菜单里显示的账户钱包地址，也就是 Proxy Wallet。
2. 打开 <https://reveal.magic.link/polymarket>，用登录 Polymarket 的同一个邮箱或 Google 账户登录，页面直接显示 Magic Wallet Private Key。依据是官方归档示例 [magic-proxy-builder-example](https://github.com/Polymarket/magic-proxy-builder-example) 的 README。
3. 双击 `configure-trading-key.bat`：先把私钥复制到剪贴板（要带 `0x`），按提示只敲回车，脚本从剪贴板读取、校验格式并写入 `.env.trading` 的 `POLYMARKET_SIGNER_PRIVATE_KEY`。
4. `.env.trading` 的钱包若填写，必须与 `.env` 相同。把 `POLYMARKET_ENABLE_TRADING` 改为 `1`。改完需要重启后端。
5. 点击右上角账户设置里的「检查并连接」，查看上次检查时的现金余额、可用余额和挂单数。每笔订单仍须先预览，再确认提交。

订单由这把 Magic 私钥按 `signature_type=1` 签署，`maker` 是 Proxy Wallet，`signer` 是私钥对应的地址。Builder 三项只做 Builder／Relayer 请求鉴权，Relayer API Key 只提交免 gas 链上交易，两者都不能签单，留空也能下单。

订单支持：

- 限价买卖（股数最多两位小数）：GTC、GTD（至少 3 分钟后到期）、Post-only。
- 市价买卖：FAK、FOK。买入填写 pUSD 总花费上限（含费），卖出填写股数，必须设置最高买价或最低卖价。
- 服务端重新检查市场和 token、最小变动价位、最小数量、可用余额与持仓、授权。确认时沿用预览参数。限价单名义金额不含手续费，最终约束仍由交易所执行。
- 挂单查询、单笔及当前列表批量撤单，撤单前确认。

在「持仓与挂单 → 已结算未赎回」点「全部赎回」并确认。服务端重新查询持仓，按市场逐笔发起链上赎回，等一笔确认后再处理下一笔。同一市场的各个结果一起结清，只有仍有价值的市场才进入列表。

### 可用余额与订单结果

顶栏「可用」是上次检查账户时的 pUSD 现金余额，已扣除当前签名账户买入挂单未成交部分占用的金额。买入预览会重新核对可用现金和授权。卖出预览核对所选结果的可卖股数，并扣除卖出挂单占用。

下单面板显示「订单待核对」时会暂停预览。预览有效期为 30 秒。确认后若显示「查看提交结果」，用它查询原订单。若结果仍待核对，对照官网与终端的挂单、成交和持仓，核实后在「持仓与挂单」逐笔点「我已核对这笔订单」。新订单提交成功后，旧记录仍须单独核对。

每次确认都先写入 `.local/order-journal.json` 再提交。删除文件会丢失已有确认记录，增加重复提交的风险。遇到订单记录损坏提示时，应暂停下单，保留原文件和已有备份，核实并恢复完整记录。当前实现对损坏文件的处理有已知缺口，见[订单记录说明](docs/order-journal-fix.md)。

## 网络与本机访问

服务只绑定本机 loopback 地址。交易请求校验同源 Origin 和页面会话令牌，WebSocket 校验 Origin，静态文件限制在 `web/dist` 目录内。该服务不提供多用户登录或远程部署功能。

不使用 `polymarket.com/api/geoblock` 判断接口是否可用。那个端点只决定官网前端是否弹出地区提示。

## 检查

```powershell
cd backend
..\.venv\Scripts\python -m pytest tests
```

离线验证，用替身代替上游，不认证、不下单。

前端：

```powershell
cd web
npm run build
```

详情页的账户活动有离线浏览器回归测试。装有 Python Playwright 和 Chromium 时，构建后在 `web` 目录运行 `python tests/test_market_activity.py`。

## 代码位置

- `backend/app`：本地 HTTP 和 WebSocket、上游请求、下单校验与签名。
- `web/src`：Vue 3 界面。
- `backend/tests`：评论、交易预览和订单记录的测试。
- `docs`：需求、交易设计、数据来源和测试记录。

需求范围见 [docs/terminal-requirements.md](docs/terminal-requirements.md)。[docs/trading-design.md](docs/trading-design.md) 是早期研究，接口细节以当前实现和 SDK 类型为准。后续计划与开源前待补的工程项见 [docs/todo.md](docs/todo.md)。
