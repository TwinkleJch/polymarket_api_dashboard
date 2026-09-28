import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import type { PublicClient } from "@polymarket/client";
import type { OrderBook } from "../src/core/clob.js";
import { MarketStream } from "../src/core/stream.js";

class Queue implements AsyncIterable<unknown> {
  values: unknown[] = [];
  waiter?: (value: IteratorResult<unknown>) => void;
  ended = false;
  push(value: unknown) {
    if (this.waiter) {
      this.waiter({ value, done: false });
      this.waiter = undefined;
    } else this.values.push(value);
  }
  async close() {
    this.ended = true;
    this.waiter?.({ value: undefined, done: true });
  }
  [Symbol.asyncIterator]() {
    return {
      next: async (): Promise<IteratorResult<unknown>> => {
        if (this.values.length)
          return { value: this.values.shift(), done: false };
        if (this.ended) return { value: undefined, done: true };
        return new Promise((resolve) => {
          this.waiter = resolve;
        });
      },
    };
  }
}
function snapshot(tokenId: string): OrderBook {
  return {
    tokenId,
    conditionId: "market",
    bids: [{ price: 0.4, size: 10 }],
    asks: [{ price: 0.6, size: 10 }],
    bestBid: 0.4,
    bestAsk: 0.6,
    midpoint: 0.5,
    spread: 0.2,
    tickSize: 0.01,
    minOrderSize: 5,
    negRisk: false,
    lastTradePrice: 0.5,
    timestamp: new Date(1000),
    hash: "snapshot",
  };
}
const delta = (time: number, price: number, size: number) => ({
  type: "price_change",
  payload: {
    timestamp: time,
    priceChanges: [{ assetId: "1", side: "BUY", price, size }],
  },
});

test("首次 WS 先到时仍补齐约束，并只重放快照后的增量", async () => {
  const q = new Queue();
  let resolveBook!: (book: OrderBook) => void;
  const stream = new MarketStream({
    tokenIds: ["1"],
    createClient: () =>
      ({
        subscribe: async () => q,
        closeSubscriptions: async () => q.close(),
      }) as unknown as PublicClient,
    fetchBook: () =>
      new Promise((resolve) => {
        resolveBook = resolve;
      }),
  });
  try {
    const start = stream.start();
    await turn();
    q.push({
      type: "book",
      payload: {
        assetId: "1",
        timestamp: 800,
        bids: [{ price: 0.2, size: 99 }],
        asks: [],
      },
    });
    q.push(delta(900, 0.3, 50));
    q.push(delta(1100, 0.45, 20));
    q.push({
      type: "tick_size_change",
      payload: { assetId: "1", timestamp: 1200, newTickSize: 0.001 },
    });
    await turn();
    resolveBook(snapshot("1"));
    await start;
    const book = stream.getBook("1")!;
    assert.equal(book.minOrderSize, 5);
    assert.equal(book.tickSize, 0.001);
    assert.deepEqual(book.bids, [
      { price: 0.45, size: 20 },
      { price: 0.4, size: 10 },
    ]);
    assert.equal(book.bestBid, 0.45);
    q.push(delta(900, 0.55, 90));
    await turn();
    assert.equal(stream.getBook("1")!.bestBid, 0.45);
  } finally {
    await stream.stop();
  }
});
test("SDK 内部重连不结束迭代器时，周期快照仍修复缺失价位", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const q = new Queue();
  let calls = 0;
  const stream = new MarketStream({
    tokenIds: ["1"],
    createClient: () =>
      ({
        subscribe: async () => q,
        closeSubscriptions: async () => q.close(),
      }) as unknown as PublicClient,
    fetchBook: async (id) => {
      calls++;
      const b = snapshot(id);
      if (calls > 1) {
        b.bids = [{ price: 0.35, size: 30 }];
        b.bestBid = 0.35;
      }
      return b;
    },
  });
  try {
    await stream.start();
    assert.equal(stream.getBook("1")!.bestBid, 0.4);
    t.mock.timers.tick(30000);
    await turn();
    assert.equal(stream.getBook("1")!.bestBid, 0.35);
    assert.equal(calls, 2);
  } finally {
    await stream.stop();
    t.mock.timers.reset();
  }
});
test("旧订阅的慢快照不得覆盖新订阅", async () => {
  let resolveOld!: (b: OrderBook) => void;
  let q = new Queue();
  const stream = new MarketStream({
    tokenIds: ["1"],
    createClient: () =>
      ({
        subscribe: async () => {
          q = new Queue();
          return q;
        },
        closeSubscriptions: async () => q.close(),
      }) as unknown as PublicClient,
    fetchBook: (id) =>
      id === "1"
        ? new Promise((resolve) => {
            resolveOld = resolve;
          })
        : Promise.resolve(snapshot(id)),
  });
  try {
    const start = stream.start();
    await turn();
    await stream.setTokens(["2"]);
    assert.equal(stream.getBook("2")?.minOrderSize, 5);
    resolveOld(snapshot("1"));
    await start;
    assert.equal(stream.getBook("1"), undefined);
    assert.deepEqual(stream.tokens, ["2"]);
  } finally {
    await stream.stop();
  }
});

test("一个市场快照挂起时其他市场仍可同步和更新", async () => {
  const q = new Queue();
  let resolveSlow!: (b: OrderBook) => void;
  const stream = new MarketStream({
    tokenIds: ["1", "2"],
    createClient: () =>
      ({
        subscribe: async () => q,
        closeSubscriptions: async () => q.close(),
      }) as unknown as PublicClient,
    fetchBook: (id) =>
      id === "2"
        ? new Promise((resolve) => {
            resolveSlow = resolve;
          })
        : Promise.resolve(snapshot(id)),
  });
  try {
    const start = stream.start();
    await turn();
    assert.equal(stream.getBook("1")?.minOrderSize, 5);
    q.push(delta(1100, 0.45, 50));
    await turn();
    assert.equal(stream.getBook("1")?.bestBid, 0.45);
    resolveSlow(snapshot("2"));
    await start;
  } finally {
    await stream.stop();
  }
});
