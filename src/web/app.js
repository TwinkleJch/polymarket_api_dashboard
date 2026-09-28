/**
 * 前端控制台。
 *
 * 不用框架 —— 这个界面是「表格 + 一个盘口 + 一个折线图」，
 * 引 React/Vue 的构建链和运行时成本远超收益。原生 DOM 够用且没有构建步骤。
 *
 * 数据来源：
 *   - REST  /api/*        市场和账户的批量查询
 *   - WS    /ws/market    盘口实时推送（服务端已多路复用）
 *
 * 盘口是**按需订阅**的：只有打开某个市场详情时才订阅它的 token，
 * 避免一上来就把所有 token 都订阅了。
 */

// ───────────────────────────────────────────────────────────── 工具

const $ = (sel) => document.querySelector(sel);

const fmt = {
  /** 价格。预测市场里 0.005 是有意义的变动，所以精度按量级自适应。 */
  price(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    if (v === 0) return '0';
    if (v < 0.01) return v.toFixed(4);
    if (v < 0.1) return v.toFixed(3);
    return v.toFixed(3);
  },
  pct(v, d = 1) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    return (v * 100).toFixed(d) + '%';
  },
  money(v, d = 2) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  },
  signed(v, d = 2) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + v.toFixed(d);
  },
  compact(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return v.toFixed(0);
  },
  size(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—';
    return Number.parseFloat(v.toFixed(4)).toString();
  },
  rel(unixSeconds) {
    if (!unixSeconds) return '—';
    const diff = Date.now() / 1000 - unixSeconds;
    const abs = Math.abs(diff);
    const future = diff < 0;
    const units = [[31536000,'y'],[2592000,'mo'],[604800,'w'],[86400,'d'],[3600,'h'],[60,'m']];
    for (const [s, label] of units) {
      if (abs >= s) {
        const n = Math.floor(abs / s);
        return future ? `in ${n}${label}` : `${n}${label} ago`;
      }
    }
    return future ? 'soon' : 'now';
  },
  until(date) {
    if (!date) return '—';
    const t = new Date(date).getTime();
    if (Number.isNaN(t)) return '—';
    return fmt.rel(t / 1000);
  },
  short(addr) {
    return typeof addr === 'string' && addr.length > 12
      ? addr.slice(0, 6) + '…' + addr.slice(-4) : addr ?? '—';
  },
};

/**
 * 建元素。比 innerHTML 拼字符串安全（不用手动转义用户数据）。
 *
 * 注意 children 里的 null/undefined 会被跳过 —— 这样调用方可以写
 * `cond ? el(...) : null` 这种条件式，不必先过滤。
 */
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) node.setAttribute(k, v);
  }
  node.append(...cleanChildren(children));
  return node;
}

/** 过滤掉 null/undefined，其余转成 Node。 */
function cleanChildren(children) {
  const out = [];
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    out.push(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return out;
}

/**
 * 替换子节点。
 *
 * ⚠️ 不能直接用原生 replaceChildren —— 它会把 `null` **转成字符串 "null"**
 * 插进 DOM，而不是跳过。而我们的代码里到处是
 * `cond ? el(...) : null` 这种条件式，所以必须统一走这个包装。
 * （这个 bug 实际发生过：meta 行里凭空出现了一个 "null"。）
 */
function setChildren(parent, ...children) {
  parent.replaceChildren(...cleanChildren(children));
}

async function api(path, options) {
  const res = await fetch(path, options);
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body;
}

// ───────────────────────────────────────────────────────────── 状态

const state = {
  config: null,
  events: [],
  positions: [],
  /** tokenId → 最新盘口（WS 推送） */
  books: new Map(),
  /** 当前详情页展示的市场 */
  current: null,
  currentTokenId: null,
  ws: null,
  wsState: 'dead',
  /** 已渲染的盘口行，用于做闪动动画 */
  bookRows: new Map(),
};

// ───────────────────────────────────────────────────────────── WebSocket

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws/market`);
  state.ws = ws;

  const setDot = (cls) => { $('#conn-dot').className = 'dot ' + cls; };
  setDot('pending');

  ws.onopen = () => { state.wsState = 'live'; setDot('live'); };

  ws.onclose = () => {
    state.wsState = 'dead';
    setDot('dead');
    // 指数退避重连
    state.reconnectAttempt = (state.reconnectAttempt ?? 0) + 1;
    const wait = Math.min(15000, 500 * 2 ** state.reconnectAttempt);
    setTimeout(connectWs, wait);
  };

  ws.onerror = () => setDot('dead');

  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }

    if (msg.type === 'book') {
      const changed = !state.books.has(msg.tokenId);
      state.books.set(msg.tokenId, msg.data);
      if (changed) renderDetailIfMatches(msg.tokenId);
      else updateBookIfMatches(msg.tokenId);
      return;
    }

    if (msg.type === 'price_change' || msg.type === 'best_bid_ask') {
      const book = state.books.get(msg.tokenId);
      if (book) {
        if (msg.bestBid !== undefined) book.bestBid = msg.bestBid;
        if (msg.bestAsk !== undefined) book.bestAsk = msg.bestAsk;
        if (book.bestBid !== undefined && book.bestAsk !== undefined) {
          book.mid = Math.round(((book.bestBid + book.bestAsk) / 2) * 1e6) / 1e6;
          book.spread = Math.round((book.bestAsk - book.bestBid) * 1e6) / 1e6;
        }
      }
      updateBookIfMatches(msg.tokenId);
      return;
    }

    if (msg.type === 'last_trade') {
      const book = state.books.get(msg.tokenId);
      if (book) book.lastTradePrice = msg.price;
      updateBookIfMatches(msg.tokenId);
      return;
    }

    if (msg.type === 'tick_size_change') {
      const book = state.books.get(msg.tokenId);
      if (book) book.tickSize = msg.newTickSize;
      updateBookIfMatches(msg.tokenId);
      return;
    }

    if (msg.type === 'disconnected') setDot('pending');
    if (msg.type === 'connected') setDot('live');
  };

  // 保活：服务端 60 秒超时会断开，30 秒发一次 ping 留有余量
  const keepalive = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'ping' }));
    } else {
      clearInterval(keepalive);
    }
  }, 30000);
}

/** 告诉服务端订阅哪些 token。 */
function subscribeTokens(tokenIds) {
  if (state.ws?.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: 'subscribe', tokenIds }));
  }
}

// ───────────────────────────────────────────────────────────── 视图切换

function showView(name) {
  for (const v of document.querySelectorAll('.view')) {
    v.classList.toggle('active', v.id === `view-${name}`);
  }
  for (const t of document.querySelectorAll('.tab')) {
    t.classList.toggle('active', t.dataset.view === name);
  }
}

// ───────────────────────────────────────────────────────────── 市场列表

async function loadMarkets() {
  const list = $('#markets-list');
  setChildren(list, el('div', { class: 'loading' }, [el('span', { class: 'spinner' }), '加载中…']));

  const params = new URLSearchParams({
    limit: '30',
    order: $('#sort-select').value,
  });
  const tag = $('#tag-input').value.trim();
  if (tag) params.set('tag', tag);
  if ($('#tradeable-only').checked) params.set('tradeable', '1');

  try {
    const events = await api(`/api/markets?${params}`);
    state.events = events;
    renderMarkets();
  } catch (err) {
    setChildren(list, el('div', { class: 'empty', text: '加载失败：' + err.message }));
  }
}

function renderMarkets() {
  const list = $('#markets-list');
  if (state.events.length === 0) {
    setChildren(list, el('div', { class: 'empty', text: '没有匹配的市场。' }));
    return;
  }

  // 用最大成交量做深度条基准
  const maxVol = Math.max(...state.events.map(e => Number(e.volume24hr ?? 0)), 1);

  const rows = state.events.map(event => {
    const vol = Number(event.volume24hr ?? 0);
    const barWidth = Math.max(2, (vol / maxVol) * 60);

    const header = el('div', { class: 'event-title' }, [
      el('span', { class: 'volume-bar', style: `width:${barWidth}px` }),
      event.title,
    ]);

    const meta = el('div', { class: 'meta' }, [
      el('span', { text: `24h ${fmt.compact(vol)}` }),
      el('span', { text: `总量 ${fmt.compact(Number(event.volume ?? 0))}` }),
      el('span', { text: event.endDate ? `结束 ${fmt.until(event.endDate)}` : '无结束时间' }),
      event.negRisk ? el('span', { class: 'warn', text: '负风险' }) : null,
      el('span', { class: 'mono dim', text: event.slug }),
    ]);

    const markets = (event.markets ?? []).slice(0, 4).map(m => {
      const outcomes = parseJsonArray(m.outcomes);
      const tokens = parseJsonArray(m.clobTokenIds);
      const prices = parseJsonArray(m.outcomePrices);

      const pills = outcomes.map((o, i) =>
        el('span', { class: 'outcome-pill ' + (o.toLowerCase() === 'yes' ? 'yes' : o.toLowerCase() === 'no' ? 'no' : '') },
          [`${o} ${fmt.price(Number.parseFloat(prices[i] ?? ''))}`])
      );

      return el('div', {
        class: 'market-line',
        onclick: (e) => { e.stopPropagation(); openMarket(event, m); },
      }, [
        el('span', { class: 'market-name', text: m.groupItemTitle || m.question }),
        ...pills,
      ]);
    });

    return el('div', { class: 'event-row', onclick: () => openEvent(event) },
      [header, meta, el('div', { class: 'event-markets' }, markets)]);
  });

  setChildren(list, ...rows);
}

/** Gamma 的 outcomes/clobTokenIds 是双重编码的 JSON 字符串。 */
function parseJsonArray(v) {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v !== 'string' || !v.trim()) return [];
  try {
    const p = JSON.parse(v);
    return Array.isArray(p) ? p.map(String) : [];
  } catch { return []; }
}

// ───────────────────────────────────────────────────────────── 市场详情

function openEvent(event) {
  const first = event.markets?.[0];
  if (first) openMarket(event, first);
}

async function openMarket(event, market) {
  state.current = { event, market };
  state.currentTokenId = null;

  showView('detail');
  $('#detail-empty').hidden = true;
  $('#detail-body').hidden = false;

  $('#detail-title').textContent = market.question || event.title;

  const outcomes = parseJsonArray(market.outcomes);
  const tokens = parseJsonArray(market.clobTokenIds);
  const prices = parseJsonArray(market.outcomePrices);

  setChildren(
    $('#detail-meta'),
    el('span', { text: `24h ${fmt.compact(Number(market.volume24hr ?? 0))}` }),
    el('span', { text: `总量 ${fmt.compact(Number(market.volumeNum ?? market.volume ?? 0))}` }),
    el('span', { text: `tick ${market.orderPriceMinTickSize ?? '—'}` }),
    el('span', { text: `最小 ${market.orderMinSize ?? '—'} 股` }),
    market.negRisk ? el('span', { class: 'warn', text: '负风险市场' }) : null,
    event.endDate ? el('span', { text: `结束 ${fmt.until(event.endDate)}` }) : null,
  );

  // 结果/token 列表，可点击切换盘口
  const outcomeRows = outcomes.map((o, i) => {
    const tokenId = tokens[i];
    return el('tr', {
      onclick: () => selectToken(tokenId, o),
      class: tokenId === state.currentTokenId ? 'selected' : '',
    }, [
      el('td', { text: o }),
      el('td', { class: 'num', text: fmt.price(Number.parseFloat(prices[i] ?? '')) }),
      el('td', { class: 'mono dim', text: tokenId ? tokenId.slice(0, 20) + '…' : '—' }),
    ]);
  });

  setChildren(
    $('#detail-outcomes'),
    el('table', {}, [
      el('thead', {}, [el('tr', {}, [
        el('th', { text: '结果' }), el('th', { text: '价格' }), el('th', { text: 'token' }),
      ])]),
      el('tbody', {}, outcomeRows),
    ]),
  );

  // 默认展示第一个 token 的盘口
  if (tokens[0]) {
    selectToken(tokens[0], outcomes[0]);
    loadHistory(tokens[0]);
  }
}

function selectToken(tokenId, outcome) {
  state.currentTokenId = tokenId;
  subscribeTokens([tokenId]);  // 按需订阅，只订当前看的
  state.bookRows.clear();
  renderBook();
  // 高亮当前选中的行
  for (const tr of document.querySelectorAll('#detail-outcomes tbody tr')) tr.classList.remove('selected');
  const idx = parseJsonArray(state.current?.market?.clobTokenIds).indexOf(tokenId);
  if (idx >= 0) document.querySelectorAll('#detail-outcomes tbody tr')[idx]?.classList.add('selected');
}

function renderDetailIfMatches(tokenId) { if (tokenId === state.currentTokenId) renderBook(); }
function updateBookIfMatches(tokenId) {
  if (tokenId === state.currentTokenId) renderBook(false);
}

/** 画盘口。首次渲染建结构，之后只更新数字以减少 DOM 抖动。 */
function renderBook(full = true) {
  const container = $('#book');
  const book = state.books.get(state.currentTokenId);

  if (!book) {
    setChildren(container, el('div', { class: 'loading' }, [el('span', { class: 'spinner' }), '订阅中…']));
    return;
  }

  const rows = [];
  const asks = (book.asks ?? []).slice(0, 8).reverse();
  const bids = (book.bids ?? []).slice(0, 8);

  // 最大档位量，用于深度条归一化
  const maxSize = Math.max(...[...asks, ...bids].map(l => l.size), 1);

  for (const a of asks) {
    rows.push({ side: 'ask', price: a.price, size: a.size, depth: (a.size / maxSize) * 100 });
  }
  for (const b of bids) {
    rows.push({ side: 'bid', price: b.price, size: b.size, depth: (b.size / maxSize) * 100 });
  }

  const table = el('div', {}, [
    el('div', { class: 'book-head' }, [
      el('span', { text: '价格' }),
      el('span', { text: '数量' }),
    ]),
    ...rows.map(r =>
      el('div', {
        class: `book-row depth-bg ${r.side}`,
        style: `--depth:${r.depth.toFixed(1)}%`,
      }, [
        el('span', { class: `px ${r.side === 'ask' ? 'down' : 'up'}`, text: fmt.price(r.price) }),
        el('span', { class: 'sz', text: fmt.size(r.size) }),
      ])
    ),
  ]);

  const mid = el('div', { class: 'book-mid' },
    [book.mid !== undefined ? fmt.price(book.mid) : '—']);

  const stats = el('dl', { class: 'book-stats' }, [
    el('dt', { text: '买一' }), el('dd', { class: 'up', text: fmt.price(book.bestBid) }),
    el('dt', { text: '卖一' }), el('dd', { class: 'down', text: fmt.price(book.bestAsk) }),
    el('dt', { text: '价差' }), el('dd', { text: fmt.price(book.spread) }),
    el('dt', { text: '最新成交' }), el('dd', { text: fmt.price(book.lastTradePrice) }),
    el('dt', { text: 'tick size' }), el('dd', { text: book.tickSize ?? '—' }),
    el('dt', { text: '最小下单' }), el('dd', { text: book.minOrderSize ?? '—' }),
    el('dt', { text: '档位' }), el('dd', { text: `${book.bids?.length ?? 0} / ${book.asks?.length ?? 0}` }),
    el('dt', { text: '更新' }), el('dd', { text: fmt.rel((book.updatedAt ?? Date.now()) / 1000) }),
  ]);

  setChildren(container, table, mid, stats);
}

// ───────────────────────────────────────────────────────────── 价格图表

async function loadHistory(tokenId) {
  const interval = $('#history-interval').value;
  const container = $('#chart');
  setChildren(container, el('div', { class: 'loading' }, [el('span', { class: 'spinner' }), '加载中…']));

  try {
    const points = await api(`/api/history?tokenId=${encodeURIComponent(tokenId)}&interval=${interval}`);
    if (state.currentTokenId !== tokenId) return; // 用户已经切走了
    renderChart(container, points);
  } catch (err) {
    setChildren(container, el('div', { class: 'empty', text: '加载失败：' + err.message }));
  }
}

/** 手画 SVG 折线图。数据量最多几千点，SVG path 足够快。 */
function renderChart(container, points) {
  if (!points || points.length < 2) {
    setChildren(container, el('div', { class: 'empty', text: '没有价格历史数据。' }));
    return;
  }

  const W = container.clientWidth || 600;
  const H = 220;
  const PAD = { t: 12, r: 8, b: 22, l: 44 };

  const prices = points.map(p => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = max - min || 0.01;

  const x = (i) => PAD.l + (i / (points.length - 1)) * (W - PAD.l - PAD.r);
  const y = (p) => PAD.t + (1 - (p - min) / range) * (H - PAD.t - PAD.b);

  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.price).toFixed(1)}`).join(' ');

  // 面积填充，视觉上更实
  const area = `${path} L${x(points.length - 1).toFixed(1)},${(H - PAD.b).toFixed(1)} L${x(0).toFixed(1)},${(H - PAD.b).toFixed(1)} Z`;

  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', H);

  const add = (tag, attrs, text) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    svg.append(node);
    return node;
  };

  // 网格线 + Y 轴标签
  for (let i = 0; i <= 4; i++) {
    const py = PAD.t + (i / 4) * (H - PAD.t - PAD.b);
    const pv = max - (range * i) / 4;
    add('line', { x1: PAD.l, y1: py, x2: W - PAD.r, y2: py, stroke: 'currentColor',
      'stroke-opacity': '0.1', 'stroke-width': '1' });
    add('text', { x: PAD.l - 6, y: py + 3, 'text-anchor': 'end', 'font-size': '10',
      fill: 'currentColor', opacity: '0.5' }, fmt.price(pv));
  }

  add('path', { d: area, fill: 'var(--accent)', 'fill-opacity': '0.12' });
  add('path', { d: path, fill: 'none', stroke: 'var(--accent)', 'stroke-width': '1.5',
    'stroke-linejoin': 'round', 'stroke-linecap': 'round' });

  // 最后一个点高亮
  const lastIdx = points.length - 1;
  add('circle', { cx: x(lastIdx), cy: y(points[lastIdx].price), r: '3', fill: 'var(--accent)' });

  // X 轴时间标签
  const first = points[0], last = points[lastIdx];
  add('text', { x: PAD.l, y: H - 6, 'font-size': '10', fill: 'currentColor', opacity: '0.5' },
    fmt.rel(first.timestamp / 1000));
  add('text', { x: W - PAD.r, y: H - 6, 'text-anchor': 'end', 'font-size': '10',
    fill: 'currentColor', opacity: '0.5' }, 'now');

  setChildren(container, svg);
}

// ───────────────────────────────────────────────────────────── 账户

async function loadAccount() {
  const posEl = $('#positions');
  const actEl = $('#activity');
  setChildren(posEl, el('div', { class: 'loading' }, [el('span', { class: 'spinner' }), '加载中…']));
  setChildren(actEl, el('div', { class: 'loading' }, [el('span', { class: 'spinner' }), '加载中…']));

  try {
    const [posData, activity] = await Promise.all([
      api('/api/positions'),
      api('/api/activity?limit=50'),
    ]);

    // 服务端已经把持仓分成三组：
    //   open        —— 真正持有的仓位
    //   redeemable  —— 市场已结算但链上未赎回（大量噪音，输单也在这里）
    //   valuable    —— redeemable 里真正还有价值的（赢单没领）
    const open = posData.open ?? [];
    const redeemable = posData.redeemable ?? [];
    const valuable = posData.valuable ?? [];

    state.positions = open;

    if (open.length === 0) {
      setChildren(posEl, el('div', { class: 'empty', text: '当前没有持仓。' }));
      $('#account-summary').textContent = '';
    } else {
      const totalValue = open.reduce((s, p) => s + (p.currentValue ?? 0), 0);
      const totalPnl = open.reduce((s, p) => s + (p.totalPnl ?? 0), 0);
      const totalCost = open.reduce((s, p) => s + (p.totalCost ?? 0), 0);

      $('#account-summary').textContent =
        `持仓 ${open.length} 个　市值 $${fmt.money(totalValue)}　成本 $${fmt.money(totalCost)}　` +
        `盈亏 ${fmt.signed(totalPnl)}`;

      setChildren(posEl, el('table', {}, [
        el('thead', {}, [el('tr', {}, ['市场','结果','数量','成本','现价','市值','盈亏']
          .map((h, i) => el('th', { class: i >= 2 ? 'num' : '', text: h })))]),
        el('tbody', {}, open.map(p => el('tr', {}, [
          el('td', { text: p.title }),
          el('td', { text: p.outcome }),
          el('td', { class: 'num', text: fmt.size(p.size) }),
          el('td', { class: 'num', text: fmt.price(p.avgPrice) }),
          el('td', { class: 'num', text: fmt.price(p.currentPrice) }),
          el('td', { class: 'num', text: '$' + fmt.money(p.currentValue) }),
          el('td', { class: 'num ' + (p.totalPnl >= 0 ? 'up' : 'down'), text: fmt.signed(p.totalPnl) }),
        ]))),
      ]));
    }

    // ── 已结算未赎回 ──
    // 这一组默认折叠在下方、降低对比度。它很容易被误读成「持仓」，
    // 所以标题和提示语要明确说明它是什么、以及为什么大多是 0 价值。
    const redeemPanel = $('#redeemable-panel');
    const redeemEl = $('#redeemable');
    const noteEl = $('#redeem-note');

    if (redeemable.length === 0) {
      redeemPanel.hidden = true;
      setChildren(noteEl);
    } else {
      redeemPanel.hidden = false;
      $('#redeemable-count').textContent = `${redeemable.length} 个`;

      // 提示语按「有没有钱可领」分两种说法，避免让用户以为损失了钱
      if (valuable.length > 0) {
        const claimable = valuable.reduce((s, p) => s + (p.size ?? 0), 0);
        setChildren(noteEl, el('p', { class: 'hint' }, [
          el('strong', { text: `⚠️ 有 ${valuable.length} 个赢单还没赎回` }),
          `，约 ${claimable.toFixed(2)} USDC 仍锁在链上。赎回需要走链上交易（需凭证）。`,
        ]));
        setChildren($('#redeemable-hint'), [
          el('strong', { text: '带金额的这几行是赢单' }),
          '，需要手动赎回才能拿回 USDC。其余是已结算的输单，价值为 0，不需要处理。',
        ]);
      } else {
        setChildren(noteEl, el('p', { class: 'hint' }, [
          `${redeemable.length} 个市场已结算，其中 `,
          el('strong', { text: '没有赢单待赎回' }),
          '。这些持仓价值均为 0（已输掉），不需要处理 —— 它们不是「当前持仓」。',
        ]));
        setChildren($('#redeemable-hint'), [
          '这些市场已经结束、结果已定。因为都是输单，价值为 0，无需赎回。',
          '市场结算后链上持仓会保留一段时间，所以会出现在这里 —— 这是正常现象。',
        ]);
      }

      // 有值钱的排在最前面
      const sorted = [...redeemable].sort((a, b) => (b.currentValue ?? 0) - (a.currentValue ?? 0));

      setChildren(redeemEl, el('table', { class: 'table-muted' }, [
        el('thead', {}, [el('tr', {}, ['市场','结果','数量','成本','现价','市值','盈亏']
          .map((h, i) => el('th', { class: i >= 2 ? 'num' : '', text: h })))]),
        el('tbody', {}, sorted.map(p => {
          const hasValue = (p.currentPrice ?? 0) > 0.5;
          return el('tr', {}, [
            el('td', {}, [
              hasValue ? el('span', { class: 'warn', text: '待赎回 ' }) : null,
              p.title,
            ]),
            el('td', { text: p.outcome }),
            el('td', { class: 'num', text: fmt.size(p.size) }),
            el('td', { class: 'num', text: fmt.price(p.avgPrice) }),
            el('td', { class: 'num', text: fmt.price(p.currentPrice) }),
            el('td', { class: 'num', text: '$' + fmt.money(p.currentValue) }),
            el('td', { class: 'num ' + (p.totalPnl >= 0 ? 'up' : 'down'), text: fmt.signed(p.totalPnl) }),
          ]);
        })),
      ]));
    }

    if (!activity.data || activity.data.length === 0) {
      setChildren(actEl, el('div', { class: 'empty', text: '没有活动记录。' }));
    } else {
      const rows = activity.data.map(a => el('tr', {}, [
        el('td', { class: 'dim', text: fmt.rel(a.timestamp) }),
        el('td', { text: activityLabel(a) }),
        el('td', { text: a.title ?? '—' }),
        el('td', { text: a.outcome ?? '—' }),
        el('td', { class: 'num', text: fmt.price(a.price) }),
        el('td', { class: 'num', text: fmt.size(a.size) }),
        el('td', { class: 'num', text: '$' + fmt.money(a.usdcSize) }),
      ]));

      setChildren(actEl, el('table', {}, [
        el('thead', {}, [el('tr', {}, ['时间','类型','市场','结果','价格','数量','金额']
          .map((h, i) => el('th', { class: i >= 4 ? 'num' : '', text: h })))]),
        el('tbody', {}, rows),
      ]));
    }
  } catch (err) {
    setChildren(posEl, el('div', { class: 'empty', text: '加载失败：' + err.message }));
    setChildren(actEl, el('div', { class: 'empty', text: '' }));
  }
}

function activityLabel(a) {
  switch (a.type) {
    case 'TRADE': return el('span', { class: a.side === 'BUY' ? 'up' : 'down', text: a.side === 'BUY' ? '买入' : '卖出' });
    case 'REDEEM': return el('span', { text: '赎回' });
    case 'MERGE': return el('span', { text: '合并' });
    case 'SPLIT': return el('span', { text: '拆分' });
    case 'YIELD': return el('span', { class: 'dim', text: '收益' });
    default: return el('span', { text: a.type });
  }
}

// ───────────────────────────────────────────────────────────── 全市场成交

let tradesTimer = null;

async function loadTrades() {
  const container = $('#trades-list');
  setChildren(container, el('div', { class: 'loading' }, [el('span', { class: 'spinner' }), '加载中…']));

  const params = new URLSearchParams({ limit: '50' });
  const min = $('#trades-min').value;
  if (min) params.set('min', min);

  try {
    const page = await api(`/api/trades?${params}`);
    const trades = page.data ?? [];

    if (trades.length === 0) {
      setChildren(container, el('div', { class: 'empty', text: '没有成交记录。' }));
      return;
    }

    const rows = trades.map(t => el('tr', {}, [
      el('td', { class: 'dim', text: fmt.rel(t.timestamp) }),
      el('td', { class: t.side === 'BUY' ? 'up' : 'down', text: t.side === 'BUY' ? '买入' : '卖出' }),
      el('td', { text: t.title ?? t.slug ?? '—' }),
      el('td', { text: t.outcome ?? '—' }),
      el('td', { class: 'num', text: fmt.price(t.price) }),
      el('td', { class: 'num', text: fmt.size(t.size) }),
      el('td', { class: 'num', text: '$' + fmt.money(t.size * t.price) }),
    ]));

    setChildren(container, el('table', {}, [
      el('thead', {}, [el('tr', {}, ['时间','方向','市场','结果','价格','数量','金额']
        .map((h, i) => el('th', { class: i >= 4 ? 'num' : '', text: h })))]),
      el('tbody', {}, rows),
    ]));
  } catch (err) {
    setChildren(container, el('div', { class: 'empty', text: '加载失败：' + err.message }));
  }
}

function scheduleTrades() {
  clearInterval(tradesTimer);
  if ($('#trades-live').checked) {
    tradesTimer = setInterval(loadTrades, 10000);
  }
}

// ───────────────────────────────────────────────────────────── 搜索

async function doSearch(query) {
  const list = $('#markets-list');
  showView('markets');
  setChildren(list, el('div', { class: 'loading' }, [el('span', { class: 'spinner' }), '搜索中…']));

  try {
    const result = await api(`/api/search?q=${encodeURIComponent(query)}`);
    state.events = result.events ?? [];
    renderMarkets();
  } catch (err) {
    setChildren(list, el('div', { class: 'empty', text: '搜索失败：' + err.message }));
  }
}

// ───────────────────────────────────────────────────────────── 启动

async function init() {
  try {
    state.config = await api('/api/config');
    if (state.config.walletAddress) {
      $('#wallet').textContent = fmt.short(state.config.walletAddress);
    }
  } catch { /* 配置读取失败不阻塞 */ }

  // 标签切换
  $('#tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    const view = btn.dataset.view;
    showView(view);
    if (view === 'account') loadAccount();
    if (view === 'trades') { loadTrades(); scheduleTrades(); }
    if (view === 'markets' && state.events.length === 0) loadMarkets();
  });

  // 市场页
  $('#refresh-markets').addEventListener('click', loadMarkets);
  $('#sort-select').addEventListener('change', loadMarkets);
  $('#tradeable-only').addEventListener('change', loadMarkets);
  $('#tag-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadMarkets(); });
  $('#search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const q = e.target.value.trim();
      if (q) doSearch(q);
    }
  });

  // 详情页
  $('#history-interval').addEventListener('change', () => {
    if (state.currentTokenId) loadHistory(state.currentTokenId);
  });

  // 账户页
  $('#refresh-account').addEventListener('click', loadAccount);

  // 成交页
  $('#refresh-trades').addEventListener('click', loadTrades);
  $('#trades-live').addEventListener('change', scheduleTrades);
  $('#trades-min').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadTrades(); });

  // 窗口尺寸变化时重画图表（SVG 用了百分比宽度，但 viewBox 需要更新）
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.currentTokenId && $('#view-detail').classList.contains('active')) {
        loadHistory(state.currentTokenId);
      }
    }, 300);
  });

  connectWs();
  await loadMarkets();
}

init();
