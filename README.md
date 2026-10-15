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
- `.env.trading`：已获授权的 Session Key 私钥，以及可选的 Builder 三项凭证。`POLYMARKET_ENABLE_TRADING` 改为 `1` 才允许下单。

私钥可以用 `configure-trading-key.bat` 从剪贴板写入 `.env.trading`，它校验格式并把交易开关保持为关闭。密钥只放在这两个文件里，不进浏览器，也不要贴到页面或聊天中。

## 页面

- 首页：粘贴 Polymarket 官方市场链接进入详情，下面是最近打开的市场和当前持仓。
- 详情：一个事件下的全部市场、走势、盘口、规则、下单面板、这个市场的持仓和挂单、评论。
- 成交流水：全市场公开成交，浏览历史时暂停自动刷新。
- 持仓与挂单：持仓成本、市值、盈亏、待赎回、账户活动；挂单只覆盖当前签名账户，可单笔或批量撤销。
- 钱包：现金、持仓、出入金和跨链费用。充值只申请收款地址并查询到账，不签名、不广播。
- 文档：手续费、密钥、钱包、下单和记录的使用说明。

功能的完整说明见仓库上一级的 `项目说明.md`。

## 交易

当前接入方式是用户已有获授权的 Session Key。邮箱登录没有可导出的私钥，只能走这条路。

1. 在 `.env` 里设置看盘钱包 `POLYMARKET_WALLET_ADDRESS`。
2. 复制 `.env.trading.example` 为 `.env.trading`，只在本机填写已授权的签单私钥。
3. `.env.trading` 的钱包若填写，必须与 `.env` 相同。把 `POLYMARKET_ENABLE_TRADING` 改为 `1`。改完需要重启后端。
4. 点击右上角账户设置里的「检查并连接」。展示 pUSD 余额、扣除当前挂单后的可用余额、交易授权和挂单数。检查不会构单或提交订单。每笔订单仍须预览并明确确认。

使用已授权的 Session Key 不需要再次申请 Builder 凭证。Builder 三项和 Relayer Key 都不能代替订单签名。本项目不包含 Session Key 的注册、钱包部署、赎回或链上授权。

订单支持：

- 限价买卖（股数最多两位小数）：GTC、GTD（至少 3 分钟后到期）、Post-only。
- 市价买卖：FAK、FOK。买入填写 pUSD 总花费上限（含费），卖出填写股数，必须设置最高买价或最低卖价。
- 服务端重新检查市场和 token、最小变动价位、最小数量、可用余额与持仓、授权。确认时沿用预览参数。限价单名义金额不含手续费，最终约束仍由交易所执行。
- 挂单查询、单笔及当前列表批量撤单，撤单前确认。

预览保留 30 秒。提交超时或结果不明时，终端锁住新订单，核对真实挂单、成交与持仓后才可解除。

每笔提交的结果记在 `.local/order-journal.json`，先落盘再送出，所以重启后仍能查到这一笔的下落。不要删除这个文件来消除待核对的警告：删掉之后终端不再记得哪些订单送出去过，可能把同一笔再提交一次。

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

## 代码位置

- `backend/app`：本地 HTTP 和 WebSocket、上游请求、下单校验与签名。
- `web/src`：Vue 3 界面。
- `backend/tests`：评论、交易预览和订单记录的测试。
- `docs`：需求、交易设计、数据来源和测试记录。

需求范围见 [docs/terminal-requirements.md](docs/terminal-requirements.md)。[docs/trading-design.md](docs/trading-design.md) 是早期研究，接口细节以当前实现和 SDK 类型为准。
