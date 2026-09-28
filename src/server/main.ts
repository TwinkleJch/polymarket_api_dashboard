#!/usr/bin/env node
/**
 * 服务端入口。
 *
 * 用法： npx tsx src/server/main.ts [--port 3000]
 *
 * ⚠️ 绑定 127.0.0.1，只服务本机。这个服务没有任何认证，暴露到公网等于
 * 把「谁能看到你的持仓」和「谁能订阅市场」交给所有人。要暴露必须先加认证。
 */

import '../bootstrap/index.js';

import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { Server } from './index.js';
import { logger } from '../core/logger.js';
import { proxyDescription, hasProxyConfigured } from '../bootstrap/index.js';

const log = logger.child('main');
const __dirname = dirname(fileURLToPath(import.meta.url));

const { values } = parseArgs({
  options: {
    port: { type: 'string', short: 'p' },
    host: { type: 'string' },
    'static-dir': { type: 'string' },
  },
  allowPositionals: true,
});

const port = Number.parseInt(values.port ?? process.env['PORT'] ?? '3000', 10);
// 默认只绑本机。改成 0.0.0.0 前请先读一遍文件顶部的警告。
const host = values.host ?? '127.0.0.1';
const staticDir = values['static-dir'] ?? join(__dirname, '..', 'web');

if (hasProxyConfigured()) {
  log.info(`检测到代理：${proxyDescription()}`);
}

const server = new Server({ port, host, staticDir });

await server.start();

// 优雅退出：把 WS 连接和订阅都收干净，避免交易所那边留下僵尸订阅
let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (shuttingDown) {
      // 第二次 Ctrl-C 强制退出
      process.exit(1);
    }
    shuttingDown = true;
    log.info('正在关闭…');
    void server.stop().then(() => {
      log.info('已关闭');
      process.exit(0);
    });
  });
}
