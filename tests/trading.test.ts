import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  SecureClient,
  Signer,
  TypedDataPayload,
} from "@polymarket/client";
import type { OrderBook } from "../src/core/clob.js";
import {
  parseDraft,
  validateAgainstBook,
  estimateFill,
} from "../src/trading/domain.js";
import { OrderJournal } from "../src/trading/journal.js";
import {
  TradingEngine,
  type TradingDependencies,
} from "../src/trading/engine.js";
import { orderOnlySigner } from "../src/trading/signer.js";

const conditionId = "0x" + "a".repeat(64);
const wallet = "0x" + "1".repeat(40);
const input = {
  tokenId: "123",
  conditionId,
  side: "BUY",
  kind: "limit",
  price: 0.5,
  quantity: 10,
  timeInForce: "GTC",
  postOnly: false,
};
const book: OrderBook = {
  tokenId: "123",
  conditionId,
  bids: [{ price: 0.49, size: 20 }],
  asks: [
    { price: 0.5, size: 10 },
    { price: 0.6, size: 10 },
  ],
  bestBid: 0.49,
  bestAsk: 0.5,
  midpoint: 0.495,
  spread: 0.01,
  minOrderSize: 5,
  tickSize: 0.01,
  negRisk: false,
  lastTradePrice: 0.5,
  timestamp: new Date(),
  hash: "book",
};
const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
async function journal() {
  const dir = await mkdtemp(join(tmpdir(), "poly-test-"));
  tempDirs.push(dir);
  const file = join(dir, "orders.json");
  const value = new OrderJournal(file);
  await value.load();
  return { value, file };
}

test("订单参数拒绝布尔值、数组、非法精度和不兼容有效期", () => {
  for (const quantity of [true, [], {}, 0, -1, "", null, 1.1234567])
    assert.throws(() => parseDraft({ ...input, quantity }));
  assert.equal(parseDraft({ ...input, quantity: "12.5" }).quantity, 12.5);
  assert.throws(() => parseDraft({ ...input, quantity: 5.001 }), /2 位小数/);
  assert.throws(() => parseDraft({ ...input, timeInForce: "FOK" }));
  assert.throws(() =>
    parseDraft({
      ...input,
      timeInForce: "GTD",
      expiration: Math.floor(Date.now() / 1000) + 60,
    }),
  );
  assert.throws(() =>
    parseDraft({
      ...input,
      kind: "market",
      timeInForce: "FAK",
      postOnly: true,
    }),
  );
});
test("最小数量、tick、只挂单与买入预算分开校验", () => {
  assert.throws(() =>
    validateAgainstBook(parseDraft({ ...input, quantity: 4 }), book),
  );
  assert.throws(() =>
    validateAgainstBook(parseDraft({ ...input, price: 0.501 }), book),
  );
  assert.throws(() =>
    validateAgainstBook(parseDraft({ ...input, postOnly: true }), book),
  );
  const buy = parseDraft({
    ...input,
    kind: "market",
    timeInForce: "FAK",
    quantity: 2,
  });
  validateAgainstBook(buy, book);
  assert.equal(estimateFill(buy, book).shares, 4);
  const sell = parseDraft({
    ...input,
    kind: "market",
    side: "SELL",
    timeInForce: "FAK",
    price: 0.49,
    quantity: 6,
  });
  assert.equal(estimateFill(sell, book).notional, 2.94);
});
test("订单记录在重启后锁定未知提交，核对后仍不重复提交", async () => {
  const { value, file } = await journal(),
    id = randomUUID();
  await value.reserve(id);
  const reloaded = new OrderJournal(file);
  await reloaded.load();
  assert.equal(reloaded.unresolved().length, 1);
  assert.throws(() => reloaded.get(id), /不确定/);
  await reloaded.acknowledge(id);
  assert.equal(reloaded.unresolved().length, 0);
  assert.equal((reloaded.get(id) as { code: string }).code, "reviewed_unknown");
  await assert.rejects(reloaded.reserve(id));
});
test("损坏的订单记录禁止交易", async () => {
  const { file } = await journal();
  await writeFile(
    file,
    JSON.stringify({ [randomUUID()]: { state: "garbage" } }),
  );
  await assert.rejects(new OrderJournal(file).load(), /无法读取/);
});

async function harness(overrides: Partial<TradingDependencies> = {}) {
  const { value, file } = await journal();
  let sent = 0,
    now = 1000;
  let rejection: Error | undefined;
  process.env["POLYMARKET_WALLET_ADDRESS"] = wallet;
  process.env["POLYMARKET_SIGNER_PRIVATE_KEY"] = "0x" + "2".repeat(64);
  process.env["POLYMARKET_ENABLE_TRADING"] = "1";
  const signedRequests: unknown[] = [];
  const client = {
    account: { wallet, signer: wallet },
    fetchClosedOnlyMode: async () => false,
    listOpenOrders: async function* () {
      yield { items: [] };
    },
    createLimitOrder: async (v: unknown) => {
      signedRequests.push(v);
      return v;
    },
    createMarketOrder: async (v: unknown) => {
      signedRequests.push(v);
      return v;
    },
    postOrder: async () => {
      sent++;
      if (rejection) throw rejection;
      return { ok: true, orderId: "test-order", status: "live" };
    },
    closeSubscriptions: async () => {},
  } as unknown as SecureClient;
  const engine = new TradingEngine(value, () => {}, {
    createClient: async () => client,
    getBook: async () => structuredClone(book),
    getMarket: async () =>
      ({
        question: "测试市场",
        clobTokenIds: '["123"]',
        outcomes: '["Yes"]',
        acceptingOrders: true,
        active: true,
      }) as Awaited<ReturnType<TradingDependencies["getMarket"]>>,
    geo: async () =>
      ({ blocked: false }) as Awaited<ReturnType<TradingDependencies["geo"]>>,
    allowance: async () =>
      ({
        balance: "1000000000",
        allowances: { [wallet]: 1000000000n },
      }) as Awaited<ReturnType<TradingDependencies["allowance"]>>,
    now: () => now,
    watch: false,
    ...overrides,
  });
  return {
    engine,
    file,
    sent: () => sent,
    signedRequests,
    expire: () => {
      now += 31000;
    },
    fail: () => {
      rejection = new Error("socket reset");
    },
  };
}
test("并发确认与重启后确认仅提交一次", async () => {
  const h = await harness();
  const p = await h.engine.preview(input);
  assert.equal(p.wallet, wallet);
  const [a, b] = await Promise.all([
    h.engine.confirm(p.id),
    h.engine.confirm(p.id),
  ]);
  assert.deepEqual(a, b);
  assert.equal(h.sent(), 1);
  const persisted = new OrderJournal(h.file);
  await persisted.load();
  assert.deepEqual(persisted.get(p.id), a);
});
test("提交结果未知时锁定所有新订单，不自动重试", async () => {
  const h = await harness();
  const p = await h.engine.preview(input),
    other = await h.engine.preview(input);
  h.fail();
  await assert.rejects(h.engine.confirm(p.id), /不确定/);
  await assert.rejects(h.engine.confirm(p.id), /不确定/);
  await assert.rejects(h.engine.confirm(other.id), /不确定/);
  assert.equal(h.sent(), 1);
});
test("预览过期、地区限制、余额不足均不提交", async () => {
  const expired = await harness();
  const p = await expired.engine.preview(input);
  expired.expire();
  await assert.rejects(expired.engine.confirm(p.id), /过期/);
  assert.equal(expired.sent(), 0);
  const blocked = await harness({
    geo: async () =>
      ({
        blocked: false,
        country: "IR",
        region: "",
        ip: "198.51.100.10",
      }) as Awaited<ReturnType<TradingDependencies["geo"]>>,
  });
  await assert.rejects(blocked.engine.preview(input), /地区/);
  assert.equal(blocked.sent(), 0);
  const poor = await harness({
    allowance: async () =>
      ({ balance: "1", allowances: {} }) as Awaited<
        ReturnType<TradingDependencies["allowance"]>
      >,
  });
  await assert.rejects(poor.engine.preview(input), /余额不足/);
  assert.equal(poor.sent(), 0);
});
test("确认时复核市场状态，市价 FOK 深度不足时不提交", async () => {
  let closed = false;
  const h = await harness({
    getMarket: async () =>
      ({
        question: "test",
        clobTokenIds: '["123"]',
        outcomes: '["Yes"]',
        acceptingOrders: !closed,
        active: true,
        closed,
      }) as Awaited<ReturnType<TradingDependencies["getMarket"]>>,
  });
  const p = await h.engine.preview(input);
  closed = true;
  await assert.rejects(h.engine.confirm(p.id), /不接受/);
  assert.equal(h.sent(), 0);
  const fok = await harness();
  await assert.rejects(
    fok.engine.preview({
      ...input,
      kind: "market",
      timeInForce: "FOK",
      quantity: 20,
    }),
    /无法完全成交/,
  );
});
test("签名适配器拒绝授权、转账、部署签名", async () => {
  let signed = 0;
  const base = {
    signTypedData: async () => {
      signed++;
      return "0x00";
    },
  } as unknown as Signer;
  const signer = orderOnlySigner(base);
  await assert.rejects(signer.signMessage("0x00"));
  await assert.rejects(signer.sendTransaction({} as never));
  await assert.rejects(
    signer.signTypedData({
      primaryType: "SafeTx",
      domain: {},
      types: {},
    } as unknown as TypedDataPayload),
  );
  await signer.signTypedData({
    primaryType: "Order",
    domain: {},
    types: { Order: [] },
  } as unknown as TypedDataPayload);
  assert.equal(signed, 1);
});

test("市价买入传递含费预算上限，卖出传递股数和最低价", async () => {
  const buy = await harness();
  const pb = await buy.engine.preview({
    ...input,
    kind: "market",
    timeInForce: "FAK",
    quantity: 2,
  });
  await buy.engine.confirm(pb.id);
  assert.deepEqual(buy.signedRequests[0], {
    assetId: "123",
    side: "BUY",
    amount: 2,
    maxSpend: 2,
    maxPrice: 0.5,
    orderType: "FAK",
  });
  const sell = await harness();
  const ps = await sell.engine.preview({
    ...input,
    side: "SELL",
    kind: "market",
    timeInForce: "FOK",
    quantity: 6,
    price: 0.49,
  });
  await sell.engine.confirm(ps.id);
  assert.deepEqual(sell.signedRequests[0], {
    assetId: "123",
    side: "SELL",
    shares: 6,
    minPrice: 0.49,
    orderType: "FOK",
  });
});

test("连接检查只认证和读取账户，不构单或提交，连接后固定配置", async () => {
  let locked = false;
  const h = await harness({
    reloadConfig: () => {
      if (locked) throw new Error("不能重载已连接账户");
    },
  });
  const status = await h.engine.checkAccount();
  assert.equal(status.connected, true);
  assert.equal(status.readiness?.balance, 1000);
  assert.equal(status.readiness?.collateralApproved, true);
  assert.equal(status.readiness?.canBuy, true);
  assert.equal(h.sent(), 0);
  assert.equal(h.signedRequests.length, 0);
  locked = true;
  assert.equal(h.engine.status().connected, true);
  await h.engine.checkAccount();
  assert.equal(h.sent(), 0);
});
test("日本前端 geoblock 不影响 API 买入，受限地区仍明确返回不可买入", async () => {
  const japan = await harness({
    geo: async () =>
      ({
        blocked: true,
        country: "JP",
        region: "13",
        ip: "198.51.100.11",
      }) as Awaited<ReturnType<TradingDependencies["geo"]>>,
  });
  const japanStatus = await japan.engine.checkAccount();
  assert.equal(japanStatus.readiness?.regionBlocked, false);
  assert.equal(japanStatus.readiness?.canBuy, true);
  assert.equal(japan.sent(), 0);

  const blocked = await harness({
    geo: async () =>
      ({
        blocked: false,
        country: "IR",
        region: "",
        ip: "198.51.100.12",
      }) as Awaited<ReturnType<TradingDependencies["geo"]>>,
  });
  assert.equal((await blocked.engine.checkAccount()).readiness?.canBuy, false);
  assert.equal(blocked.sent(), 0);
  const poor = await harness({
    allowance: async () =>
      ({ balance: "0", allowances: {} }) as Awaited<
        ReturnType<TradingDependencies["allowance"]>
      >,
  });
  const r = (await poor.engine.checkAccount()).readiness;
  assert.equal(r?.collateralApproved, false);
  assert.equal(r?.canBuy, false);
  assert.equal(poor.sent(), 0);
});
