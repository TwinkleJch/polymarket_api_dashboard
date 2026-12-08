# 后端的来历

后端最初是 Node.js 24 加 TypeScript，代码在 `src/`，用官方 `@polymarket/client` 签名。后来移植为 Python：FastAPI 提供原来的 `/api` 接口和页面，官方 `polymarket-client` 负责签名。前端先是 `src/web` 里的原生页面，之后重写为 Vue 3，接口路径和返回字段两边保持一致。

2026-10 确认不再回退到 Node 版，`src/`、`tests/` 和配套的 `package.json`、`tsconfig.json` 已从仓库删除。需要时从这次删除之前的 git 历史里找回。现在只有一套后端，就是 `backend/`。

当前没有需要落库的数据。订单、持仓、活动、出入金都向上游实时读取，所以没有上 SQLite。如果以后要存本地订单日志或操作审计，再加一个 SQLite 文件，不要为了用而用。

## 运行要求

- Python 3.11 或更新版本。
- 能访问 `gamma-api.polymarket.com`、`clob.polymarket.com`、`data-api.polymarket.com`、`bridge.polymarket.com` 和 `wss://ws-subscriptions-clob.polymarket.com`。
- 只监听本机。要对外就在前面加一层反向代理，应用本身继续只绑 `127.0.0.1`。

## 部署

```bash
cd /opt/polymarket-tool
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
```

配置沿用两个文件，放在仓库根目录：

- `.env` 放 `POLYMARKET_WALLET_ADDRESS`。
- `.env.trading` 放签名私钥和 Builder 凭证，`POLYMARKET_ENABLE_TRADING` 先保持 `0`。

两个文件都已在 `.gitignore` 里，不能进仓库，用 `scp` 单独传，权限设成 `600`。

启动：

```bash
cd backend
../.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 3100
```

用 systemd 托管时，`WorkingDirectory` 设为 `backend`，`Restart=on-failure`。不要把进程暴露到 `0.0.0.0`。

## 对外访问

应用只认 `http://<host>` 这个来源，并且写操作要带页面下发的 `X-Terminal-Token`。所以反向代理必须满足三点：

- 终止 TLS，把内网转发到 `127.0.0.1:3100`。
- 转发 `Host` 和 `Origin`，否则页面的接口请求会被 403。
- 对 `/ws/market` 打开 WebSocket 升级。

前面再加一层自己的登录（基本认证或 SSO）。应用内的令牌只防止本机别的网页误调用，不是远程身份认证。

## 开启交易

1. 先以 `POLYMARKET_ENABLE_TRADING=0` 启动，打开页面核对市场、持仓、活动和出入金。这一步不会签名。
2. 确认无误后把开关改为 `1` 并重启。交易客户端按钱包类型自动选择签名方式，Deposit Wallet 走签名类型 3。
3. 先下一笔最小金额的限价单并立即撤销，确认签名地址和余额读取都正确，再正常使用。

## 明确不做的事

- 不在服务器上保存私钥以外的新密钥。
- 充值仍然只申请收款地址和查询到账，服务端不签名、不广播。
- 不使用 `polymarket.com/api/geoblock` 判断接口是否可用。
