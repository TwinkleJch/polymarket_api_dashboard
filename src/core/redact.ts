/**
 * 脱敏 —— 最后一道防线。
 *
 * 私钥进日志这件事的可怕之处在于「发生了但没人知道」：它在日志文件里躺着，
 * 被一起 commit、被贴进 issue、被备份到别处，而当事人全程无感。
 * 所以这里不依赖「记得别打日志」这种自觉，而是在序列化层直接把值换掉。
 *
 * 两类处理：
 *   1. 按 key 名字判断 —— 名字里含 secret/private/key/passphrase 等，值一律替换。
 *   2. 按值的形状判断 —— 即使 key 名字无害（比如 { data: "0xabc..." }），
 *      形如 32 字节私钥的字符串也会被识别出来。
 */

/** 命中即整体替换的 key 名关键词（小写匹配）。 */
const SENSITIVE_KEY_PATTERNS: readonly string[] = [
  'privatekey',
  'private_key',
  'secret',
  'passphrase',
  'password',
  'apikey',
  'api_key',
  'mnemonic',
  'seed',
  'signature',
  'authorization',
  'cookie',
  'token',
];

/** 这些 key 名属于「看起来敏感但其实无害」，放行。 */
const KEY_ALLOWLIST: readonly string[] = [
  'tokenid',
  'token_id',
  'assettokenid',
  'conditionid',
  'orderid',
  'eventid',
  'transactionhash',
  'pseudonym',
];

const MASK = '[REDACTED]';

/** 展示时保留头尾各若干位，方便核对「是不是这把」，但不泄露完整值。 */
function partial(value: string, head = 6, tail = 4): string {
  if (value.length <= head + tail) return MASK;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function isSensitiveKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[-\s]/g, '');
  if (KEY_ALLOWLIST.some((a) => k === a || k.endsWith(a))) return false;
  return SENSITIVE_KEY_PATTERNS.some((p) => k.includes(p.replace(/[-\s]/g, '')));
}

/**
 * 判断字符串是否是 32 字节私钥形状（0x + 64 hex）。
 *
 * 这类值即使挂在一个名字无害的 key 下也是私钥，必须换掉。
 * 注意不把地址（0x + 40 hex）算进来 —— 地址是公开信息，
 * 日志里保留它反而有利于排查问题。
 */
export function looksLikePrivateKey(value: unknown): value is string {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value);
}

/** 判断是否是 EVM 地址。地址不算敏感，但展示时可选择缩短。 */
export function looksLikeAddress(value: unknown): value is string {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
}

/**
 * 深度脱敏一个值，返回可安全序列化的副本。
 *
 * - 不修改入参
 * - 处理循环引用
 * - 处理 Error（保留 message 与 stack，但 stack 里的私钥同样会被换掉）
 * - BigInt 转字符串（JSON.stringify 遇到 BigInt 会抛错）
 */
export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    // 值形状本身就是私钥
    if (looksLikePrivateKey(value)) return partial(value);
    return value;
  }

  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object') return value;

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
      ...(value.stack ? { stack: redactString(value.stack) } : {}),
    };
  }

  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((v) => redact(v, seen));
  }

  if (value instanceof Map) {
    return Object.fromEntries(
      [...value.entries()].map(([k, v]) => [String(k), redact(v, seen)]),
    );
  }

  if (value instanceof Set) {
    return [...value.values()].map((v) => redact(v, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(k)) {
      out[k] = typeof v === 'string' && v.length > 0 ? partial(v) : MASK;
    } else {
      out[k] = redact(v, seen);
    }
  }
  return out;
}

/** 在自由文本（错误信息、stack）里把私钥形状的子串换掉。 */
export function redactString(text: string): string {
  return text.replace(/0x[0-9a-fA-F]{64}/g, (m) => partial(m));
}
