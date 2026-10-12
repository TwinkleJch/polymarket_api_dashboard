import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tradingConfigReloader } from "../src/trading/local-config.js";

test("本机密钥热重载只接收白名单字段，删除文件后恢复基线", async () => {
  const dir = await mkdtemp(join(tmpdir(), "poly-config-")),
    file = join(dir, ".env.trading");
  const env = {
    POLYMARKET_WALLET_ADDRESS: "0x" + "1".repeat(40),
    POLYMARKET_ENABLE_TRADING: "0",
  } as NodeJS.ProcessEnv;
  const reload = tradingConfigReloader(file, env);
  try {
    reload();
    assert.equal(env.POLYMARKET_SIGNER_PRIVATE_KEY, undefined);
    await writeFile(
      file,
      "POLYMARKET_SIGNER_PRIVATE_KEY=local-key\n" +
        "POLYMARKET_BUILDER_API_KEY=builder-key\n" +
        "POLYMARKET_BUILDER_SECRET=builder-secret\n" +
        "POLYMARKET_BUILDER_PASSPHRASE=builder-passphrase\n" +
        "POLYMARKET_ENABLE_TRADING=1\nHTTP_PROXY=http://untrusted.invalid\n",
    );
    reload();
    assert.equal(env.POLYMARKET_SIGNER_PRIVATE_KEY, "local-key");
    assert.equal(env.POLYMARKET_BUILDER_API_KEY, "builder-key");
    assert.equal(env.POLYMARKET_BUILDER_SECRET, "builder-secret");
    assert.equal(env.POLYMARKET_BUILDER_PASSPHRASE, "builder-passphrase");
    assert.equal(env.POLYMARKET_ENABLE_TRADING, "1");
    assert.equal(env.HTTP_PROXY, undefined);
    await rm(file);
    reload();
    assert.equal(env.POLYMARKET_SIGNER_PRIVATE_KEY, undefined);
    assert.equal(env.POLYMARKET_BUILDER_API_KEY, undefined);
    assert.equal(env.POLYMARKET_BUILDER_SECRET, undefined);
    assert.equal(env.POLYMARKET_BUILDER_PASSPHRASE, undefined);
    assert.equal(env.POLYMARKET_ENABLE_TRADING, "0");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("钱包不一致时整体拒绝配置，修正后可以直接连接", async () => {
  const dir = await mkdtemp(join(tmpdir(), "poly-config-")),
    file = join(dir, ".env.trading");
  const env = {
    POLYMARKET_WALLET_ADDRESS: "0x" + "a".repeat(40),
  } as NodeJS.ProcessEnv;
  const reload = tradingConfigReloader(file, env);
  try {
    await writeFile(
      file,
      "POLYMARKET_WALLET_ADDRESS=0x" +
        "b".repeat(40) +
        "\nPOLYMARKET_SIGNER_PRIVATE_KEY=bad-wallet-key\n",
    );
    assert.throws(reload, /不一致/);
    assert.equal(env.POLYMARKET_SIGNER_PRIVATE_KEY, undefined);
    await writeFile(
      file,
      "POLYMARKET_WALLET_ADDRESS=0x" +
        "A".repeat(40) +
        "\nPOLYMARKET_SIGNER_PRIVATE_KEY=correct-wallet-key\n",
    );
    reload();
    assert.equal(env.POLYMARKET_SIGNER_PRIVATE_KEY, "correct-wallet-key");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
