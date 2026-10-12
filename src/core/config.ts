/**
 * 配置加载 —— 所有密钥的唯一入口。
 *
 * 设计原则：
 *   1. 密钥只从环境变量读，绝不硬编码、绝不写进日志。
 *   2. 每个进程只加载自己需要的部分，只读进程根本不碰密钥。
 *   3. 缺失时给出明确指引，而不是等到某个 API 调用才炸。
 *
 * 注意：.env 的加载在 bootstrap 里完成。这里**刻意不** import 'dotenv/config' ——
 * 那样会绕过 bootstrap 的顺序保证（proxy dispatcher 必须比任何网络调用更早装好）。
 * 所有入口都必须先 import bootstrap，这是约定，由 README 和代码注释共同保证。
 */


/** 已知的 Polymarket 服务地址。 */
export const ENDPOINTS = {
  /** Gamma —— 市场/事件发现与元数据，公开无需认证。 */
  gamma: 'https://gamma-api.polymarket.com',
  /** CLOB —— 订单簿、价格、下单撤单。读公开数据无需认证。 */
  clob: 'https://clob.polymarket.com',
  /** CLOB 测试环境。 */
  clobStaging: 'https://clob-staging.polymarket.com',
  /** Data API —— 持仓、活动、成交记录，带游标分页与统一响应封装。 */
  data: 'https://data-api.polymarket.com',
  /** Relayer —— 代提交钱包交易，用户无需持有 POL 付 gas。 */
  relayer: 'https://relayer-v2.polymarket.com',
  /**
   * Bridge —— 入金地址与到账状态。公开接口，只需要钱包地址。
   * 官网充值页在日本 IP 下会被地区提示拦住，这个接口不受那一层影响。
   */
  bridge: 'https://bridge.polymarket.com',
  /** 地区自检端点。注意：在 polymarket.com 上，不在 API 域名。 */
  geoblock: 'https://polymarket.com/api/geoblock',
} as const;

/** WebSocket 端点。 */
export const WS_ENDPOINTS = {
  /** 市场流（公开）：订单簿、价格变动、成交价、tick size 变化。 */
  market: 'wss://ws-subscriptions-clob.polymarket.com/ws/market',
  /** 用户流（需认证）：自己账户的订单与成交更新。 */
  user: 'wss://ws-subscriptions-clob.polymarket.com/ws/user',
  /** 体育流（公开）：实时比分。心跳方向相反，服务端发 ping。 */
  sports: 'wss://sports-api.polymarket.com/ws',
  /** 实时数据服务：参考价格、评论、成交。 */
  liveData: 'wss://ws-live-data.polymarket.com',
} as const;

/** Polygon 主网 chain id。所有 EIP-712 签名域都用它。 */
export const POLYGON_CHAIN_ID = 137;

/** SDK 支持的签名类型，对应账户钱包的种类。 */
export const SIGNATURE_TYPE = {
  /** 直接由 EOA 发起链上操作，需 POL 付 gas，且需白名单。 */
  EOA: 0,
  /** 旧版智能钱包，通过 Magic Link / Google 登录创建。 */
  POLY_PROXY: 1,
  /** 旧版智能钱包，用 MetaMask / Rabby 等外部签名器创建。 */
  GNOSIS_SAFE: 2,
  /** 当前默认。2026-05-04 及之后部署的账户钱包。签名需 ERC-7739 包装。 */
  DEPOSIT_WALLET: 3,
} as const;

export type SignatureType = (typeof SIGNATURE_TYPE)[keyof typeof SIGNATURE_TYPE];

/** 只读运行所需的配置。不含任何密钥。 */
export interface ReadonlyConfig {
  walletAddress: string | undefined;
  geocheckEnabled: boolean;
}

/** 完整配置，含交易所需的密钥。只在真正下单的进程里加载。 */
export interface TradingConfig extends ReadonlyConfig {
  signerPrivateKey: string;
  builder: { apiKey: string; secret: string; passphrase: string } | undefined;
  relayer: { apiKey: string; address: string } | undefined;
  tradingEnabled: boolean;
}

export class ConfigError extends Error {
  constructor(
    message: string,
    /** 怎么修。打印错误时会一起显示。 */
    readonly hint: string,
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

function readFlag(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;
  return raw === '1' || raw.toLowerCase() === 'true';
}

function optional(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === undefined || raw === '' ? undefined : raw;
}

/**
 * 校验一个 EVM 地址。
 *
 * 只做形状检查，不做 checksum 校验 —— 用户从官网复制来的地址
 * 大小写不一定符合 EIP-55，强行校验只会造成无谓的失败。
 */
export function isAddressLike(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}

function requireAddress(name: string, value: string | undefined): string {
  if (value === undefined) {
    throw new ConfigError(
      `缺少环境变量 ${name}`,
      `复制 .env.example 为 .env，填入你的 Deposit Wallet 地址。\n` +
        `地址在 polymarket.com 右上角个人菜单里可以查到。`,
    );
  }
  if (!isAddressLike(value)) {
    throw new ConfigError(
      `${name} 不是合法的 EVM 地址：${value}`,
      `地址应为 0x 加 40 位十六进制字符。\n` +
        `注意别把「钱包地址」和「Relayer signer 地址」搞混，两者都能通过格式检查但用途不同。`,
    );
  }
  return value;
}

/** 加载只读配置。不需要任何密钥。 */
export function loadReadonlyConfig(): ReadonlyConfig {
  return {
    walletAddress: optional('POLYMARKET_WALLET_ADDRESS'),
    geocheckEnabled: readFlag('POLYMARKET_GEOCHECK', true),
  };
}

/**
 * 加载完整交易配置。会校验密钥存在性与形状。
 *
 * 注意：这里不做任何网络调用，纯本地校验，因此可以放心在启动时调用。
 */
export function loadTradingConfig(): TradingConfig {
  const base = loadReadonlyConfig();

  const signerPrivateKey = optional('POLYMARKET_SIGNER_PRIVATE_KEY');
  if (signerPrivateKey === undefined) {
    throw new ConfigError(
      '尚未配置订单签名器，请在本机 .env.trading 中配置后重试',
      '请在本机 .env.trading 中填写订单签名私钥，再点击检查并连接。\n' +
        'Deposit Wallet 可填写已授权的 Session Key；旧版邮箱 Proxy Wallet 应填写账户 signer。\n' +
        'Builder/Relayer API 凭证只能鉴权请求，不能替代订单签名器。',
    );
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(signerPrivateKey)) {
    throw new ConfigError(
      'POLYMARKET_SIGNER_PRIVATE_KEY 格式不对',
      '应为 0x 加 64 位十六进制字符（32 字节）。',
    );
  }

  const builderApiKey = optional('POLYMARKET_BUILDER_API_KEY');
  const builderSecret = optional('POLYMARKET_BUILDER_SECRET');
  const builderPassphrase = optional('POLYMARKET_BUILDER_PASSPHRASE');
  const builderProvided = [builderApiKey, builderSecret, builderPassphrase].filter(
    (v) => v !== undefined,
  ).length;
  if (builderProvided !== 0 && builderProvided !== 3) {
    throw new ConfigError(
      'Builder 凭证不完整',
      'POLYMARKET_BUILDER_API_KEY / SECRET / PASSPHRASE 必须同时提供或同时留空。\n' +
        '三样都在 polymarket.com -> Settings -> Builders 里。',
    );
  }

  const relayerApiKey = optional('POLYMARKET_RELAYER_API_KEY');
  const relayerAddress = optional('POLYMARKET_RELAYER_ADDRESS');
  if ((relayerApiKey === undefined) !== (relayerAddress === undefined)) {
    throw new ConfigError(
      'Relayer 凭证不完整',
      'POLYMARKET_RELAYER_API_KEY 和 POLYMARKET_RELAYER_ADDRESS 必须成对提供。',
    );
  }

  return {
    ...base,
    signerPrivateKey,
    builder:
      builderApiKey && builderSecret && builderPassphrase
        ? { apiKey: builderApiKey, secret: builderSecret, passphrase: builderPassphrase }
        : undefined,
    relayer:
      relayerApiKey && relayerAddress
        ? { apiKey: relayerApiKey, address: relayerAddress }
        : undefined,
    tradingEnabled: readFlag('POLYMARKET_ENABLE_TRADING', false),
  };
}

/** 断言配置里有钱包地址，否则抛错。用于必须知道「查谁」的命令。 */
export function requireWalletAddress(config: ReadonlyConfig): string {
  return requireAddress('POLYMARKET_WALLET_ADDRESS', config.walletAddress);
}
