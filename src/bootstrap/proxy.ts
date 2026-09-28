/**
 * 代理引导 —— 必须在任何网络调用之前加载。
 *
 * 问题所在：Node 内置的 fetch（undici）**默认忽略 HTTPS_PROXY / HTTP_PROXY**。
 * 如果你机器上挂了 Clash / V2Ray 之类的本地代理，直接跑会得到：
 *
 *     TypeError: fetch failed
 *       cause: getaddrinfo ENOTFOUND clob.polymarket.com
 *
 * 而 curl 能通（curl 读代理环境变量），于是看起来像「SDK 坏了」。
 * 实际上只是请求没走代理，DNS 解析失败。这是排查成本很高的一类问题，
 * 因为错误信息完全不提代理。
 *
 * 三种解法，我们选最少意外的那种：
 *
 *   a) 命令行加 --use-env-proxy  （有效，但每次都得起手加，容易忘）
 *   b) 启动前设 NODE_USE_ENV_PROXY=1 （有效，但必须在进程启动前 —— 运行时设无效，
 *      Node 在启动时就把它读掉了）
 *   c) 代码里显式装一个 ProxyAgent dispatcher （本文档采用的方案）
 *
 * 选 c 的理由：不依赖使用者记得加参数，也不受「必须在启动前设」这条约束。
 * 代价是多一个 undici 依赖。
 *
 * 行为：
 *   - 进程已带 --use-env-proxy 时不再重复安装（避免两套机制打架）
 *   - 没有代理环境变量时什么都不做，直连
 *   - NO_PROXY 里的主机跳过代理
 */

import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';

let installed = false;

/** 目标主机是否在 NO_PROXY 白名单里。 */
function isNoProxy(hostname: string): boolean {
  const noProxy = process.env['NO_PROXY'] ?? process.env['no_proxy'];
  if (noProxy === undefined) return false;

  for (const entry of noProxy.split(',')) {
    const pattern = entry.trim();
    if (pattern === '') continue;
    if (pattern === '*') return true;
    // 去掉前导点，支持 .example.com 形式
    const clean = pattern.startsWith('.') ? pattern.slice(1) : pattern;
    if (hostname === clean || hostname.endsWith(`.${clean}`)) return true;
  }
  return false;
}

/** 判断是否配置了代理。 */
export function hasProxyConfigured(): boolean {
  return (
    (process.env['HTTPS_PROXY'] ?? process.env['https_proxy'] ?? '') !== '' ||
    (process.env['HTTP_PROXY'] ?? process.env['http_proxy'] ?? '') !== ''
  );
}

/** 当前生效的代理地址，用于日志展示（不含凭证时好看点）。 */
export function proxyDescription(): string | undefined {
  const raw =
    process.env['HTTPS_PROXY'] ??
    process.env['https_proxy'] ??
    process.env['HTTP_PROXY'] ??
    process.env['http_proxy'];
  if (raw === undefined || raw === '') return undefined;

  // 代理 URL 里可能带 user:pass，日志里不能原样打出来
  try {
    const url = new URL(raw);
    if (url.username !== '' || url.password !== '') {
      url.username = '***';
      url.password = '';
    }
    return url.toString();
  } catch {
    return '(格式异常的代理地址)';
  }
}

/**
 * 安装全局 proxy dispatcher。幂等，重复调用无副作用。
 *
 * 返回是否真的安装了（或本来就已经由别的方式配好了）。
 */
export function setupProxy(): boolean {
  if (installed) return true;

  // 已经通过 --use-env-proxy 或外部方式配好了，就别插手。
  // 检测方式：NODE_USE_ENV_PROXY 被设为 1 时 Node 内部已接管。
  if (process.env['NODE_USE_ENV_PROXY'] === '1') {
    installed = true;
    return true;
  }

  if (!hasProxyConfigured()) {
    // 没有代理配置 —— 直连。这是正常情况，不是错误。
    installed = true;
    return false;
  }

  // EnvHttpProxyAgent 会自己读 HTTPS_PROXY / HTTP_PROXY / NO_PROXY，
  // 并正确处理「代理不走代理的地址」这种情况。
  setGlobalDispatcher(new EnvHttpProxyAgent());
  installed = true;
  return true;
}

// 模块被导入时就立刻生效 —— 这个模块的唯一目的就是这个副作用，
// 所以调用方只要 `import './bootstrap/proxy.js'` 就行，不需要显式调用。
setupProxy();
