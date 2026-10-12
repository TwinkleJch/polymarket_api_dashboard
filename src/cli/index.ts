#!/usr/bin/env node
/**
 * CLI 入口。
 *
 * 用法： tsx src/cli/index.ts <命令> [参数]
 *
 * 交易命令需要本机配置订单签名器；旧版邮箱 Proxy Wallet 不要求 Session Key。 */

// ⚠️ 必须第一个导入：它负责在 Node 的 fetch 发生任何调用之前装好代理
// dispatcher。少了这行，在挂了代理的机器上所有网络请求都会以
// 「fetch failed / ENOTFOUND」告终，而且错误信息完全不提代理。
import '../bootstrap/index.js';

import { loadReadonlyConfig, requireWalletAddress, ConfigError, ENDPOINTS } from '../core/config.js';
import { logger, output, prettyJson, setLogLevel } from '../core/logger.js';
import { runGeoCheck } from '../core/geoblock.js';
import * as gamma from '../core/gamma.js';
import * as clob from '../core/clob.js';
import * as account from '../core/account.js';
import * as bridge from '../core/bridge.js';
import {
  table,
  truncate,
  formatPrice,
  formatPercent,
  formatCompact,
  formatMoney,
  formatSize,
  formatRelativeTime,
  formatTimeUntil,
  pnlColor,
  color,
  dim,
  bold,
  padEnd,
  padStart,
} from '../core/format.js';

const log = logger.child('cli');

// ------------------------------------------------------------------ 参数解析

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Map<string, string | boolean>;
}

/**
 * 极简参数解析。支持 `--flag`、`--flag=value`、`--flag value`、`-f`。
 * 没有引第三方库 —— 我们的需求就这么点，可控比通用重要。
 */
function parseArgs(argv: readonly string[]): ParsedArgs {
  const command = argv[0] ?? 'help';
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;

    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      if (eq !== -1) {
        flags.set(body.slice(0, eq), body.slice(eq + 1));
      } else {
        const next = argv[i + 1];
        // 下一个参数不是 flag 时当成值，否则视为布尔开关
        if (next !== undefined && !next.startsWith('-')) {
          flags.set(body, next);
          i++;
        } else {
          flags.set(body, true);
        }
      }
    } else if (arg.startsWith('-') && arg.length === 2) {
      flags.set(arg.slice(1), true);
    } else {
      positional.push(arg);
    }
  }

  return { command, positional, flags };
}

function flagNumber(flags: Map<string, string | boolean>, name: string): number | undefined {
  const value = flags.get(name);
  if (typeof value !== 'string') return undefined;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : undefined;
}

function flagString(flags: Map<string, string | boolean>, name: string): string | undefined {
  const value = flags.get(name);
  return typeof value === 'string' ? value : undefined;
}

function flagBool(flags: Map<string, string | boolean>, name: string): boolean {
  const value = flags.get(name);
  return value === true || value === 'true' || value === '1';
}

// ------------------------------------------------------------------ 命令实现

/** 帮助文本。 */
function cmdHelp(): void {
  output(`
${bold('polymarket-tool')} — Polymarket 市场浏览与交易工具

${bold('用法')}
  npm run <命令> -- [参数]
  或  npx tsx src/cli/index.ts <命令> [参数]

${bold('只读命令（无需任何密钥）')}
  ${color('markets', 'cyan')}                   列出热门事件与市场
      --limit N            数量，默认 20
      --tag <slug>         按分类过滤，如 politics / crypto / sports
      --tag-id <id>        按分类 id 过滤
      --sort <field>       排序：volume24hr|volume|liquidity|endDate，默认 volume24hr
      --asc                升序
      --all                包含已关闭的
      --tradeable          只显示可下单的
      --json               输出原始 JSON

  ${color('search', 'cyan')} <关键词>           搜索市场与事件
      --limit N            每类结果数量，默认 10

  ${color('tags', 'cyan')}                      列出所有分类
      --limit N            默认 100

  ${color('event', 'cyan')} <slug|id>           查看事件详情（含其下所有市场）
      --json               输出原始 JSON

  ${color('book', 'cyan')} <tokenId>            查看实时盘口
      --depth N            显示前 N 档，默认 10
      --watch              持续刷新（Ctrl-C 退出）
      --interval N         刷新间隔秒数，默认 2
      --json               输出原始 JSON

  ${color('price', 'cyan')} <tokenId>           查看价格、中间价、价差、tick size

  ${color('history', 'cyan')} <tokenId>         查看价格历史
      --interval <i>       1m|1w|1d|6h|1h|max，默认 1d
      --fidelity N         分辨率（分钟）

  ${color('trades', 'cyan')}                    全市场成交流水
      --limit N            默认 30
      --min <amount>       只看成交额大于该值的
      --market <id>        按市场过滤

  ${bold('账户命令（用你自己的地址，无需密钥）')}
  ${color('positions', 'cyan')}                 查看持仓
      --address <0x…>      指定地址，默认取 .env 里的 POLYMARKET_WALLET_ADDRESS
      --json               输出原始 JSON

  ${color('activity', 'cyan')}                  查看账户活动（成交/赎回等）
      --address <0x…>      同上
      --type <t>           TRADE|REDEEM|MERGE|SPLIT
      --limit N

  ${color('deposit', 'cyan')}                   申请入金地址并查看到账状态
      --address <0x…>      同上。不转账，只打印收款地址
      --json               输出原始 JSON

${bold('诊断命令')}
  ${color('check-env', 'cyan')}                 检查配置与连通性
  ${color('geo', 'cyan')}                       地区自检（确认能否下单）
  ${color('time', 'cyan')}                      对比本机时间与服务器时间
  ${color('selftest', 'cyan')}                  跑一遍只读链路自检

${bold('环境变量')}
  POLYMARKET_WALLET_ADDRESS   你的 Deposit Wallet 地址
  LOG_LEVEL                   debug|info|warn|error，默认 info
  POLYMARKET_GEOCHECK         设为 0 关闭启动时的地区自检
`);
}

/** 检查配置与连通性。 */
async function cmdCheckEnv(): Promise<void> {
  output(bold('配置检查'));
  output('');

  // --- 环境变量 ---
  let config;
  try {
    config = loadReadonlyConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      output(`${color('✗', 'red')} ${error.message}`);
      output(`  ${dim(error.hint)}`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  if (config.walletAddress === undefined) {
    output(`${color('!', 'yellow')} POLYMARKET_WALLET_ADDRESS 未设置`);
    output(`  ${dim('只读的市场浏览命令仍可用。账户命令（positions/activity）需要它。')}`);
  } else {
    output(`${color('✓', 'green')} 钱包地址：${config.walletAddress}`);
  }

  // 顺带检查一下交易相关的变量是否被填了 —— 填了但没启用会是个隐患
  const tradingRelated = [
    'POLYMARKET_SIGNER_PRIVATE_KEY',
    'POLYMARKET_BUILDER_API_KEY',
    'POLYMARKET_BUILDER_SECRET',
    'POLYMARKET_BUILDER_PASSPHRASE',
    'POLYMARKET_RELAYER_API_KEY',
    'POLYMARKET_RELAYER_ADDRESS',
  ].filter((k) => (process.env[k] ?? '') !== '');

  if (tradingRelated.length > 0) {
    output(
      `${color('i', 'cyan')} 检测到交易相关变量已配置：${tradingRelated.join(', ')}`,
    );
    output(`  ${dim('私钥与密钥只会从环境变量读取，不会出现在日志里。')}`);
  }

  // --- 网络连通性 ---
  output('');
  output(bold('服务连通性'));

  const checks: [string, () => Promise<unknown>][] = [
    ['Gamma (市场发现)', () => gamma.listMarkets({ limit: 1 })],
    ['CLOB (盘口/价格)', () => clob.checkHealth()],
    ['Data API (账户数据)', () => account.listTrades({ limit: 1 })],
  ];

  for (const [name, fn] of checks) {
    const start = Date.now();
    try {
      await fn();
      output(`${color('✓', 'green')} ${name} ${dim(`${Date.now() - start}ms`)}`);
    } catch (error) {
      output(`${color('✗', 'red')} ${name}`);
      output(`  ${dim(error instanceof Error ? error.message : String(error))}`);
      process.exitCode = 1;
    }
  }

  // --- 时钟偏移 ---
  output('');
  await cmdTime();
}

/** 对比本机时间与服务器时间。时间偏差会导致签名被拒。 */
async function cmdTime(): Promise<void> {
  try {
    const serverTime = await clob.getServerTime();
    const localTime = Math.floor(Date.now() / 1000);
    const drift = localTime - serverTime;

    output(bold('时钟'));
    output(`  本机：${new Date(localTime * 1000).toISOString()}`);
    output(`  服务端：${new Date(serverTime * 1000).toISOString()}`);

    if (Math.abs(drift) <= 5) {
      output(`  ${color('✓', 'green')} 偏移 ${drift}s，正常`);
    } else if (Math.abs(drift) <= 30) {
      output(
        `  ${color('!', 'yellow')} 偏移 ${drift}s，偏大。` +
          `签名含时间戳，偏移过大会被拒。建议同步系统时间。`,
      );
    } else {
      output(
        `  ${color('✗', 'red')} 偏移 ${drift}s，过大。` +
          `下单签名几乎必定失败，先同步系统时间。`,
      );
    }
  } catch (error) {
    output(`${color('✗', 'red')} 无法获取服务端时间：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 地区自检。 */
async function cmdGeo(): Promise<void> {
  const result = await runGeoCheck();
  // message 里已经自带 ✓/⚠️/⛔ 标记，所以这里不再叠一个图标
  output(result.message);
  output('');
  output(dim('原始 geoblock 响应（注意：这是前端信号，不是 API 交易能力的判据）：'));
  output(dim(prettyJson(result.status)));
}

/** 列出市场。 */
async function cmdMarkets(args: ParsedArgs): Promise<void> {
  const limit = flagNumber(args.flags, 'limit') ?? 20;
  const tagSlug = flagString(args.flags, 'tag');
  const tagId = flagString(args.flags, 'tag-id');
  const sort = (flagString(args.flags, 'sort') ?? 'volume24hr') as gamma.MarketSort;
  const ascending = flagBool(args.flags, 'asc');
  const activeOnly = !flagBool(args.flags, 'all');
  const tradeableOnly = flagBool(args.flags, 'tradeable');
  const asJson = flagBool(args.flags, 'json');

  const events = await gamma.listEvents({
    limit,
    order: sort,
    ascending,
    activeOnly,
    tradeableOnly,
    ...(tagSlug === undefined ? {} : { tagSlug }),
    ...(tagId === undefined ? {} : { tagId }),
  });

  if (asJson) {
    output(prettyJson(events));
    return;
  }

  if (events.length === 0) {
    output('没有找到匹配的事件。');
    return;
  }

  const rows: (string | number)[][] = [];

  for (const event of events) {
    const markets = event.markets ?? [];
    const eventVolume = Number(event.volume24hr ?? 0);

    if (markets.length === 0) {
      // 有些事件没有市场（还没部署），只显示标题
      rows.push([
        truncate(event.title, 52),
        '—',
        '—',
        formatCompact(eventVolume),
        event.endDate ? formatTimeUntil(event.endDate) : '—',
      ]);
      continue;
    }

    // 一个事件下的多个市场各自一行，标题只在该事件第一行显示，
    // 这样既能省空间又能看出归属关系
    markets.slice(0, 4).forEach((market, index) => {
      const tokens = gamma.getOutcomeTokens(market);
      const priceText = tokens
        .filter((t) => t.outcome.toLowerCase() === 'yes' || t.outcome.toLowerCase() === 'no')
        .map((t) => `${t.outcome} ${formatPrice(t.price ?? market.lastTradePrice ?? undefined)}`)
        .join(' / ');

      const label =
        markets.length > 1
          ? `${truncate(market.groupItemTitle ?? market.question, 44)}`
          : truncate(event.title, 52);

      rows.push([
        index === 0 ? truncate(event.title, 52) : '',
        label,
        priceText || formatPrice(market.lastTradePrice ?? undefined),
        formatCompact(Number(market.volume24hr ?? market.volumeNum ?? 0)),
        market.endDate ? formatTimeUntil(market.endDate) : '—',
      ]);
    });
  }

  output(
    table(['事件', '市场', '价格', '24h量', '结束'], rows, {
      align: ['left', 'left', 'left', 'right', 'right'],
    }),
  );
  output('');
  output(dim(`共 ${events.length} 个事件。用 --json 看原始数据，用 event <slug> 看单个事件详情。`));
}

/** 搜索。 */
async function cmdSearch(args: ParsedArgs): Promise<void> {
  const query = args.positional[0];
  if (query === undefined) {
    output(`${color('✗', 'red')} 用法：search <关键词>`);
    process.exitCode = 1;
    return;
  }

  const limit = flagNumber(args.flags, 'limit') ?? 10;
  const result = await gamma.search(query, { limitPerType: limit });

  if (flagBool(args.flags, 'json')) {
    output(prettyJson(result));
    return;
  }

  if (result.events.length === 0) {
    output(`没有找到与「${query}」相关的事件。`);
    return;
  }

  output(bold(`搜索结果：${query}`));
  output('');

  const rows = result.events.map((event) => {
    const marketCount = event.markets?.length ?? 0;
    return [
      truncate(event.title, 56),
      String(marketCount),
      formatCompact(Number(event.volume ?? 0)),
      event.endDate ? formatTimeUntil(event.endDate) : '—',
      event.slug,
    ];
  });

  output(
    table(['事件', '市场数', '总量', '结束', 'slug'], rows, {
      align: ['left', 'right', 'right', 'right', 'left'],
    }),
  );
}

/** 列出分类。 */
async function cmdTags(args: ParsedArgs): Promise<void> {
  const limit = flagNumber(args.flags, 'limit') ?? 100;
  const tags = await gamma.listTags({ limit });

  if (flagBool(args.flags, 'json')) {
    output(prettyJson(tags));
    return;
  }

  const rows = tags.map((tag) => [tag.label, tag.slug, tag.id]);
  output(table(['分类', 'slug', 'id'], rows));
}

/** 事件详情。 */
async function cmdEvent(args: ParsedArgs): Promise<void> {
  const identifier = args.positional[0];
  if (identifier === undefined) {
    output(`${color('✗', 'red')} 用法：event <slug|id>`);
    process.exitCode = 1;
    return;
  }

  const event = /^\d+$/.test(identifier)
    ? await gamma.getEventById(identifier)
    : await gamma.getEventBySlug(identifier);

  if (flagBool(args.flags, 'json')) {
    output(prettyJson(event));
    return;
  }

  output(bold(event.title));
  output(dim(`slug: ${event.slug}  id: ${event.id}`));
  output('');
  output(`总量 ${formatCompact(Number(event.volume ?? 0))}   24h ${formatCompact(event.volume24hr ?? 0)}   流动性 ${formatCompact(Number(event.liquidity ?? 0))}`);
  output(`结束 ${formatTimeUntil(event.endDate)}   ${event.closed === true ? color('已关闭', 'red') : color('进行中', 'green')}`);
  if (event.negRisk === true || event.enableNegRisk === true) {
    output(color('负风险市场（签名用不同合约地址）', 'yellow'));
  }
  if (event.tags && event.tags.length > 0) {
    output(dim(`分类：${event.tags.map((t) => t.label).join(' / ')}`));
  }
  if (event.description) {
    output('');
    output(truncate(event.description.replace(/\s+/g, ' '), 400));
  }
  output('');

  const markets = event.markets ?? [];
  output(bold(`市场（${markets.length}）`));
  output('');

  const rows = markets.map((market) => {
    const tokens = gamma.getOutcomeTokens(market);
    const prices = tokens.map((t) => `${t.outcome}:${formatPrice(t.price ?? undefined)}`).join(' ');
    return [
      truncate(market.groupItemTitle ?? market.question, 40),
      prices,
      formatCompact(market.volumeNum ?? Number(market.volume ?? 0)),
      market.orderPriceMinTickSize === undefined || market.orderPriceMinTickSize === null
        ? '—'
        : String(market.orderPriceMinTickSize),
      market.orderMinSize === undefined || market.orderMinSize === null
        ? '—'
        : String(market.orderMinSize),
      market.conditionId.slice(0, 12),
    ];
  });

  output(
    table(['市场', '价格', '总量', 'tick', '最小量', 'conditionId'], rows, {
      align: ['left', 'left', 'right', 'right', 'right', 'left'],
    }),
  );

  // tokenId 太长，单独列出来，方便复制去查盘口
  output('');
  output(bold('tokenId（用于 book / price / history 命令）'));
  for (const market of markets) {
    for (const token of gamma.getOutcomeTokens(market)) {
      output(`  ${padEnd(token.outcome, 18)} ${dim(token.tokenId)}`);
    }
  }
}

/** 盘口。 */
async function cmdBook(args: ParsedArgs): Promise<void> {
  const tokenId = args.positional[0];
  if (tokenId === undefined) {
    output(`${color('✗', 'red')} 用法：book <tokenId>`);
    output(dim('  tokenId 可以从 `event <slug>` 的输出里复制。'));
    process.exitCode = 1;
    return;
  }

  const depth = flagNumber(args.flags, 'depth') ?? 10;
  const asJson = flagBool(args.flags, 'json');
  const watch = flagBool(args.flags, 'watch');
  const interval = (flagNumber(args.flags, 'interval') ?? 2) * 1000;

  const render = async (): Promise<void> => {
    const book = await clob.getOrderBook(tokenId);

    if (asJson) {
      output(prettyJson(book));
      return;
    }

    const lines: string[] = [];
    lines.push(bold(`盘口 ${truncate(tokenId, 24)}`));
    lines.push('');
    lines.push(
      `买一 ${color(formatPrice(book.bestBid), 'green')}   ` +
        `卖一 ${color(formatPrice(book.bestAsk), 'red')}   ` +
        `中间 ${formatPrice(book.midpoint)}   ` +
        `价差 ${book.spread === undefined ? '—' : formatPrice(book.spread)}`,
    );
    lines.push(
      dim(
        `tick ${book.tickSize ?? '—'}   最小量 ${book.minOrderSize ?? '—'}   ` +
          `${book.negRisk ? '负风险' : '普通'}   最新成交 ${formatPrice(book.lastTradePrice)}`,
      ),
    );
    lines.push('');

    // 左边卖盘倒序（最贵在上，最便宜贴着中间），右边买盘，经典盘口布局
    const rows: string[] = [];
    const asks = book.asks.slice(0, depth).reverse();
    const bids = book.bids.slice(0, depth);

    const maxRows = Math.max(asks.length, bids.length);
    for (let i = 0; i < maxRows; i++) {
      const ask = asks[i];
      const bid = bids[i];
      const left = ask ? `${color(formatPrice(ask.price), 'red')}  ${formatSize(ask.size)}` : '';
      const right = bid ? `${formatSize(bid.size)}  ${color(formatPrice(bid.price), 'green')}` : '';

      // 用中点把两侧连起来，视觉上像一条盘口
      rows.push(
        `${padStart(left, 24)}   ${dim('│')}   ${padEnd(right, 24)}`,
      );
    }

    lines.push(
      `${padStart(dim('卖盘 价格/量'), 24)}   ${dim('│')}   ${padEnd(dim('量/价格 买盘'), 24)}`,
    );
    lines.push(dim(`${'─'.repeat(24)}   ┼   ${'─'.repeat(24)}`));
    lines.push(...rows);

    if (watch) {
      // watch 模式清屏重绘，避免刷屏
      process.stdout.write('\x1b[2J\x1b[H');
    }
    output(lines.join('\n'));
  };

  await render();

  if (watch) {
    // 简单的轮询实现。后续接 WS 之后这里会换成推送 —— 轮询只是在
    // 没有 WS 的过渡期用，注意它受限流约束：/book 是 1500 req/10s。
    output('');
    output(dim(`每 ${interval / 1000}s 刷新，Ctrl-C 退出`));
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, interval));
      try {
        await render();
      } catch (error) {
        logger.warn('刷新失败:', error);
      }
    }
  }
}

/** 价格概览。 */
async function cmdPrice(args: ParsedArgs): Promise<void> {
  const tokenId = args.positional[0];
  if (tokenId === undefined) {
    output(`${color('✗', 'red')} 用法：price <tokenId>`);
    process.exitCode = 1;
    return;
  }

  const [book, tickSize, negRisk] = await Promise.all([
    clob.getOrderBook(tokenId),
    clob.getTickSize(tokenId).catch(() => undefined),
    clob.getNegRisk(tokenId).catch(() => undefined),
  ]);

  if (flagBool(args.flags, 'json')) {
    output(prettyJson({ ...book, tickSizeFromEndpoint: tickSize, negRiskFromEndpoint: negRisk }));
    return;
  }

  output(bold('价格概览'));
  output(`  tokenId   ${dim(tokenId)}`);
  output(`  买一      ${color(formatPrice(book.bestBid), 'green')}  (${formatPercent(book.bestBid)})`);
  output(`  卖一      ${color(formatPrice(book.bestAsk), 'red')}  (${formatPercent(book.bestAsk)})`);
  output(`  中间价    ${formatPrice(book.midpoint)}  (${formatPercent(book.midpoint)})`);
  output(`  价差      ${formatPrice(book.spread)}`);
  output(`  最新成交  ${formatPrice(book.lastTradePrice)}`);
  output('');
  output(dim('下单约束'));
  output(`  tick size      ${tickSize ?? book.tickSize ?? '—'}`);
  output(`  最小下单量     ${book.minOrderSize ?? '—'} 股`);
  output(`  负风险         ${negRisk === true || book.negRisk ? color('是', 'yellow') : '否'}`);
  output(`  盘口档位       买 ${book.bids.length} / 卖 ${book.asks.length}`);
  output('');
  output(dim('提示：下单价必须是 tick size 的整数倍，否则会被拒单。'));
}

/** 价格历史。 */
async function cmdHistory(args: ParsedArgs): Promise<void> {
  const tokenId = args.positional[0];
  if (tokenId === undefined) {
    output(`${color('✗', 'red')} 用法：history <tokenId>`);
    process.exitCode = 1;
    return;
  }

  const interval = (flagString(args.flags, 'interval') ?? '1d') as clob.PriceInterval;
  const fidelity = flagNumber(args.flags, 'fidelity');
  const points = await clob.getPriceHistory(tokenId, {
    interval,
    ...(fidelity === undefined ? {} : { fidelity }),
  });

  if (flagBool(args.flags, 'json')) {
    output(prettyJson(points));
    return;
  }

  if (points.length === 0) {
    output('没有价格历史数据。');
    return;
  }

  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) {
    output('没有价格历史数据。');
    return;
  }

  const prices = points.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const change = last.price - first.price;

  output(bold(`价格历史（${interval}，${points.length} 个点）`));
  output('');
  output(`  区间    ${formatPrice(min)} — ${formatPrice(max)}`);
  output(`  首尾    ${formatPrice(first.price)} → ${formatPrice(last.price)}`);
  output(`  变动    ${pnlColor(change * 100)}¢`);
  output('');

  // 用方块画一个极简走势图。不用图表库，终端里 ASCII 反而更直观。
  const height = 12;
  const width = Math.min(80, points.length);
  const step = points.length / width;

  const sampled: number[] = [];
  for (let i = 0; i < width; i++) {
    const point = points[Math.floor(i * step)];
    if (point !== undefined) sampled.push(point.price);
  }

  const range = max - min || 1;
  const grid: string[][] = Array.from({ length: height }, () => Array<string>(width).fill(' '));

  sampled.forEach((price, x) => {
    const y = Math.round((1 - (price - min) / range) * (height - 1));
    const row = grid[y];
    if (row !== undefined && row[x] !== undefined) row[x] = '█';
  });

  for (let y = 0; y < height; y++) {
    const priceAtRow = max - (range * y) / (height - 1);
    const label = formatPrice(priceAtRow);
    const line = (grid[y] ?? []).join('');
    output(`  ${padStart(label, 7)} ${color(line, 'cyan')}`);
  }

  output(`  ${' '.repeat(8)}${dim('─'.repeat(width))}`);
  output(`  ${' '.repeat(9)}${dim(formatRelativeTime(first.timestamp))}${' '.repeat(Math.max(1, width - 22))}${dim('now')}`);
}

/** 全市场成交流水。 */
async function cmdTrades(args: ParsedArgs): Promise<void> {
  const limit = flagNumber(args.flags, 'limit') ?? 30;
  const min = flagNumber(args.flags, 'min');
  const market = flagString(args.flags, 'market');

  const page = await account.listTrades({
    limit,
    ...(min === undefined ? {} : { filterAmount: min }),
    ...(market === undefined ? {} : { market }),
  });

  if (flagBool(args.flags, 'json')) {
    output(prettyJson(page));
    return;
  }

  if (page.data.length === 0) {
    output('没有成交记录。');
    return;
  }

  const rows = page.data.map((trade) => [
    formatRelativeTime(trade.timestamp),
    trade.side === 'BUY' ? color('买入', 'green') : color('卖出', 'red'),
    truncate(trade.title ?? trade.slug ?? '—', 44),
    trade.outcome ?? '—',
    formatPrice(trade.price),
    formatSize(trade.size),
    formatMoney(trade.size * trade.price),
  ]);

  output(
    table(['时间', '方向', '市场', '结果', '价格', '数量', '金额'], rows, {
      align: ['right', 'left', 'left', 'left', 'right', 'right', 'right'],
    }),
  );
}

/** 持仓。 */
async function cmdPositions(args: ParsedArgs): Promise<void> {
  const config = loadReadonlyConfig();
  const address =
    flagString(args.flags, 'address') ?? (config.walletAddress ?? requireWalletAddress(config));

  const positions = await account.fetchAllPositions({ user: address });

  if (flagBool(args.flags, 'json')) {
    output(prettyJson(positions));
    return;
  }

  if (positions.length === 0) {
    output(`地址 ${address} 没有持仓。`);
    return;
  }

  output(bold(`持仓 — ${address}`));
  output('');

  const rows = positions.map((p) => [
    p.redeemable ? color('可赎回', 'yellow') : '',
    truncate(p.title, 42),
    p.outcome,
    formatSize(p.size),
    formatPrice(p.avgPrice),
    formatPrice(p.currentPrice),
    formatMoney(p.currentValue),
    pnlColor(p.totalPnl),
  ]);

  output(
    table(['', '市场', '结果', '数量', '成本', '现价', '市值', '盈亏'], rows, {
      align: ['left', 'left', 'left', 'right', 'right', 'right', 'right', 'right'],
    }),
  );

  const summary = account.summarizePnl(positions);
  output('');
  output(
    `市值 ${bold(formatMoney(summary.currentValue))}   ` +
      `成本 ${formatMoney(summary.totalCost)}   ` +
      `未实现 ${pnlColor(summary.unrealizedPnl)}   ` +
      `已实现 ${pnlColor(summary.realizedPnl)}   ` +
      `合计 ${pnlColor(summary.totalPnl)}`,
  );

  const redeemable = positions.filter((p) => p.redeemable);
  if (redeemable.length > 0) {
    output('');
    output(
      color(
        `有 ${redeemable.length} 个持仓已可赎回（市场已结算，需要手动 redeem 才能拿回 USDC）`,
        'yellow',
      ),
    );
  }
}

/** 账户活动。 */
async function cmdActivity(args: ParsedArgs): Promise<void> {
  const config = loadReadonlyConfig();
  const address =
    flagString(args.flags, 'address') ?? (config.walletAddress ?? requireWalletAddress(config));
  const limit = flagNumber(args.flags, 'limit') ?? 50;
  const type = flagString(args.flags, 'type') as account.ActivityType | undefined;

  const page = await account.listActivity({
    user: address,
    limit,
    ...(type === undefined ? {} : { type }),
  });

  if (flagBool(args.flags, 'json')) {
    output(prettyJson(page));
    return;
  }

  if (page.data.length === 0) {
    output('没有活动记录。');
    return;
  }

  const rows = page.data.map((activity) => {
    const typeLabel = (() => {
      switch (activity.type) {
        case 'TRADE':
          return activity.side === 'BUY' ? color('买入', 'green') : color('卖出', 'red');
        case 'REDEEM':
          return color('赎回', 'cyan');
        case 'MERGE':
          return color('合并', 'blue');
        case 'SPLIT':
          return color('拆分', 'blue');
        case 'YIELD':
          return dim('收益');
        default:
          return activity.type;
      }
    })();

    return [
      formatRelativeTime(activity.timestamp),
      typeLabel,
      truncate(activity.title ?? '—', 44),
      activity.outcome ?? '—',
      formatPrice(activity.price),
      formatSize(activity.size),
      formatMoney(activity.usdcSize),
    ];
  });

  output(table(['时间', '类型', '市场', '结果', '价格', '数量', '金额'], rows, {
    align: ['right', 'left', 'left', 'left', 'right', 'right', 'right'],
  }));
}

/** 入金地址。公开 Bridge 接口，不签名、不转账。 */
async function cmdDeposit(args: ParsedArgs): Promise<void> {
  const config = loadReadonlyConfig();
  const address =
    flagString(args.flags, 'address') ?? (config.walletAddress ?? requireWalletAddress(config));

  const overview = await bridge.getDepositOverview(address);

  if (flagBool(args.flags, 'json')) {
    output(prettyJson(overview));
    return;
  }

  output(bold(`入金地址 — ${address}`));
  output(dim('转到下面的收款地址，不是转到你的钱包地址。转错币种或地址类型可能无法找回。'));
  output('');
  output(`  EVM      ${overview.addresses.evm}`);
  output(dim('           Ethereum / Polygon / Arbitrum / Base / BNB / Optimism'));
  output(`  Solana   ${overview.addresses.svm}`);
  output(`  Tron     ${overview.addresses.tron}`);
  output(`  Bitcoin  ${overview.addresses.btc}`);
  output('');

  const chains = new Map<string, number>();
  for (const asset of overview.assets) {
    const current = chains.get(asset.chainName);
    chains.set(
      asset.chainName,
      current === undefined ? asset.minCheckoutUsd : Math.min(current, asset.minCheckoutUsd),
    );
  }
  output(bold(`可充值 ${chains.size} 条链`));
  output(
    [...chains]
      .map(([name, min]) => `${name} $${min}`)
      .join(dim(' · ')),
  );
  output('');

  if (overview.transactions.length === 0) {
    output(dim('这四组收款地址上还没有入金记录。'));
    return;
  }

  const assetOf = (chainId: string, tokenAddress: string) =>
    overview.assets.find(
      (asset) => asset.chainId === chainId && asset.token.address === tokenAddress,
    );
  const amountText = (item: (typeof overview.transactions)[number]): string => {
    const asset = assetOf(item.fromChainId, item.fromTokenAddress);
    const decimals = asset?.token.decimals ?? 6;
    const raw = BigInt(item.fromAmountBaseUnit);
    const scale = 10n ** BigInt(decimals);
    const whole = raw / scale;
    const fraction = (raw % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
    const quantity = fraction === '' ? whole.toString() : `${whole}.${fraction}`;
    return `${quantity} ${asset?.token.symbol ?? ''}`.trim();
  };
  const rows = overview.transactions.map((item) => [
    item.createdTimeMs === undefined ? '—' : formatRelativeTime(Math.floor(item.createdTimeMs / 1000)),
    assetOf(item.fromChainId, item.fromTokenAddress)?.chainName ?? item.fromChainId,
    amountText(item),
    item.status,
  ]);
  output(table(['时间', '来源链', '数量', '状态'], rows));
}

/** 只读链路自检：把所有只读能力跑一遍。 */
async function cmdSelftest(): Promise<void> {
  output(bold('只读链路自检'));
  output('');

  const config = loadReadonlyConfig();
  const steps: [string, () => Promise<string>][] = [
    [
      '获取热门事件',
      async () => {
        const events = await gamma.listEvents({ limit: 3 });
        return `${events.length} 个事件`;
      },
    ],
    [
      '解析 outcome 与 tokenId',
      async () => {
        const events = await gamma.listEvents({ limit: 5, tradeableOnly: true });
        for (const event of events) {
          for (const market of event.markets ?? []) {
            const tokens = gamma.getOutcomeTokens(market);
            if (tokens.length >= 2 && tokens[0]?.tokenId.startsWith('0') === false) {
              return `${tokens.length} 个 outcome，tokenId 解析正常`;
            }
          }
        }
        throw new Error('没有找到可解析的市场');
      },
    ],
    [
      '搜索',
      async () => {
        const result = await gamma.search('trump', { limitPerType: 1 });
        return `${result.events.length} 个结果`;
      },
    ],
    [
      '取盘口',
      async () => {
        const markets = await gamma.listMarkets({ limit: 5, tradeableOnly: true });
        for (const market of markets) {
          const yes = gamma.yesTokenId(market);
          if (yes === undefined) continue;
          const book = await clob.getOrderBook(yes);
          if (book.bids.length + book.asks.length > 0) {
            return `买 ${book.bids.length} / 卖 ${book.asks.length} 档，中间价 ${formatPrice(book.midpoint)}`;
          }
        }
        throw new Error('所有候选市场盘口都为空');
      },
    ],
    [
      '取价格历史',
      async () => {
        const markets = await gamma.listMarkets({ limit: 5, tradeableOnly: true });
        for (const market of markets) {
          const yes = gamma.yesTokenId(market);
          if (yes === undefined) continue;
          const history = await clob.getPriceHistory(yes, { interval: '1d' });
          if (history.length > 0) return `${history.length} 个价格点`;
        }
        throw new Error('没有价格历史');
      },
    ],
    [
      '取全市场成交',
      async () => {
        const page = await account.listTrades({ limit: 5 });
        return `${page.data.length} 笔成交`;
      },
    ],
  ];

  if (config.walletAddress !== undefined) {
    steps.push(
      [
        '查持仓（你自己的地址）',
        async () => {
          const positions = await account.listPositions({
            user: config.walletAddress as string,
            limit: 5,
          });
          return `${positions.data.length} 个持仓`;
        },
      ],
      [
        '查账户活动',
        async () => {
          const page = await account.listActivity({
            user: config.walletAddress as string,
            limit: 5,
          });
          return `${page.data.length} 条活动`;
        },
      ],
    );
  }

  let failed = 0;
  for (const [name, fn] of steps) {
    const start = Date.now();
    try {
      const detail = await fn();
      output(`${color('✓', 'green')} ${name}  ${dim(`${Date.now() - start}ms`)}  ${dim(detail)}`);
    } catch (error) {
      failed++;
      output(`${color('✗', 'red')} ${name}`);
      output(`  ${color(error instanceof Error ? error.message : String(error), 'red')}`);
    }
  }

  output('');
  if (failed === 0) {
    output(color('全部通过。只读功能可用。', 'green'));
  } else {
    output(color(`${failed} 项失败。`, 'red'));
    process.exitCode = 1;
  }
}

// ------------------------------------------------------------------ 分发

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);

  if (flagBool(args.flags, 'debug')) setLogLevel('debug');
  if (flagBool(args.flags, 'quiet')) setLogLevel('error');

  try {
    switch (args.command) {
      case 'help':
      case '--help':
      case '-h':
        cmdHelp();
        break;

      case 'markets':
        await cmdMarkets(args);
        break;

      case 'search':
        await cmdSearch(args);
        break;

      case 'tags':
        await cmdTags(args);
        break;

      case 'event':
        await cmdEvent(args);
        break;

      case 'book':
        await cmdBook(args);
        break;

      case 'price':
        await cmdPrice(args);
        break;

      case 'history':
        await cmdHistory(args);
        break;

      case 'trades':
        await cmdTrades(args);
        break;

      case 'positions':
        await cmdPositions(args);
        break;

      case 'activity':
        await cmdActivity(args);
        break;

      case 'deposit':
        await cmdDeposit(args);
        break;

      case 'check-env':
        await cmdCheckEnv();
        break;

      case 'geo':
        await cmdGeo();
        break;

      case 'time':
        await cmdTime();
        break;

      case 'selftest':
        await cmdSelftest();
        break;

      default:
        output(`${color('✗', 'red')} 未知命令：${args.command}`);
        output('');
        cmdHelp();
        process.exitCode = 1;
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      output(`${color('✗', 'red')} ${error.message}`);
      output('');
      output(error.hint);
      process.exitCode = 1;
      return;
    }
    log.error(error);
    process.exitCode = 1;
  }
}

await main();

// 让 TS 认为这是个模块而不是脚本，避免全局作用域污染
export {};
