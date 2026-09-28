/**
 * 格式化辅助 —— CLI 输出用。
 *
 * 单独一个模块，因为网页端要复用其中一部分（数字格式、价格格式化），
 * 而颜色/ANSI 只在终端场景用。
 */

import { looksLikeAddress } from './redact.js';

const useColor = process.stdout.isTTY === true;

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
} as const;

export type ColorName = keyof Omit<typeof ANSI, 'reset'>;

export function color(text: string, name: ColorName): string {
  if (!useColor) return text;
  return `${ANSI[name]}${text}${ANSI.reset}`;
}

export function bold(text: string): string {
  return useColor ? `${ANSI.bold}${text}${ANSI.reset}` : text;
}

export function dim(text: string): string {
  return useColor ? `${ANSI.dim}${text}${ANSI.reset}` : text;
}

/** 按盈亏上色：正绿负红。 */
export function pnlColor(value: number): string {
  const text = formatSigned(value);
  if (value > 0) return color(text, 'green');
  if (value < 0) return color(text, 'red');
  return text;
}

/** 带符号的金额，例如 +12.34 / -5.00。 */
export function formatSigned(value: number, decimals = 2): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(decimals)}`;
}

/** 金额，两位小数，带千分位。 */
export function formatMoney(value: number, decimals = 2): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/**
 * 概率/价格 —— 概率类数字用 0.5¢ 精度更有信息量。
 *
 * 0.005 这样的小变动在预测市场里是有意义的，用两位小数会丢掉。
 */
export function formatPrice(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  if (value < 0.01) return value.toFixed(4);
  if (value < 0.1) return value.toFixed(3);
  return value.toFixed(3);
}

/** 把价格转成百分比表示，如 0.9765 → 97.7%。 */
export function formatPercent(value: number | undefined, decimals = 1): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(decimals)}%`;
}

/** 大数字缩写：1.2M / 345K。用于成交量、流动性。 */
export function formatCompact(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toFixed(0);
}

/** 份额数量，去掉无意义的尾随零。 */
export function formatSize(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return Number.parseFloat(value.toFixed(4)).toString();
}

/** 从 Unix 秒格式化成相对时间，如 "3h ago" / "in 2d"。 */
export function formatRelativeTime(unixSeconds: number): string {
  const now = Date.now() / 1000;
  const diff = now - unixSeconds;
  const abs = Math.abs(diff);
  const future = diff < 0;

  const units: [number, string][] = [
    [31_536_000, 'y'],
    [2_592_000, 'mo'],
    [604_800, 'w'],
    [86_400, 'd'],
    [3_600, 'h'],
    [60, 'm'],
  ];

  for (const [seconds, label] of units) {
    if (abs >= seconds) {
      const n = Math.floor(abs / seconds);
      return future ? `in ${n}${label}` : `${n}${label} ago`;
    }
  }
  return future ? 'soon' : 'just now';
}

/** 格式化成日期。容忍 null —— API 里可空字段常返回 null 而非 undefined。 */
export function formatDate(date: Date | string | number | null | undefined): string {
  if (date === undefined || date === null) return '—';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

/**
 * 距离结束还有多久，市场结束时间常用。
 *
 * 接受 null：Gamma 的 endDate 在实际响应里可能是 null（未定结束时间）。
 */
export function formatTimeUntil(date: Date | string | null | undefined): string {
  if (date === undefined || date === null) return '—';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '—';
  return formatRelativeTime(d.getTime() / 1000);
}

/**
 * 由于终点站为中文环境，截断中文标题要按「显示宽度」而不是字符数算，
 * 否则中英混排会错位。这里做简化处理：CJK 字符算 2 宽。
 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const isWide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x20000 && code <= 0x3fffd);
    width += isWide ? 2 : 1;
  }
  return width;
}

/** 按显示宽度截断，超出部分用省略号。 */
export function truncate(text: string, maxWidth: number): string {
  if (displayWidth(text) <= maxWidth) return text;
  let result = '';
  let width = 0;
  for (const char of text) {
    const w = displayWidth(char);
    if (width + w > maxWidth - 1) break;
    result += char;
    width += w;
  }
  return `${result}…`;
}

/** 按显示宽度右侧补齐空格。 */
export function padEnd(text: string, width: number): string {
  const pad = width - displayWidth(text);
  return pad > 0 ? text + ' '.repeat(pad) : text;
}

/** 按显示宽度左侧补齐空格。 */
export function padStart(text: string, width: number): string {
  const pad = width - displayWidth(text);
  return pad > 0 ? ' '.repeat(pad) + text : text;
}

/** 地址缩略显示：0x0EDa…Fd29。 */
export function shortAddress(address: string): string {
  if (!looksLikeAddress(address)) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * 画一个极简文本表格。
 *
 * 不引第三方表格库 —— 输出格式是我们完全可控的，多一个依赖不值得。
 * 注意所有宽度计算都走 displayWidth，中文列不会错位。
 */
export function table(
  headers: string[],
  rows: (string | number)[][],
  options: { align?: ('left' | 'right')[]; colorize?: (cell: string, row: number, col: number) => string } = {},
): string {
  const { align = [], colorize } = options;
  const stringRows = rows.map((row) => row.map((cell) => String(cell)));

  const widths = headers.map((header, col) => {
    let max = displayWidth(header);
    for (const row of stringRows) {
      const cell = row[col];
      if (cell !== undefined) max = Math.max(max, displayWidth(cell));
    }
    return max;
  });

  const renderRow = (cells: string[], colorizeRow: number): string =>
    cells
      .map((cell, col) => {
        const width = widths[col] ?? 0;
        const isRight = align[col] === 'right';
        const padded = isRight ? padStart(cell, width) : padEnd(cell, width);
        return colorize === undefined ? padded : colorize(padded, colorizeRow, col);
      })
      .join('  ')
      .trimEnd();

  const headerLine = renderRow(
    headers.map((h, i) => (align[i] === 'right' ? padStart(h, widths[i] ?? 0) : h)),
    -1,
  );
  const separator = widths.map((w) => '─'.repeat(w)).join('  ');

  const body = stringRows.map((row, i) => renderRow(row, i));

  return [bold(headerLine), dim(separator), ...body].join('\n');
}
