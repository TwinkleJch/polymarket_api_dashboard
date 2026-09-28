import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { Server } from "../src/server/index.js";

async function start() {
  let tokens: string[] = [];
  const calls: string[] = [];
  const stream = {
    get tokens() {
      return tokens;
    },
    connected: true,
    start: async () => {},
    stop: async () => {},
    on: () => () => {},
    getBook: () => undefined,
    getAllBooks: () => [],
    setTokens: async (next: readonly string[]) => {
      tokens = [...next];
    },
  };
  const server = new Server(
    {
      port: 0,
      host: "127.0.0.1",
      staticDir: fileURLToPath(new URL("../src/web/", import.meta.url)),
    },
    {
      stream,
      trading: {
        request: async (method) => {
          calls.push(method);
          return { ok: true };
        },
        close: () => {},
      },
    },
  );
  await server.start();
  return {
    server,
    base: "http://127.0.0.1:" + server.port,
    calls,
    tokens: () => tokens,
  };
}
test("本地接口拒绝跨站、伪造 Host、缺少令牌和错误 Origin", async () => {
  const h = await start();
  try {
    const get = (headers: Record<string, string>) =>
      fetch(h.base + "/api/config", { headers });
    assert.equal((await get({ "Sec-Fetch-Site": "cross-site" })).status, 403);
    const badHost = await new Promise<number>((resolve) => {
      request(
        h.base + "/api/config",
        { headers: { Host: "attacker.example" } },
        (res) => {
          res.resume();
          resolve(res.statusCode!);
        },
      ).end();
    });
    assert.equal(badHost, 403);
    const config = (await (await get({})).json()) as { csrfToken: string };
    const post = (headers: Record<string, string>) =>
      fetch(h.base + "/api/trading/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: "{}",
      });
    assert.equal((await post({ Origin: h.base })).status, 403);
    assert.equal(
      (
        await post({
          Origin: "https://attacker.example",
          "X-Terminal-Token": config.csrfToken,
        })
      ).status,
      403,
    );
    assert.equal(
      (await post({ Origin: h.base, "X-Terminal-Token": config.csrfToken }))
        .status,
      200,
    );
    assert.deepEqual(h.calls, ["preview"]);
    assert.equal((await fetch(h.base + "/.env")).status, 404);
  } finally {
    await h.server.stop();
  }
});
test("多标签页订阅取并集，支持分片帧与心跳，不互相覆盖", async () => {
  const h = await start();
  const clients: WebSocket[] = [];
  try {
    for (let i = 0; i < 2; i++) {
      const ws = new WebSocket(h.base.replace("http", "ws") + "/ws/market", {
        origin: h.base,
      });
      clients.push(ws);
      await once(ws, "open");
    }
    clients[0]!.send('{"type":"subscribe",', { fin: false });
    clients[0]!.send('"tokenIds":["1"]}', { fin: true });
    clients[1]!.send(JSON.stringify({ type: "subscribe", tokenIds: ["2"] }));
    for (let i = 0; i < 20 && h.tokens().length !== 2; i++) await delay(10);
    assert.deepEqual(h.tokens().sort(), ["1", "2"]);
    const pong = once(clients[0]!, "pong");
    clients[0]!.ping();
    await pong;
    const closed = once(clients[0]!, "close");
    clients[0]!.close();
    await closed;
    for (let i = 0; i < 20 && h.tokens().length !== 1; i++) await delay(10);
    assert.deepEqual(h.tokens(), ["2"]);
  } finally {
    for (const ws of clients) ws.terminate();
    await h.server.stop();
  }
});
