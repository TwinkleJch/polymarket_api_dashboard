import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { TradingError } from "./domain.js";

const keys = [
  "POLYMARKET_WALLET_ADDRESS",
  "POLYMARKET_SIGNER_PRIVATE_KEY",
  "POLYMARKET_BUILDER_API_KEY",
  "POLYMARKET_BUILDER_SECRET",
  "POLYMARKET_BUILDER_PASSPHRASE",
  "POLYMARKET_ENABLE_TRADING",
] as const;

/** 只重载交易所需字段；已连接的账户不调用此函数，避免切换签名身份。 */
export function tradingConfigReloader(
  file: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const baseline = Object.fromEntries(keys.map((key) => [key, env[key]]));
  return () => {
    let local: Record<string, string> = {};
    try {
      local = parse(readFileSync(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new TradingError(
          "无法读取 .env.trading，请检查本机文件权限",
          "config_unavailable",
          503,
        );
    }
    const wallet = (
      local.POLYMARKET_WALLET_ADDRESS ?? baseline.POLYMARKET_WALLET_ADDRESS
    )?.trim();
    if (
      wallet?.toLowerCase() !==
      baseline.POLYMARKET_WALLET_ADDRESS?.trim().toLowerCase()
    )
      throw new TradingError(
        ".env 与 .env.trading 的钱包地址不一致；请先修正 .env.trading。若要更换账户，需同时修改 .env 并重启服务。",
        "wallet_mismatch",
        409,
      );
    for (const key of keys) {
      const value = local[key] ?? baseline[key];
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  };
}
