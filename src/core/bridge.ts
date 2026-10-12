/**
 * Polymarket Bridge —— 入金地址与到账状态。
 *
 * 官网充值页会读 polymarket.com 的地区信号，日本 IP 下会被拦。
 * 入金本身不走那一页：POST https://bridge.polymarket.com/deposit
 * 只需要 Deposit Wallet 地址，不需要私钥、Session Key 或 API Key。
 * 2026-10-12 从日本 IP 实测返回了 evm / svm / tron / btc 四组地址。
 *
 * 这个模块只申请收款地址、列出可充的币、查询到账进度。
 * 它不签名、不广播交易。钱要由用户从自己的钱包转到返回的地址。
 *
 * 地址是按钱包固定的：同一个地址反复申请，返回同一组收款地址。
 */

import { ENDPOINTS, isAddressLike } from './config.js';
import { HttpError, requestJson } from './http.js';

/** 入金收款地址。按来源链类型分，不是按每条链一个。 */
export interface DepositAddresses {
  /** Ethereum、Polygon、Arbitrum、Base、BNB 等 EVM 链共用。 */
  evm: string;
  /** Solana。 */
  svm: string;
  /** Tron。 */
  tron: string;
  /** Bitcoin。 */
  btc: string;
}

export interface DepositAddressResult {
  address: DepositAddresses;
  note: string;
  /** 没带 X-Builder-Code 时会有 missing_builder_code。入金仍然成功。 */
  warnings: { code: string; message: string }[];
}

/** 一种可充值的资产。金额低于 minCheckoutUsd 不会被处理。 */
export interface SupportedAsset {
  chainId: string;
  chainName: string;
  token: {
    name: string;
    symbol: string;
    address: string;
    decimals: number;
  };
  /** 入金和出金共用的美元下限。 */
  minCheckoutUsd: number;
}

/** 到账进度。终态是 COMPLETED 和 FAILED。 */
export type DepositStatus =
  | 'DEPOSIT_DETECTED'
  | 'PROCESSING'
  | 'ORIGIN_TX_CONFIRMED'
  | 'SUBMITTED'
  | 'COMPLETED'
  | 'FAILED';

export interface BridgeTransaction {
  fromChainId: string;
  fromTokenAddress: string;
  /** 来源链上的数量，最小单位，不含小数点。 */
  fromAmountBaseUnit: string;
  toChainId: string;
  toTokenAddress: string;
  status: DepositStatus | string;
  /** 只有 COMPLETED 才有。 */
  txHash?: string | undefined;
  /** DEPOSIT_DETECTED 阶段没有。 */
  createdTimeMs?: number | undefined;
}

export interface DepositStatusPage {
  transactions: BridgeTransaction[];
  nextCursor: string | null;
}

interface RawDeposit {
  address?: Partial<DepositAddresses>;
  note?: string;
  warnings?: { code?: string; message?: string }[];
}

interface RawAssets {
  supportedAssets?: {
    chainId?: string;
    chainName?: string;
    token?: Partial<SupportedAsset['token']>;
    minCheckoutUsd?: number;
  }[];
}

interface RawStatus {
  transactions?: {
    fromChainId?: string;
    fromTokenAddress?: string;
    fromAmountBaseUnit?: string;
    toChainId?: string;
    toTokenAddress?: string;
    status?: string;
    txHash?: string;
    createdTimeMs?: number;
  }[];
  nextCursor?: string | null;
}

export class BridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeError';
  }
}

function fail(error: unknown, fallback: string): never {
  if (error instanceof HttpError) {
    let detail = '';
    try {
      const parsed = JSON.parse(error.body) as { error?: string };
      if (typeof parsed.error === 'string' && parsed.error !== '') detail = parsed.error;
    } catch {
      detail = error.body.slice(0, 180);
    }
    throw new BridgeError(detail === '' ? `${fallback}（${error.status}）` : `${fallback}：${detail}`);
  }
  throw new BridgeError(error instanceof Error ? error.message : fallback);
}

function requireAddress(value: string | undefined, label: string): string {
  if (value === undefined || value === '') throw new BridgeError(`Bridge 没有返回 ${label} 收款地址`);
  return value;
}

/**
 * 为一个 Polymarket 钱包申请入金地址。
 *
 * 返回的是 Bridge 的收款地址，不是用户自己的钱包。
 * 转错币种或转到不匹配的地址类型，资金可能无法找回。
 */
export async function createDepositAddresses(wallet: string): Promise<DepositAddressResult> {
  if (!isAddressLike(wallet)) throw new BridgeError('钱包地址不是合法的 EVM 地址');

  let raw: RawDeposit;
  try {
    raw = await requestJson<RawDeposit>(`${ENDPOINTS.bridge}/deposit`, {
      method: 'POST',
      body: { address: wallet },
    });
  } catch (error) {
    fail(error, '申请入金地址失败');
  }

  return {
    address: {
      evm: requireAddress(raw.address?.evm, 'EVM'),
      svm: requireAddress(raw.address?.svm, 'Solana'),
      tron: requireAddress(raw.address?.tron, 'Tron'),
      btc: requireAddress(raw.address?.btc, 'Bitcoin'),
    },
    note: raw.note ?? '',
    warnings: (raw.warnings ?? [])
      .filter((item) => typeof item.code === 'string')
      .map((item) => ({ code: item.code as string, message: item.message ?? '' })),
  };
}

/** 当前可充值的链和币，以及各自的最低金额。列表会变，所以每次现查。 */
export async function listSupportedAssets(): Promise<SupportedAsset[]> {
  let raw: RawAssets;
  try {
    raw = await requestJson<RawAssets>(`${ENDPOINTS.bridge}/supported-assets`);
  } catch (error) {
    fail(error, '读取可充值资产失败');
  }

  return (raw.supportedAssets ?? []).flatMap((item) => {
    const token = item.token;
    if (
      item.chainId === undefined ||
      item.chainName === undefined ||
      token?.symbol === undefined ||
      token.address === undefined ||
      token.decimals === undefined
    ) {
      return [];
    }
    return [
      {
        chainId: item.chainId,
        chainName: item.chainName,
        token: {
          name: token.name ?? token.symbol,
          symbol: token.symbol,
          address: token.address,
          decimals: token.decimals,
        },
        minCheckoutUsd: Number.isFinite(item.minCheckoutUsd) ? (item.minCheckoutUsd as number) : 0,
      },
    ];
  });
}

const ADDRESS_KINDS = ['evm', 'svm', 'tron', 'btc'] as const;

/**
 * 查某个收款地址上的入金进度。
 *
 * 参数必须是 createDepositAddresses 返回的地址，不是用户的 Polymarket 钱包。
 * 用钱包地址去查会得到空列表，而且不会报错。
 */
export async function getDepositStatus(
  bridgeAddress: string,
  options: { limit?: number; cursor?: string } = {},
): Promise<DepositStatusPage> {
  const address = bridgeAddress.trim();
  if (address.length < 20 || address.length > 128 || /[\s/?#]/.test(address)) {
    throw new BridgeError('收款地址格式无效');
  }

  const limit = options.limit ?? 20;
  let raw: RawStatus;
  try {
    raw = await requestJson<RawStatus>(`${ENDPOINTS.bridge}/status/${encodeURIComponent(address)}`, {
      query: {
        limit,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      },
    });
  } catch (error) {
    fail(error, '查询入金状态失败');
  }

  return {
    transactions: (raw.transactions ?? []).map((item) => ({
      fromChainId: item.fromChainId ?? '',
      fromTokenAddress: item.fromTokenAddress ?? '',
      fromAmountBaseUnit: item.fromAmountBaseUnit ?? '0',
      toChainId: item.toChainId ?? '',
      toTokenAddress: item.toTokenAddress ?? '',
      status: item.status ?? 'PROCESSING',
      txHash: item.txHash === undefined || item.txHash === '' ? undefined : item.txHash,
      createdTimeMs: item.createdTimeMs,
    })),
    nextCursor: raw.nextCursor ?? null,
  };
}

/** 入金面板一次要的全部数据：地址、可充资产、四组地址上的到账记录。 */
export async function getDepositOverview(wallet: string): Promise<{
  wallet: string;
  addresses: DepositAddresses;
  note: string;
  assets: SupportedAsset[];
  transactions: (BridgeTransaction & { bridgeAddress: string })[];
}> {
  const [created, assets] = await Promise.all([
    createDepositAddresses(wallet),
    listSupportedAssets(),
  ]);

  const pages = await Promise.all(
    ADDRESS_KINDS.map(async (kind) => {
      const bridgeAddress = created.address[kind];
      const page = await getDepositStatus(bridgeAddress, { limit: 20 });
      return page.transactions.map((transaction) => ({ ...transaction, bridgeAddress }));
    }),
  );

  return {
    wallet,
    addresses: created.address,
    note: created.note,
    assets,
    transactions: pages
      .flat()
      .sort((a, b) => (b.createdTimeMs ?? 0) - (a.createdTimeMs ?? 0)),
  };
}
