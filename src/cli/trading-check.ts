import "../bootstrap/index.js";
import { resolve } from "node:path";
import { TradingEngine } from "../trading/engine.js";
import { OrderJournal } from "../trading/journal.js";
import { tradingConfigReloader } from "../trading/local-config.js";
import { redactString } from "../core/redact.js";

const journal = new OrderJournal(resolve(".local/order-journal.json"));
const engine = new TradingEngine(journal, () => {}, {
  watch: false,
  reloadConfig: tradingConfigReloader(resolve(".env.trading")),
});
try {
  await journal.load();
  const status = await engine.checkAccount();
  console.log(JSON.stringify(status, null, 2));
} catch (error) {
  let message = error instanceof Error ? error.message : "账户检查失败";
  for (const [key, value] of Object.entries(process.env))
    if (
      /PRIVATE_KEY|SECRET|PASSPHRASE|API_KEY/.test(key) &&
      value &&
      value.length > 3
    )
      message = message.split(value).join("[已隐藏]");
  console.error(redactString(message));
  process.exitCode = 1;
} finally {
  await engine.stop();
}
