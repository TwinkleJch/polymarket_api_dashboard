import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { TradingError } from "../trading/domain.js";

export class TradingBridge {
  private child?: ChildProcess;
  private pending = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  constructor(private readonly changed: () => void) {}
  private start() {
    if (this.child) return this.child;
    const child = fork(
      fileURLToPath(new URL("../trading/worker.ts", import.meta.url)),
      [],
      {
        execArgv: ["--import", "tsx"],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
      },
    );
    this.child = child;
    child.on("message", (value: unknown) => {
      const msg = value as {
        id?: string;
        data?: unknown;
        error?: string;
        code?: string;
        status?: number;
        event?: string;
      };
      if (msg.event === "account_changed") {
        this.changed();
        return;
      }
      const pending = msg.id ? this.pending.get(msg.id) : undefined;
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(msg.id!);
      if (msg.error)
        pending.reject(new TradingError(msg.error, msg.code, msg.status));
      else pending.resolve(msg.data);
    });
    const lost = () => {
      if (this.child === child) this.child = undefined;
      for (const item of this.pending.values()) {
        clearTimeout(item.timer);
        item.reject(
          new TradingError(
            "交易进程已退出；若正在提交订单，请先核对挂单和成交",
            "worker_stopped",
            503,
          ),
        );
      }
      this.pending.clear();
    };
    child.on("exit", lost);
    child.on("error", lost);
    return child;
  }
  request(method: string, payload?: unknown): Promise<unknown> {
    if (this.pending.size >= 30)
      return Promise.reject(
        new TradingError("交易请求过多，请稍后重试", "busy", 429),
      );
    const child = this.start();
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new TradingError(
            "交易请求超时；若已确认下单，请先核对结果，勿重复提交",
            "request_timeout",
            504,
          ),
        );
      }, 45_000);
      this.pending.set(id, { resolve, reject, timer });
      child.send({ id, method, payload }, (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new TradingError("交易进程不可用", "worker_unavailable", 503));
        }
      });
    });
  }
  close() {
    this.child?.disconnect();
  }
}
