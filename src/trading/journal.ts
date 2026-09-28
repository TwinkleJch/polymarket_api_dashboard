import { readFile, mkdir, open, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { TradingError } from "./domain.js";

interface Entry {
  state: "pending" | "finished" | "unknown";
  result?: unknown;
  at: number;
}

/** 提交前先落盘，进程中断后同一确认请求也不会再次提交。 */
export class OrderJournal {
  private entries: Record<string, Entry> = Object.create(null);
  constructor(private readonly file: string) {}
  async load(): Promise<void> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("invalid journal");
      for (const [id, value] of Object.entries(parsed)) {
        const entry = value as Partial<Entry> | null;
        if (
          !/^[0-9a-f-]{36}$/i.test(id) ||
          !entry ||
          typeof entry !== "object" ||
          !["pending", "finished", "unknown"].includes(entry.state ?? "") ||
          !Number.isFinite(entry.at) ||
          (entry.state === "finished" &&
            (!entry.result || typeof entry.result !== "object"))
        )
          throw new Error("invalid journal entry");
      }
      this.entries = Object.assign(Object.create(null), parsed) as Record<
        string,
        Entry
      >;
      for (const entry of Object.values(this.entries))
        if (entry.state === "pending") entry.state = "unknown";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new TradingError(
          "订单记录无法读取，交易已暂停，请保留记录并检查文件",
          "journal_unavailable",
          503,
        );
    }
  }
  get(id: string): unknown | undefined {
    const entry = this.entries[id];
    if (!entry) return undefined;
    if (entry.state !== "finished")
      throw new TradingError(
        "该订单结果仍不确定，请先核对挂单和成交；系统不会自动重复下单",
        "order_unknown",
        409,
      );
    return entry.result;
  }
  async reserve(id: string): Promise<void> {
    if (Object.keys(this.entries).length >= 100_000)
      throw new TradingError(
        "订单记录已达上限，请归档后继续",
        "journal_full",
        503,
      );
    if (Object.hasOwn(this.entries, id))
      throw new TradingError("此订单已进入提交记录，不能重复提交");
    this.entries[id] = { state: "pending", at: Date.now() };
    await this.save();
  }
  async finish(id: string, result: unknown): Promise<void> {
    this.entries[id] = { state: "finished", result, at: Date.now() };
    await this.save();
  }
  async unknown(id: string): Promise<void> {
    this.entries[id] = { state: "unknown", at: Date.now() };
    await this.save();
  }
  unresolved() {
    return Object.entries(this.entries)
      .filter(([, v]) => v.state !== "finished")
      .map(([id, v]) => ({ id, at: v.at }));
  }
  async acknowledge(id: string): Promise<void> {
    if (!this.entries[id] || this.entries[id]?.state === "finished")
      throw new TradingError("没有待核对的订单");
    await this.finish(id, {
      ok: false,
      code: "reviewed_unknown",
      message: "已人工核对；原确认请求永久关闭",
    });
  }
  private async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const file = await open(this.file + ".tmp", "w", 0o600);
    try {
      await file.writeFile(JSON.stringify(this.entries), "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(this.file + ".tmp", this.file);
  }
}
