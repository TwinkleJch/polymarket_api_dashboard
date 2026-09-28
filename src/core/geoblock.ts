/**
 * 地区状态检查。
 *
 * ⚠️ 重要认知修正 —— 这个模块最初的实现是错的，记下教训：
 *
 *   `GET https://polymarket.com/api/geoblock` 返回的 `blocked` 字段是
 *   **前端**用来决定「要不要显示地区提示」的信号。它**不代表 API 能不能下单**。
 *
 *   实测反证：从东京机房 IP 调用，这个端点返回 `blocked: true`，
 *   但同时 Gamma / CLOB / Data API 的所有只读请求全部正常。
 *
 *   → 所以：**绝不能用这个端点判断能否交易**。它的唯一正当用途是给用户
 *     一个「官网前端可能不可用」的提示，以及把出口 IP 记进日志便于排查。
 *
 * 地区限制在 API 层的真实机制是 **账户级的 `closedOnly` 状态**：
 *   - 端点：`/auth/ban-status/closed-only`（需认证，在 clob-openapi.yaml 里）
 *   - 受监管地区：能下单**平仓**，开新仓被拒
 *   - 这需要合法凭证才能查询，因此只能等到有 signer 之后才能验证
 *
 * 三个档位的实际含义（按 API 侧能力区分，不是按 geoblock 的返回值）：
 *   - OFAC 全面封锁（伊朗/叙利亚/古巴/朝鲜/克里米亚等）：前端和 API 都不可用
 *   - 受监管（美国/英国/法国/德国/新加坡等）：API 侧能用 closedOnly = 仅可平仓
 *   - 仅前端受限（日本/爱尔兰/马耳他/荷兰/韩国）：**API 侧不受限，可正常交易**
 *
 * 日本属于第三档。
 *
 * 另外记两个**无效的探测方式**，别再试：
 *   - `?country=XX` → 全部返回 blocked:true 且 ip:null，只回显参数
 *   - `?ip=X.X.X.X` → 同样只回显，返回的 country 永远是调用方自己的
 */

import { ENDPOINTS } from './config.js';
import { requestJson } from './http.js';
import { logger } from './logger.js';

const log = logger.child('geo');

export interface GeoStatus {
  /** ⚠️ 这是前端信号，不是 API 交易能力的判据。 */
  blocked: boolean;
  ip: string;
  /** ISO 3166-1 alpha-2 国家代码。 */
  country: string;
  /** 分区/州代码。 */
  region: string;
}

/** OFAC 全面封锁地区：前端和 API 都不可用。 */
const OFAC_BLOCKED_COUNTRIES = new Set(['IR', 'SY', 'CU', 'KP']);
const OFAC_BLOCKED_REGIONS = new Set(['UA-43', 'UA-14', 'UA-09']);

/**
 * API 侧「仅可平仓」（closedOnly）的地区。
 *
 * 这份名单会变，只用于**提示**。权威判断必须走 `/auth/ban-status/closed-only`
 * （需认证）或直接下单让服务端拒绝。
 */
const API_CLOSE_ONLY_COUNTRIES = new Set([
  'AU', 'BY', 'BE', 'BI', 'BR', 'CF', 'CD', 'ET', 'FR', 'DE', 'IQ', 'IT',
  'LB', 'LY', 'MM', 'NZ', 'NI', 'PL', 'RU', 'SG', 'SO', 'SK', 'SS', 'SD',
  'TW', 'TH', 'GB', 'US', 'UM', 'VE', 'YE', 'ZW',
]);

const RESTRICTED_CA_REGIONS = new Set(['CA-BC', 'CA-ON', 'CA-AB', 'CA-QC']);

/**
 * 仅供前端受限、API 不受限的地区。
 *
 * 这些地方的 geoblock 会返回 blocked=true（因为官网不给他们用），
 * 但 API 完全可以交易。**日本的部署就靠这个判断。**
 */
const FRONTEND_ONLY_COUNTRIES = new Set(['IE', 'JP', 'MT', 'NL', 'KR']);

export type GeoVerdict =
  /** API 侧可以正常开仓。 */
  | 'api_trading_allowed'
  /** API 侧仅可平仓。 */
  | 'api_close_only'
  /** 前端和 API 都不可用。 */
  | 'fully_blocked';

/**
 * 按**国家**判定——刻意不看 `blocked` 字段。
 *
 * 只看 blocked 会得出「日本不能交易」的错误结论，因为日本的前端确实被禁。
 * 我们的是 API 工具，所以要按 API 侧的实际能力判定。
 */
export function classifyGeo(status: GeoStatus): GeoVerdict {
  const { country, region } = status;

  if (OFAC_BLOCKED_COUNTRIES.has(country)) return 'fully_blocked';
  if (country === 'UA' && OFAC_BLOCKED_REGIONS.has(region)) return 'fully_blocked';
  if (country === 'CA' && RESTRICTED_CA_REGIONS.has(region)) return 'api_close_only';
  if (API_CLOSE_ONLY_COUNTRIES.has(country)) return 'api_close_only';

  return 'api_trading_allowed';
}

/** 查询出口 IP 的地区信息。 */
export async function checkGeo(): Promise<GeoStatus> {
  return requestJson<GeoStatus>(ENDPOINTS.geoblock, { timeoutMs: 10_000, maxRetries: 1 });
}

export interface GeoCheckResult {
  status: GeoStatus;
  verdict: GeoVerdict;
  /** 面向人的说明。 */
  message: string;
  /** 是否致命。 */
  fatal: boolean;
}

/**
 * 跑一次地区判定。
 *
 * 返回的 verdict 是按**国家**算出来的 API 侧能力，不是 geoblock 的 blocked 值。
 * 这两者不一致是**正常现象**（日本就是典型），所以消息里会显式解释。
 */
export async function runGeoCheck(): Promise<GeoCheckResult> {
  const status = await checkGeo();
  const verdict = classifyGeo(status);

  const where = `${status.country}${status.region ? `-${status.region}` : ''} (IP ${status.ip})`;

  switch (verdict) {
    case 'api_trading_allowed': {
      const isFrontendOnly = FRONTEND_ONLY_COUNTRIES.has(status.country);
      const note = isFrontendOnly
        ? `\n   该地区官网前端受限（geoblock 报 blocked=${status.blocked}），` +
          `但 **API 侧不受限**，下单正常。本工具走 API，不受前端限制影响。`
        : '';
      return {
        status,
        verdict,
        message: `✓ 地区可用：${where}${note}`,
        fatal: false,
      };
    }

    case 'api_close_only':
      return {
        status,
        verdict,
        message:
          `⚠️ 出口 IP 位于 ${where}，该地区 API 侧仅可平仓、不能开新仓。\n` +
          `   下单会被拒。如果本应部署在日本却看到这个，检查 VPN 落地位置。\n` +
          `   权威判定需要认证后查 /auth/ban-status/closed-only。`,
        fatal: false,
      };

    case 'fully_blocked':
      return {
        status,
        verdict,
        message:
          `⛔ 出口 IP 位于 ${where}，属 OFAC 全面封锁地区，前端和 API 均不可用，连平仓也不行。`,
        fatal: true,
      };
  }
}

/**
 * 启动时的软检查。
 *
 * 网络失败不阻塞 —— 只读功能在任何地区都能用，所以这里只记录。
 */
export async function warnIfGeoRestricted(): Promise<GeoCheckResult | undefined> {
  try {
    const result = await runGeoCheck();
    if (result.fatal) {
      log.error(result.message);
    } else if (result.verdict === 'api_close_only') {
      log.warn(result.message);
    } else {
      log.debug(result.message);
    }
    return result;
  } catch (error) {
    log.warn('地区检查失败（不影响只读功能）:', error);
    return undefined;
  }
}
