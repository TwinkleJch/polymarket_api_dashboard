#!/usr/bin/env node
/**
 * 服务端入口。
 *
 * 用法： npx tsx src/server/main.ts [--port 3000]
 *
 * 仅服务本机；同源校验与会话令牌不能替代远程访问认证。
 */

import "../bootstrap/index.js";

import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { Server } from "./index.js";
import { logger } from "../core/logger.js";
import { proxyDescription, hasProxyConfigured } from "../bootstrap/index.js";

const log = logger.child("main");
const __dirname = dirname(fileURLToPath(import.meta.url));

const { values } = parseArgs({
  options: {
    port: { type: "string", short: "p" },
    host: { type: "string" },
    "static-dir": { type: "string" },
  },
  allowPositionals: true,
});

const port = Number.parseInt(values.port ?? process.env["PORT"] ?? "3000", 10);
// 限制为本机地址，避免配置失误暴露账户接口。
const host = values.host ?? "127.0.0.1";
if (!["127.0.0.1", "localhost", "::1"].includes(host))
  throw new Error("服务仅支持本机 loopback 地址");
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("端口必须在 1 到 65535 之间");
const staticDir = values["static-dir"] ?? join(__dirname, "..", "web");

if (hasProxyConfigured()) {
  log.info(`检测到代理：${proxyDescription()}`);
}

const server = new Server({ port, host, staticDir });

await server.start();

// 优雅退出：把 WS 连接和订阅都收干净，避免交易所那边留下僵尸订阅
let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) {
      // 第二次 Ctrl-C 强制退出
      process.exit(1);
    }
    shuttingDown = true;
    log.info("正在关闭…");
    void server.stop().then(() => {
      log.info("已关闭");
      process.exit(0);
    });
  });
}
