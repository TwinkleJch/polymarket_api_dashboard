import "../bootstrap/index.js";
import { config } from "dotenv";
import { resolve } from "node:path";
import { TradingEngine } from "./engine.js";
import { OrderJournal } from "./journal.js";
import { TradingError } from "./domain.js";
import { redactString } from "../core/redact.js";

// 独立凭证文件只在交易子进程加载。
const watchWallet = process.env["POLYMARKET_WALLET_ADDRESS"]?.trim();
config({ path: resolve(".env.trading"), override: true });
const tradingWallet = process.env["POLYMARKET_WALLET_ADDRESS"]?.trim();
const journal = new OrderJournal(resolve(".local/order-journal.json"));
let startupError: string | undefined =
  watchWallet?.toLowerCase() !== tradingWallet?.toLowerCase()
    ? ".env 与 .env.trading 的钱包地址不一致，请使用同一个账户后重启服务"
    : undefined;
try {
  await journal.load();
} catch (error) {
  startupError = error instanceof Error ? error.message : "交易记录不可用";
}
const engine = new TradingEngine(journal, () => {
  process.send?.({ event: "account_changed" });
});
function safeError(value: string): string {
  let text = redactString(value);
  for (const [key, secret] of Object.entries(process.env)) {
    if (
      /PRIVATE_KEY|SECRET|PASSPHRASE|API_KEY/.test(key) &&
      secret &&
      secret.length > 3
    )
      text = text.split(secret).join("[已隐藏]");
  }
  return text.slice(0, 600);
}
process.on("message", (message: unknown) => {
  const msg = message as { id: string; method: string; payload: unknown };
  if (!msg || typeof msg.id !== "string" || typeof msg.method !== "string")
    return;
  void (async () => {
    try {
      if (startupError)
        throw new TradingError(startupError, "journal_unavailable", 503);
      const data = await engine.dispatch(msg.method, msg.payload);
      process.send?.({ id: msg.id, data });
    } catch (error) {
      process.send?.({
        id: msg.id,
        error: safeError(
          error instanceof Error ? error.message : "交易请求失败",
        ),
        code: error instanceof TradingError ? error.code : "trading_error",
        status: error instanceof TradingError ? error.status : 502,
      });
    }
  })();
});
process.on("disconnect", () => {
  void engine.stop().finally(() => process.exit(0));
});
