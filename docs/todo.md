# 后续要做的

这个终端现在是一个人在本机用的。后续要做成 Polymarket 的二开平台：放在服务器上，带单独的用户管理系统，一个用户一个账户体系，多账户是其中一部分。

下面只记方向和被现在的代码卡住的地方，不是设计。用户系统怎么建、账户和订单放在哪里，还没有定。

## 用户管理系统

现在没有用户这个概念。服务只绑 `127.0.0.1`，靠同源 `Origin` 加一个页面会话令牌防止本机别的网页误调用，这不是登录。配置是服务器上的一份 `.env`，所有人共用。

要加的是独立于 Polymarket 的一层用户：注册、登录、会话，每个用户只能看到和操作自己的账户。现有的 `X-Terminal-Token` 留不住，它不区分是谁。

服务要对外，就不能再只绑 loopback，前面需要反向代理和 TLS。写操作现在要求 `Origin` 等于 `http://` 加 `Host`，这个判断是按本机来写的，对外时要换掉。

## 多账户

每个用户可以有多个 Polymarket 账户，在界面里切换。切换后持仓、挂单、钱包、下单面板一起换成那一个账户的，不是只换显示的地址。

现在整个终端认一个钱包，下面这些地方都被这个前提卡住：

- `backend/app/config.py` 把地址和私钥收在一个 `Settings` 里，用 `@lru_cache` 缓存成全局唯一的一份，而且从进程自己的环境变量读。多用户之后，账户配置属于用户的数据，不能放在部署用的环境变量里。
- `backend/app/trading.py` 的 `_client`、`_readiness`、`_previews` 都是模块级的单份状态。签名器一旦建好就一直用，没有按用户或账户分开。
- 预览结果里记了 `wallet`，确认时却不再核对它是不是当前账户。切换账户如果发生在预览和确认之间，会用新账户的签名器提交旧账户预览出来的单。
- 前端 `session`、`account`、`wallet` 三个 store 各存一份数据，没有用户和账户这两个维度。切换时这三份要一起换，不能留下上一个账户的持仓或余额。
- 顶栏和账户设置只有一个地址的位置，钱包页的收款地址也是按单个地址写的。

签单私钥是资金凭证。现在它躺在服务器的 `.env.trading` 里，后端进程直接拿来签名。多用户之后每个账户一把私钥，要怎么存、谁能用，得单独定，不能照现在这样明文放在配置文件里。

## 订单记录还是单个使用者的

确认前先落盘、提交后把结果写回来、重启之后仍能回答这一笔的下落，这三件已经做到，记在 `.local/order-journal.json`，见 `backend/app/journal.py`。

它现在是单个文件、单个交易者的。多用户之后一条记录要能回答属于哪个用户的哪个账户，存储方式会换，不能继续放在这一个文件里。

## 还没定的

- 用户系统是自建，还是接现成的认证服务。
- 一个用户和一个 Polymarket 账户是什么关系：用户自己填自己的钱包和私钥，还是平台统一分配。
- 私钥存在哪里，以什么形式存。
- 订单、持仓这些记录存在哪里。现在全部向上游实时读，没有数据库。

## 公开仓库前要补的工程项

以下是审计出来的缺口，功能不受影响，但公开后会被人问。按价值排序。

### CI

现在 `.github/` 不存在，36 个后端用例和 `vue-tsc` 只在本地手动跑。要加一条 workflow：

- `backend`：Python 3.11，`pip install -r requirements.txt pytest`，工作目录 `backend`，跑 `python -m pytest tests`
- `web`：Node 22，`npm ci`，`npm run build`（含 `vue-tsc --noEmit`）
- 两个 job 并行即可，不需要缓存也行

### 接口级测试

`backend/tests` 现有 4 个文件 36 例，全部在纯函数层，`TestClient` 零使用。`main.py` 的 20 个路由、同源校验、静态目录穿越防护、WebSocket 订阅都没有自动化覆盖。至少要补：

- 写操作缺 `X-Terminal-Token` 或 `Origin` 不符时返回 403
- `require_same_origin` 对 `Origin` 为空、为 `https://` 的判定
- `dist_file()` 对 `../` 和符号链接的处理，越界一律 404
- `/api/health`、`/api/config` 的返回结构
- `/api/deposit-qr` 在没有配置地址时返回 404

### README 截图

README 目前没有截图。公开仓库第一眼靠它，要补 2–3 张：

- 详情页：盘口、走势、下单面板同屏，这是这个工具的核心界面
- 持仓与挂单页：成本、市值、盈亏、批量撤单
- 首页或钱包页，二选一

注意：截图不能带真实持仓和钱包地址。要么用一份只有演示数据的本地配置跑起来截，要么截图后打码。

### 依赖与工具

- `pytest` 不在 `backend/requirements.txt` 里，README 却让人跑 `pytest tests`。加 `requirements-dev.txt`（pytest、playwright）
- 没有 `pyproject.toml`，Python 版本和 `requires-python` 无处声明
- 没有 ruff 或 black 配置，Python 部分没有格式检查
- `.env.example` 里的 `POLYMARKET_SYSTEM_PROXY` 已不对应当前 `Settings`，`extra="ignore"` 吞掉了，属遗留项

### 代码里的死代码

- `main.py` 的 `_watch_config()` 用相对路径 `Path(".env")`，工作目录是 `backend/`，永远找不到文件，从未生效；`config.py` 缓存也不会因此清掉
- `main.py` 的 `_gather()` 只是 `asyncio.gather` 的一层无意义包装
- `config.py` 的 `polymarket_geocheck`、`host`、`port` 无人使用；`port` 默认 3000 与实际监听 3100 不一致
- `main.py` 仍用 `@app.on_event("startup"/"shutdown")`，FastAPI 0.119 已推荐 lifespan

