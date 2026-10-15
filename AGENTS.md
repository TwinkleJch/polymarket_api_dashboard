# AGENTS.md

本文件给在这个仓库里工作的编码代理看。给人读的说明在 [README.md](README.md)，功能的完整介绍在仓库上一级的 `项目说明.md`。

## 这是什么

一个人用的 Polymarket 看盘和下单终端。后端是 Python 3.11 加 FastAPI，前端是 Vue 3，签名用官方 `polymarket-client` 0.13.0。服务只监听 `127.0.0.1`，没有登录，也没有数据库。

更早有一版 Node.js 后端和原生网页，在 `src/`。2026-10 已删除，需要时从删除之前的 git 历史里找回。不要把它恢复回来，也不要再写一套后端。

## 命令

后端，工作目录是 `backend/`：

```powershell
..\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 3100
..\.venv\Scripts\python -m pytest tests
..\.venv\Scripts\python -m pytest tests/test_trading_preview.py
```

虚拟环境在仓库根目录的 `.venv`，依赖在 `backend/requirements.txt`。测试用标准库 `unittest`，不访问外网，也不签名。

前端，工作目录是 `web/`：

```powershell
npm install
npm run dev
npm run build
```

`npm run dev` 起在 `127.0.0.1:5173`，把 `/api` 和 `/ws` 代理到 `3100`。`npm run build` 先跑 `vue-tsc --noEmit` 再构建，产物输出到 `web/dist`，这是后端实际伺服的目录。没有单独的 lint 命令，类型检查就是 `vue-tsc`。

仓库根目录的 `start-terminal.ps1` 用 `.venv` 启动后端并打开浏览器。

## 布局

- `backend/app/main.py`：路由、同源校验、会话令牌、静态文件、行情广播。
- `backend/app/trading.py`：下单参数校验、预览、确认、撤单。签名只在这里发生。
- `backend/app/upstream.py`：所有上游 HTTP 请求，含 425、429、5xx 的重试。
- `backend/app/stream.py`：一条到上游的行情 WebSocket，供所有浏览器标签共用。
- `backend/app/discovery.py`：分类导航和市场列表。
- `backend/app/comments.py`：评论抓取，中文译文按评论 id 缓存在进程内。
- `backend/app/normalize.py`：上游字段转成前端用的结构。前端不直接消费上游的原始字段。
- `backend/app/config.py`：从仓库根目录的 `.env` 和 `.env.trading` 读配置。
- `web/src/views`：一个文件对应一个页面。
- `web/src/stores`：`session`、`account`、`detail`、`wallet` 四块状态。
- `web/src/components`：下单面板、订单簿、走势、持仓表、充值弹窗。只在一个页面用一次的块直接写在那个 view 里。

## 下单

下单是两步。`preview` 校验参数并返回一个 id，前端确认后拿这个 id 调 `confirm`，`confirm` 沿用预览里保存的参数签名提交，不重新信任浏览器传来的数字。预览保留 30 秒，存在进程内存的 `_previews` 里。

浏览器传来的约束一律不算数。最小变动价位、最小数量、市场是否接受订单、可用余额、可卖股数、授权，都在 `preview` 里向交易所重新核。买入的可用余额要扣掉未成交的买入挂单，可卖股数要扣掉未成交的卖出挂单。持仓可能记在 `CONDITIONAL` 和 `CONDITIONAL-V2` 两套标准上，`_inventory` 两套都查，取有余额的那套。

`parse_draft`、`check_book`、`estimate_fill` 是纯函数，测试在 `backend/tests/test_trading_preview.py`。改校验规则时先补这里的用例。

前端的下单状态在 `web/src/components/OrderTicket.vue`。确认前把预览 id 写进 `localStorage` 的 `poly:pending-order`。超时或结果不明（`order_unknown`、`request_timeout`、`worker_stopped`、`worker_unavailable`）时不视为失败，确认按钮改成「查看提交结果」，去查 `/api/trading/result`，不能让用户再下一单。这段逻辑和 `poly:pending-order` 要一起保持。

每一笔确认在 `backend/app/journal.py` 里有一条记录，写在 `.local/order-journal.json`。`confirm` 必须先 `reserve` 落盘再提交，落盘失败就不要提交。提交中断的记成 `unknown`，同一笔 id 再来时 `get` 会抛 `OrderUnknown`，不能再提交一次。进程重启时把遗留的 `pending` 改成 `unknown`：进程能重新启动就说明上次没走完。文件损坏时拒绝一切交易，不要当成空记录继续下单。

不要删除 `.local/order-journal.json` 来消除待核对的警告。删掉之后每笔都变成没有记录，已经送到交易所的订单会被再提交一次。要解除锁定走 `acknowledge`，它只关闭这条确认请求，不撤单也不重下。

这个文件是单个交易者的。多用户之后记录要跟用户和账户对应，存储方式会换，见 `docs/todo.md`，不要提前改成多用户的结构。

## 配置与密钥

`get_settings()` 用 `@lru_cache`，进程启动时读一次。改 `.env` 或 `.env.trading` 之后必须重启后端才生效，不存在热重载。

`.env` 和 `.env.trading` 已被 Git 忽略。不要读出它们的内容，不要打印、不要写进日志、不要出现在提交里。`configure-trading-key.ps1` 是从剪贴板写私钥的入口。

签名器只在 `POLYMARKET_ENABLE_TRADING` 为真且配了私钥时才加载，见 `trading._open`。充值不签名也不广播，只向 Bridge 申请收款地址并查询到账。

## 接口约定

写操作要过 `require_mutation`：`Origin` 必须等于 `http://` 加 `Host`，并带页面下发的 `X-Terminal-Token`。WebSocket 同样校验 `Origin`。

开发时前端跑在 5173，浏览器的 `Origin` 对不上，所以 `web/vite.config.ts` 在代理层把 `Origin` 改写成 `http://127.0.0.1:3100`。不要为了开发方便去放宽 `require_same_origin`。

静态文件先从 `web/dist` 找，路径规范化后必须仍在该目录内。找不到才退回 `STATIC_FILES` 白名单，那是旧页面留下的兜底，不要往里面加文件。

金额以 pUSD 计，6 位小数，接口返回的余额是最小单位的整数，除以 `1_000_000` 才是显示值。

上游地址和各接口的字段说明在 `web/src/views/DocsView.vue`，改接口时那里的说明一起改。

## 前端

路由是哈希历史，定义在 `web/src/router.ts`。同一个事件里只换 `market` 或 `token` 时不滚动，换事件或换页面才回顶部，这个例外写在 `scrollBehavior` 里。

离开详情页要退订行情。退订放在路由守卫里，`router.afterEach` 调用 `subscribe("")`，不要依赖组件卸载。

定时刷新走 `web/src/polling.ts` 的 `usePolling`。页面隐藏时不触发，离开页面时停。不要在组件里直接 `setInterval`。

行情推送从 `/ws/market` 来，同时每 30 秒拉一次 REST 快照对账。界面用 `source` 字段区分「实时」和「快照」，数据年龄超过 60 秒算过期。不要把快照数据标成实时。

`docs/ui-prompt.md` 是界面的配色和布局规范。
