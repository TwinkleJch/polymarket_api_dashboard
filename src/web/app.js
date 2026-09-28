const $ = (s) => document.querySelector(s);
const all = (s) => [...document.querySelectorAll(s)];
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "text") node.textContent = v;
    else if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false)
      node.setAttribute(k, v === true ? "" : v);
  }
  node.append(
    ...children
      .flat(Infinity)
      .filter((v) => v !== null && v !== undefined && v !== false),
  );
  return node;
}
function set(node, ...children) {
  node.replaceChildren(
    ...children
      .flat(Infinity)
      .filter((v) => v !== null && v !== undefined && v !== false),
  );
}
function readSaved(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    toast("浏览器存储不可用，本次收藏无法持久保存");
  }
}
const number = (v, d = 2) =>
  Number.isFinite(Number(v)) && v !== null && v !== undefined
    ? Number(v).toLocaleString("zh-CN", {
        maximumFractionDigits: d,
        minimumFractionDigits: 0,
      })
    : "--";
const money = (v) => "$" + number(v);
const cents = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v))
    ? "--"
    : number(Number(v) * 100, 2) + "¢";
const pct = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v))
    ? "--"
    : number(Number(v) * 100, 1) + "%";
const compact = (v) => {
  const n = Number(v);
  return n >= 1e6
    ? number(n / 1e6, 2) + "m"
    : n >= 1e3
      ? number(n / 1e3, 1) + "k"
      : number(n);
};
const date = (v) => {
  const d = new Date(typeof v === "number" ? v * 1000 : v);
  return Number.isNaN(d.getTime())
    ? "--"
    : d.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
};
function arr(v) {
  try {
    const a = Array.isArray(v) ? v : JSON.parse(v ?? "[]");
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}
function safeUrl(v) {
  try {
    const u = new URL(v);
    return ["https:", "http:"].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}
function imageFor(v) {
  const url = safeUrl(v);
  return url
    ? el("img", {
        class: "market-thumb",
        src: url,
        alt: "",
        loading: "lazy",
        onerror: (e) => (e.target.hidden = true),
      })
    : el("span", { class: "market-thumb", "aria-hidden": "true" });
}
let toastTimer;
function toast(message) {
  $("#toast").textContent = message;
  $("#toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("#toast").hidden = true), 6000);
}
function showError(node, error) {
  set(
    node,
    el("div", { class: "error", text: error.message ?? String(error) }),
  );
}
function empty(node, text) {
  set(node, el("div", { class: "empty", text }));
}
function busy(node) {
  set(node, el("div", { class: "loading", text: "正在获取数据…" }));
}
function table(headers, rows) {
  return el(
    "div",
    { class: "table-wrap" },
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          headers.map((h) => el("th", { text: h })),
        ),
      ),
      el("tbody", {}, rows),
    ),
  );
}
function cell(value, cls = "") {
  return el("td", { class: cls }, value ?? "--");
}
const savedFavorites = readSaved("poly:favorites", []);
const browse = readSaved("poly:browse:v2", {});
const marketLocale = readSaved("poly:locale", "zh") === "en" ? "en" : "zh";
function outcomeLabel(value) {
  return marketLocale === "zh"
    ? ({
        yes: "是",
        no: "否",
        up: "上涨",
        down: "下跌",
        draw: "平局",
        over: "高于",
        under: "低于",
      }[String(value).toLowerCase()] ?? value)
    : value;
}
const state = {
  config: {},
  locale: marketLocale,
  cursor: null,
  subtag: typeof browse.subtag === "string" ? browse.subtag : "",
  recurrence: ["none", "all", "daily", "weekly", "monthly", "annual"].includes(
    browse.recurrence,
  )
    ? browse.recurrence
    : "none",
  view: "markets",
  events: [],
  favorites: Array.isArray(savedFavorites)
    ? savedFavorites
        .filter((v) => v && typeof v.slug === "string")
        .slice(0, 300)
    : [],
  category: typeof browse?.category === "string" ? browse.category : "new",
  query: typeof browse?.query === "string" ? browse.query : "",
  sort: [
    "volume24hr",
    "volume",
    "liquidity",
    "createdAt",
    "endDate",
    "startDate",
  ].includes(browse?.sort)
    ? browse.sort
    : "volume24hr",
  page: 1,
  hasMore: false,
  listGeneration: 0,
  detailGeneration: 0,
  historyGeneration: 0,
  event: null,
  market: null,
  token: null,
  outcome: null,
  book: null,
  ws: null,
  connected: false,
  wsAttempt: 0,
  interval: "1d",
  side: "BUY",
  positions: [],
  orders: [],
  trading: null,
  accountError: null,
  ordersError: null,
  activity: [],
  activityCursor: null,
  trades: [],
  tradesCursor: null,
  browseTrades: false,
};
let confirmationAction = null;
async function api(url, options = {}) {
  const endpoint = new URL(url, location.origin);
  if (!options.method) endpoint.searchParams.set("locale", state.locale);
  const signal = AbortSignal.timeout(options.method ? 50000 : 30000);
  const response = await fetch(endpoint, {
    ...options,
    signal,
    headers: {
      ...(options.method
        ? {
            "Content-Type": "application/json",
            "X-Terminal-Token": state.config.csrfToken ?? "",
          }
        : {}),
      ...options.headers,
    },
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error ?? "请求失败");
    error.code = data.code;
    throw error;
  }
  return data;
}
const post = (method, data = {}) =>
  api("/api/trading/" + method, { method: "POST", body: JSON.stringify(data) });
function isFavorite(slug) {
  return state.favorites.some((v) => v.slug === slug);
}
function toggleFavorite(event) {
  if (isFavorite(event.slug))
    state.favorites = state.favorites.filter((v) => v.slug !== event.slug);
  else {
    if (state.favorites.length >= 300) {
      toast("自选最多保存 300 个事件");
      return;
    }
    state.favorites.push({ slug: event.slug, title: event.title });
  }
  save("poly:favorites", state.favorites);
  if (state.view === "favorites") void loadMarkets(true);
  else renderMarkets();
  updateFavoriteButton();
}
function updateFavoriteButton() {
  if (state.event)
    $("#favorite-detail").textContent = isFavorite(state.event.slug)
      ? "★ 已加入自选"
      : "☆ 加入自选";
}
function eventHref(event, market, token) {
  const params = new URLSearchParams();
  if (market) params.set("market", market.id);
  if (token) params.set("token", token);
  return (
    "#event/" +
    encodeURIComponent(event.slug) +
    (params.size ? "?" + params : "")
  );
}
function marketLabel(market, event = state.event) {
  return (
    market.groupItemTitle ||
    (event?.markets?.length === 1 ? event.title : market.question)
  );
}
function activeMarkets(event) {
  return (event.markets ?? []).filter(
    (m) => !m.closed && !m.archived && m.active !== false,
  );
}
function renderMarkets() {
  const grid = $("#markets-list");
  $("#load-more").hidden = !state.hasMore;
  if (!state.events.length) {
    empty(
      grid,
      state.view === "favorites"
        ? "还没有自选市场。点击事件旁的 ☆ 即可收藏。"
        : "未找到匹配的市场，试试其他关键词或分类。",
    );
    $("#market-count").textContent = "0 个事件";
    return;
  }
  set(
    grid,
    state.events.map((event) => {
      const markets = activeMarkets(event);
      const visible = (markets.length ? markets : (event.markets ?? []))
        .slice()
        .sort((a, b) => Number(b.volume24hr ?? 0) - Number(a.volume24hr ?? 0))
        .slice(0, 3);
      const star = el("button", {
        class: "star" + (isFavorite(event.slug) ? " saved" : ""),
        text: isFavorite(event.slug) ? "★" : "☆",
        "aria-label": isFavorite(event.slug) ? "移出自选" : "加入自选",
        onclick: () => toggleFavorite(event),
      });
      return el(
        "article",
        { class: "market-card" },
        el(
          "div",
          { class: "market-card-head" },
          imageFor(event.icon || event.image),
          el("a", { href: eventHref(event), text: event.title }),
          star,
        ),
        el(
          "div",
          { class: "market-options" },
          visible.map((m) => {
            const outcomes = arr(m.outcomes),
              prices = arr(m.outcomePrices),
              tokens = arr(m.clobTokenIds);
            if (visible.length === 1 && outcomes.length === 2)
              return el(
                "div",
                { class: "option-row" },
                el("span", { class: "option-price", text: pct(prices[0]) }),
                outcomes.map((o, i) =>
                  el("button", {
                    class: "outcome-quote" + (i ? " no" : ""),
                    text: outcomeLabel(o) + " " + cents(prices[i]),
                    onclick: () =>
                      (location.hash = eventHref(event, m, tokens[i])),
                  }),
                ),
              );
            return el(
              "div",
              { class: "option-row" },
              el("a", {
                href: eventHref(event, m),
                text: marketLabel(m, event),
                title: m.question,
              }),
              el("span", { class: "option-price", text: pct(prices[0]) }),
            );
          }),
        ),
        el(
          "div",
          { class: "card-foot" },
          el("span", { text: "24h $" + compact(event.volume24hr ?? 0) }),
          el("span", {
            text:
              markets.length > 3
                ? "共 " + markets.length + " 个市场"
                : event.endDate
                  ? "结束 " + date(event.endDate)
                  : "流动性 $" + compact(event.liquidity ?? 0),
          }),
        ),
      );
    }),
  );
  $("#market-count").textContent = "已加载 " + state.events.length + " 个事件";
  $("#load-more").hidden = !state.hasMore;
}
async function loadMarkets(reset = true) {
  save("poly:browse:v2", {
    subtag: state.subtag,
    recurrence: state.recurrence,
    category: state.category,
    query: state.query,
    sort: state.sort,
  });
  const generation = ++state.listGeneration;
  if (reset) {
    state.cursor = null;
    state.page = 1;
    set(
      $("#markets-list"),
      Array.from({ length: 6 }, () =>
        el("div", { class: "skeleton", "aria-label": "加载中" }),
      ),
    );
  }
  $("#load-more").disabled = true;
  try {
    let events,
      hasMore = false;
    if (state.view === "favorites") {
      const results = await Promise.allSettled(
        state.favorites.map((v) =>
          api("/api/event?slug=" + encodeURIComponent(v.slug)),
        ),
      );
      events = results
        .filter((r) => r.status === "fulfilled")
        .map((r) => r.value);
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed) toast(failed + " 个自选市场加载失败，收藏已保留，请刷新重试");
    } else if (state.query) {
      const data = await api(
        "/api/search?" +
          new URLSearchParams({ q: state.query, page: String(state.page) }),
      );
      events = data.events ?? [];
      if (generation === state.listGeneration && data.notice)
        $("#search-context").textContent = data.notice;
      hasMore =
        data.pagination?.hasMore ??
        data.pagination?.has_more ??
        events.length === 24;
    } else {
      const data = await api(
        "/api/markets?" +
          new URLSearchParams({
            limit: "24",
            category: state.category,
            recurrence: state.recurrence,
            ...(state.cursor ? { cursor: state.cursor } : {}),
            order: state.sort,
            ...(state.subtag ? { tag: state.subtag } : {}),
          }),
      );
      events = data.events;
      hasMore = data.hasMore;
      if (generation === state.listGeneration) state.cursor = data.nextCursor;
    }
    if (generation !== state.listGeneration) return;
    state.events = reset
      ? events
      : [
          ...new Map(
            [...state.events, ...events].map((e) => [e.id, e]),
          ).values(),
        ];
    state.hasMore = hasMore;
    state.page++;
    renderMarkets();
    $("#last-update").textContent =
      "市场更新 " + new Date().toLocaleTimeString("zh-CN");
  } catch (error) {
    if (generation === state.listGeneration) {
      if (reset) showError($("#markets-list"), error);
      else toast(error.message);
    }
  } finally {
    if (generation === state.listGeneration) $("#load-more").disabled = false;
  }
}
function selectCategory(slug) {
  state.category = slug;
  state.subtag = "";
  state.query = "";
  $("#search").value = "";
  setSearchContext();
  for (const button of all("#categories button"))
    button.classList.toggle("selected", button.dataset.category === slug);
  set($("#subcategories"));
  void loadSubcategories();
  void loadMarkets(true);
}
async function categories() {
  try {
    const data = await api("/api/categories");
    set(
      $("#categories"),
      data.items.map((v) =>
        el("button", {
          "data-category": v.slug,
          class: state.category === v.slug ? "selected" : "",
          text: v.label,
        }),
      ),
    );
    $("#category-source").href = data.sourceUrl;
    $("#category-source").textContent =
      "官网分组 · " +
      new Date(data.updatedAt).toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      });
    void loadSubcategories();
  } catch (error) {
    toast("官网分组加载失败：" + error.message);
  }
}
async function loadSubcategories() {
  const category = state.category;
  try {
    const tags = await api(
      "/api/category-tags?category=" + encodeURIComponent(category),
    );
    if (state.category !== category) return;
    set(
      $("#subcategories"),
      [
        { slug: "", label: marketLocale === "zh" ? "全部" : "All" },
        ...tags,
      ].map((v) =>
        el("button", {
          "data-tag": v.slug,
          class: state.subtag === v.slug ? "selected" : "",
          text: v.label,
          onclick: () => {
            state.subtag = v.slug;
            for (const b of all("#subcategories button"))
              b.classList.toggle("selected", b.dataset.tag === state.subtag);
            void loadMarkets(true);
          },
        }),
      ),
    );
  } catch {
    if (state.category === category) set($("#subcategories"));
  }
}
function setSearchContext() {
  const searching = Boolean(state.query),
    isNew = state.category === "new";
  $("#sort").disabled = searching || isNew;
  $("#recurrence-field").hidden = !isNew || searching;
  $("#subcategories").hidden = searching || state.view === "favorites";
  $("#search-context").hidden = !searching && !isNew;
  $("#search-context").textContent = searching
    ? "搜索“" + state.query + "”：全部分类，按搜索相关性排列。"
    : isNew
      ? "最新：按官网上线时间倒序排列。"
      : " ";
  $("#sort").value = isNew ? "startDate" : state.sort;
}
async function route() {
  const previousView = state.view;
  const [pathname, query = ""] = location.hash.slice(1).split("?");
  const params = new URLSearchParams(query);
  state.view = pathname?.startsWith("event/")
    ? "detail"
    : ["markets", "favorites", "account", "trades"].includes(pathname)
      ? pathname
      : "markets";
  if (previousView !== state.view)
    window.scrollTo({ top: 0, behavior: "instant" });
  for (const node of all(".view"))
    node.hidden =
      node.id !==
      "view-" + (state.view === "favorites" ? "markets" : state.view);
  for (const node of all("[data-nav]"))
    node.classList.toggle("active", node.dataset.nav === state.view);
  if (state.view !== "detail") {
    state.detailGeneration++;
    state.historyGeneration++;
    state.token = null;
    subscribe();
  }
  if (state.view === "markets" || state.view === "favorites") {
    $("#market-title").textContent =
      state.view === "favorites" ? "自选市场" : "市场";
    $("#market-kicker").textContent =
      state.view === "favorites" ? "持续关注" : "发现机会";
    $(".market-toolbar").hidden = state.view === "favorites";
    $("#categories").hidden = state.view === "favorites";
    $(".market-context").hidden = state.view === "favorites";
    setSearchContext();
    if (state.view === "favorites") $("#search-context").hidden = true;
    await loadMarkets(true);
  } else if (state.view === "detail") {
    let slug;
    try {
      slug = decodeURIComponent(pathname.slice(6));
    } catch {
      showError($("#detail-heading"), new Error("事件地址无效"));
      return;
    }
    await openEvent(slug, params.get("market"), params.get("token"));
  } else if (state.view === "account") {
    void loadAccount();
    void loadOrders();
    void loadActivity(true);
  } else {
    state.browseTrades = false;
    void loadTrades(true);
  }
}
async function openEvent(slug, marketId, tokenId) {
  const generation = ++state.detailGeneration;
  $("#detail-error").hidden = true;
  if (state.event?.slug !== slug) {
    window.scrollTo({ top: 0, behavior: "instant" });
    state.event = null;
    state.market = null;
    state.token = null;
    state.book = null;
    subscribe();
    busy($("#detail-heading"));
    busy($("#chart"));
    busy($("#book"));
    updateTicket();
  }
  try {
    const event =
      state.event?.slug === slug
        ? state.event
        : await api("/api/event?slug=" + encodeURIComponent(slug));
    if (generation !== state.detailGeneration) return;
    state.event = event;
    set(
      $("#detail-heading"),
      el(
        "div",
        { class: "event-heading" },
        imageFor(event.icon || event.image),
        el(
          "div",
          {},
          el("h1", { text: event.title }),
          el(
            "div",
            { class: "event-meta" },
            el("span", { text: "24h $" + compact(event.volume24hr ?? 0) }),
            el("span", { text: "流动性 $" + compact(event.liquidity ?? 0) }),
            el("span", {
              text: event.endDate
                ? "结束 " + date(event.endDate)
                : "未指定结束时间",
            }),
            el("a", {
              href:
                "https://polymarket.com" +
                (marketLocale === "zh" ? "/zh/event/" : "/event/") +
                encodeURIComponent(event.slug),
              target: "_blank",
              rel: "noopener noreferrer",
              text: "官网 ↗",
            }),
          ),
        ),
      ),
    );
    const market =
      (event.markets ?? []).find((m) => m.id === marketId) ||
      activeMarkets(event)
        .slice()
        .sort(
          (a, b) => Number(b.volume24hr ?? 0) - Number(a.volume24hr ?? 0),
        )[0] ||
      event.markets?.[0];
    updateFavoriteButton();
    $("#outcome-filter").value = "";
    renderOutcomes();
    if (!market) {
      empty($("#chart"), "这个事件暂无市场");
      return;
    }
    const tokens = arr(market.clobTokenIds);
    selectMarket(market, tokens.includes(tokenId) ? tokenId : tokens[0]);
    void loadAccount();
    void loadOrders();
  } catch (error) {
    if (generation === state.detailGeneration) {
      $("#detail-error").hidden = false;
      $("#detail-error").textContent = error.message;
    }
  }
}
function renderOutcomes() {
  const query = $("#outcome-filter").value.trim().toLowerCase();
  const markets = (state.event?.markets ?? []).filter((m) =>
    marketLabel(m).toLowerCase().includes(query),
  );
  $("#outcomes-count").textContent = String(state.event?.markets?.length ?? 0);
  set(
    $("#outcomes"),
    markets.map((m) =>
      el(
        "button",
        {
          class:
            "market-outcome" + (m.id === state.market?.id ? " selected" : ""),
          onclick: () => (location.hash = eventHref(state.event, m)),
        },
        el("span", {
          text: marketLabel(m) + (m.closed ? " · 已结束" : ""),
        }),
        el("span", { class: "num", text: pct(arr(m.outcomePrices)[0]) }),
      ),
    ),
  );
}
function selectMarket(market, token) {
  state.market = market;
  state.token = token;
  state.book = null;
  const tokens = arr(market.clobTokenIds),
    outcomes = arr(market.outcomes),
    index = tokens.indexOf(token);
  state.outcome = outcomeLabel(outcomes[index] ?? "结果");
  $("#selected-title").textContent = marketLabel(market);
  $("#selected-price").textContent = pct(arr(market.outcomePrices)[index]);
  $("#ticket-outcome").textContent =
    marketLabel(market) + " · " + state.outcome;
  set(
    $("#outcome-tabs"),
    outcomes.map((outcome, i) =>
      el("button", {
        text: outcomeLabel(outcome),
        class: tokens[i] === token ? "selected" : "",
        onclick: () =>
          (location.hash = eventHref(state.event, market, tokens[i])),
      }),
    ),
  );
  $("#rules-text").textContent =
    market.description || state.event.description || "暂无规则说明";
  const source = safeUrl(market.resolutionSource);
  $("#rules-source").hidden = !source;
  if (source) $("#rules-source").href = source;
  $("#order-price").value = "";
  $("#order-quantity").value = "";
  $("#order-error").hidden = true;
  state.priceEdited = false;
  renderOutcomes();
  busy($("#book"));
  subscribe();
  updateTicket();
  void loadHistory();
  void loadSnapshot(token);
  renderDetailAccount();
}
function subscribe() {
  renderConnection();
  if (state.ws?.readyState === WebSocket.OPEN)
    state.ws.send(
      JSON.stringify({
        type: "subscribe",
        tokenIds: state.token ? [state.token] : [],
      }),
    );
}
function connectWs() {
  const ws = new WebSocket(
    (location.protocol === "https:" ? "wss:" : "ws:") +
      "//" +
      location.host +
      "/ws/market",
  );
  state.ws = ws;
  ws.onopen = () => {
    state.wsAttempt = 0;
    subscribe();
  };
  ws.onclose = () => {
    state.connected = false;
    renderConnection();
    setTimeout(connectWs, Math.min(15000, 500 * 2 ** state.wsAttempt++));
  };
  ws.onerror = () => {
    state.connected = false;
    renderConnection();
  };
  ws.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.type === "book" && message.tokenId === state.token) {
      state.book = message.data;
      state.lastBookReceived = Date.now();
      renderBook();
      updateTicket(false);
      renderConnection();
    }
    if (message.type === "connection") {
      state.connected = message.connected;
      renderConnection();
    }
    if (message.type === "account_changed") scheduleAccountRefresh();
    if (message.type === "error") toast(message.message);
  };
}
function renderConnection() {
  const channel = state.connected && state.ws?.readyState === WebSocket.OPEN;
  const live = channel && state.book?.source === "stream";
  $("#connection").textContent = state.token
    ? live
      ? "实时行情已连接"
      : state.book?.source === "snapshot"
        ? "快照行情"
        : "行情重连中"
    : "按需订阅行情";
  $("#connection").classList.toggle("live", live);
  if (state.token) {
    const age = Date.now() - (state.book?.updatedAt ?? 0);
    $("#book-status").textContent = state.book
      ? (live ? "实时" : "快照") + " · " + Math.floor(age / 1000) + " 秒前"
      : "等待行情";
    $("#book-status").classList.toggle("pending", !live || age > 60000);
  }
}
async function loadSnapshot(token) {
  const requestedAt = Date.now(),
    generation = state.detailGeneration;
  try {
    const book = await api("/api/book?tokenId=" + encodeURIComponent(token));
    if (state.token !== token || generation !== state.detailGeneration) return;
    if (!state.book || (state.lastBookReceived ?? 0) <= requestedAt)
      state.book = {
        ...book,
        mid: book.midpoint,
        updatedAt: Date.now(),
        source: "snapshot",
      };
    else
      state.book = {
        ...state.book,
        minOrderSize: book.minOrderSize,
        tickSize: state.book.tickSize ?? book.tickSize,
        negRisk: book.negRisk,
      };
    renderBook();
    updateTicket(false);
  } catch (error) {
    if (state.token === token && !state.book) showError($("#book"), error);
  }
}

function renderBook() {
  const book = state.book;
  if (!book) return;
  const bids = book.bids.slice(0, 8),
    asks = book.asks.slice(0, 8);
  const max = Math.max(
    ...bids.map((v) => v.size),
    ...asks.map((v) => v.size),
    1,
  );
  function side(levels, isAsk) {
    let total = 0;
    return el(
      "div",
      {},
      el(
        "div",
        { class: "book-head" },
        el("span", {
          class: isAsk ? "down" : "up",
          text: isAsk ? "卖盘 / 价格" : "买盘 / 价格",
        }),
        el("span", { text: "数量" }),
        el("span", { text: "累计" }),
      ),
      levels.length
        ? levels.map((v) => {
            total += v.size;
            return el(
              "button",
              {
                class: "book-row" + (isAsk ? " ask" : ""),
                style: "--depth:" + (v.size / max) * 100 + "%",
                title: "以 " + cents(v.price) + " 填入订单价格",
                onclick: () => {
                  $("#order-price").value = Number((v.price * 100).toFixed(6));
                  state.priceEdited = true;
                  updateEstimate();
                },
              },
              el("span", {
                class: isAsk ? "down" : "up",
                text: cents(v.price),
              }),
              el("span", { text: number(v.size) }),
              el("span", { text: number(total) }),
            );
          })
        : el("p", { class: "muted", text: "暂无挂单" }),
    );
  }
  set(
    $("#book"),
    el("div", { class: "book-columns" }, side(bids, false), side(asks, true)),
    el(
      "div",
      { class: "book-stats" },
      el("span", { text: "价差 " + cents(book.spread) }),
      el("span", { text: "最小 " + number(book.minOrderSize) + " 股" }),
      el("span", { text: "tick " + cents(book.tickSize) }),
    ),
  );
  set(
    $("#selected-price"),
    pct(book.mid ?? book.lastTradePrice),
    el("small", { text: state.outcome }),
  );
  renderConnection();
}
async function loadHistory(quiet = false) {
  const token = state.token,
    generation = ++state.historyGeneration;
  if (!token) return;
  if (!quiet) busy($("#chart"));
  $("#chart-hover").textContent = "";
  try {
    const points = await api(
      "/api/history?" +
        new URLSearchParams({ tokenId: token, interval: state.interval }),
    );
    if (generation !== state.historyGeneration || token !== state.token) return;
    drawChart(points);
  } catch (error) {
    if (generation === state.historyGeneration && !quiet)
      showError($("#chart"), error);
  }
}
function drawChart(raw) {
  const points = raw
    .filter((p) => Number.isFinite(p.price) && Number.isFinite(p.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp);
  if (points.length < 2) {
    empty($("#chart"), "此区间暂无足够的价格历史");
    return;
  }
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 620 220");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", state.outcome + "价格历史");
  const minT = points[0].timestamp,
    maxT = points.at(-1).timestamp;
  let minP = Math.min(...points.map((p) => p.price)),
    maxP = Math.max(...points.map((p) => p.price));
  const pad = Math.max(0.005, (maxP - minP) * 0.15);
  minP = Math.max(0, minP - pad);
  maxP = Math.min(1, maxP + pad);
  const x = (t) => 10 + ((t - minT) / Math.max(1, maxT - minT)) * 548,
    y = (p) => 185 - ((p - minP) / Math.max(0.0001, maxP - minP)) * 165;
  function add(tag, attrs, text) {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    if (text) n.textContent = text;
    svg.append(n);
    return n;
  }
  for (let i = 0; i < 4; i++) {
    const p = minP + ((maxP - minP) * i) / 3;
    add("line", { x1: 10, y1: y(p), x2: 560, y2: y(p), class: "grid-line" });
    add("text", { x: 570, y: y(p) + 3 }, pct(p));
  }
  add("path", {
    class: "price-line",
    d: points
      .map(
        (p, i) =>
          (i ? "L" : "M") +
          x(p.timestamp).toFixed(2) +
          " " +
          y(p.price).toFixed(2),
      )
      .join(" "),
  });
  add("text", { x: 10, y: 214 }, date(minT));
  add("text", { x: 450, y: 214 }, date(maxT));
  const marker = add("line", {
    x1: 0,
    x2: 0,
    y1: 10,
    y2: 190,
    stroke: "var(--muted)",
    visibility: "hidden",
  });
  svg.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect(),
      px = ((e.clientX - r.left) / r.width) * 620,
      t = minT + ((px - 10) / 548) * (maxT - minT);
    let nearest = points[0];
    for (const p of points)
      if (Math.abs(p.timestamp - t) < Math.abs(nearest.timestamp - t))
        nearest = p;
    marker.setAttribute("x1", x(nearest.timestamp));
    marker.setAttribute("x2", x(nearest.timestamp));
    marker.setAttribute("visibility", "visible");
    $("#chart-hover").textContent =
      date(nearest.timestamp) + " · " + pct(nearest.price);
  });
  svg.addEventListener("pointerleave", () => {
    marker.setAttribute("visibility", "hidden");
    $("#chart-hover").textContent = "";
  });
  set($("#chart"), svg);
}

function tradingReady() {
  return (
    state.trading?.connected &&
    state.trading?.enabled &&
    !state.trading?.unresolved?.length
  );
}
function updateTicket(resetPrice = true) {
  const market = state.market,
    book = state.book;
  const ready = tradingReady();
  $("#ticket-state").textContent = ready
    ? state.trading.closedOnly
      ? "仅可平仓"
      : "实盘已连接"
    : state.trading?.unresolved?.length
      ? "订单待核对"
      : "未连接";
  $("#connect-trading").hidden = Boolean(state.trading?.connected);
  $("#connect-trading").disabled = false;
  const inactive =
    !market ||
    market.closed ||
    market.archived ||
    market.acceptingOrders !== true;
  $("#preview-order").disabled =
    !ready ||
    inactive ||
    !book ||
    state.trading?.readiness?.regionBlocked ||
    (state.trading?.closedOnly && state.side === "BUY");
  $("#preview-order").textContent =
    "预览" + (state.side === "BUY" ? "买入" : "卖出") + "订单";
  $("#trade-notice").textContent = inactive
    ? "此市场暂不接受订单。"
    : state.trading?.unresolved?.length
      ? "有一笔订单结果待核对，请到“持仓与挂单”处理。"
      : !state.trading?.configured
        ? "尚未配置交易签名账户。可先看盘，点击右上角账户设置查看接入要求。"
        : !state.trading?.enabled
          ? "实盘交易开关未开启。"
          : !state.trading?.connected
            ? "连接账户后可以预览和提交订单。"
            : state.trading?.readiness?.regionBlocked
              ? "当前地区不允许交易。"
              : state.trading.closedOnly
                ? "账户当前仅允许卖出平仓。"
                : "订单将提交到真实账户。";
  if (book) {
    $("#order-price").step = String(book.tickSize * 100 || 0.1);
    $("#order-price").min = String(book.tickSize * 100 || 0.001);
    $("#order-price").max = String((1 - (book.tickSize || 0.00001)) * 100);
    if (!state.priceEdited && (resetPrice || !$("#order-price").value)) {
      const px = state.side === "BUY" ? book.bestAsk : book.bestBid;
      $("#order-price").value =
        px === undefined ? "" : Number((px * 100).toFixed(6));
    }
  }
  const position = state.positions.find((p) => p.tokenId === state.token);
  $("#ticket-position").textContent = position
    ? "当前持仓 " +
      number(position.size) +
      " 股 · 成本 " +
      cents(position.avgPrice)
    : "当前结果暂无持仓";
  updateEstimate();
}
function updateOrderKind() {
  const market = $("#order-kind").value === "market";
  const previous = $("#order-tif").value;
  const options = market
    ? [
        ["FAK", "FAK · 部分成交，余量取消"],
        ["FOK", "FOK · 必须全部成交"],
      ]
    : [
        ["GTC", "GTC · 撤销前有效"],
        ["GTD", "GTD · 指定到期"],
      ];
  set(
    $("#order-tif"),
    options.map(([value, label]) => el("option", { value, text: label })),
  );
  if (options.some((v) => v[0] === previous)) $("#order-tif").value = previous;
  $("#post-only-field").hidden = market;
  if (market) $("#order-post-only").checked = false;
  $("#expiry-field").hidden = $("#order-tif").value !== "GTD";
  $("#order-expiry").required = !$("#expiry-field").hidden;
  $("#price-label").textContent = market
    ? state.side === "BUY"
      ? "最高成交价（¢）"
      : "最低成交价（¢）"
    : "限价（¢）";
  const amount = market && state.side === "BUY";
  $("#quantity-label").textContent = amount
    ? "总花费上限（含费）"
    : "数量（股）";
  $("#quantity-unit").textContent = amount ? "pUSD" : "股";
  updateTicket();
}
function updateEstimate() {
  const quantity = Number($("#order-quantity").value),
    price = Number($("#order-price").value) / 100,
    amount = $("#order-kind").value === "market" && state.side === "BUY";
  const value = amount ? quantity : quantity * price;
  set(
    $("#order-estimate"),
    el("dt", {
      text:
        state.side === "BUY"
          ? "买入金额" + (amount ? "（含费上限）" : "（不含费）")
          : "卖出名义金额",
    }),
    el("dd", { text: Number.isFinite(value) ? money(value) : "--" }),
    el("dt", { text: "价格保护" }),
    el("dd", {
      text: (state.side === "BUY" ? "不高于 " : "不低于 ") + cents(price),
    }),
  );
}
function draftFromForm() {
  return {
    tokenId: state.token,
    conditionId: state.market?.conditionId,
    side: state.side,
    kind: $("#order-kind").value,
    price: Number($("#order-price").value) / 100,
    quantity: Number($("#order-quantity").value),
    timeInForce: $("#order-tif").value,
    postOnly: $("#order-post-only").checked,
    expiration:
      $("#order-tif").value === "GTD"
        ? Math.floor(new Date($("#order-expiry").value).getTime() / 1000)
        : undefined,
  };
}
function dialog(title, content, label, action) {
  $("#confirm-title").textContent = title;
  set($("#confirmation"), content);
  $("#confirm-error").hidden = true;
  $("#submit-confirm").textContent = label;
  $("#submit-confirm").disabled = false;
  confirmationAction = action;
  $("#confirm-dialog").showModal();
}
async function previewOrder(event) {
  event.preventDefault();
  $("#order-error").hidden = true;
  $("#preview-order").disabled = true;
  const draft = draftFromForm();
  try {
    const preview = await post("preview", draft);
    if (state.token !== draft.tokenId || state.side !== draft.side) {
      toast("选择已改变，请重新预览当前订单");
      return;
    }
    const buy = draft.side === "BUY";
    const description = el(
      "div",
      {},
      el("p", { class: "confirmation-title", text: preview.title }),
      el(
        "dl",
        { class: "estimate" },
        el("dt", { text: "交易钱包" }),
        el("dd", { class: "mono wallet-address", text: preview.wallet }),
        el("dt", { text: "方向 / 结果" }),
        el("dd", {
          text: (buy ? "买入 " : "卖出 ") + outcomeLabel(preview.outcome),
        }),
        el("dt", { text: "订单类型" }),
        el("dd", {
          text:
            (draft.kind === "limit" ? "限价 " : "市价 ") +
            draft.timeInForce +
            (draft.postOnly ? " · 只挂单" : ""),
        }),
        el("dt", {
          text: draft.kind === "market" && buy ? "总花费上限" : "数量",
        }),
        el("dd", {
          text:
            draft.kind === "market" && buy
              ? money(draft.quantity)
              : number(draft.quantity) + " 股",
        }),
        el("dt", { text: buy ? "最高价格" : "最低价格" }),
        el("dd", { text: cents(draft.price) }),
        el("dt", { text: "当前可用余额" }),
        el("dd", { text: money(preview.balance) }),
        el("dt", { text: "当前可卖股数" }),
        el("dd", { text: number(preview.availableShares) + " 股" }),
        el("dt", { text: "盘口预估可成交" }),
        el("dd", { text: number(preview.estimate.shares) + " 股" }),
      ),
      el("p", {
        class: "inline-note",
        text: "预览有效期 30 秒。成交量与均价会随盘口变化；限价单名义金额不含手续费，市价买入的总花费上限包含手续费。",
      }),
    );
    dialog(
      "确认" + (buy ? "买入" : "卖出"),
      description,
      "确认" + (buy ? "买入" : "卖出") + " " + preview.outcome,
      async () => {
        save("poly:pending-order", preview.id);
        try {
          const result = await post("confirm", { id: preview.id });
          save("poly:pending-order", null);
          showOrderResult(result);
          $("#confirm-dialog").close();
        } catch (error) {
          if (
            [
              "order_unknown",
              "request_timeout",
              "worker_stopped",
              "worker_unavailable",
            ].includes(error.code) ||
            error.name === "TimeoutError"
          ) {
            confirmationAction = async () => {
              const result = await api(
                "/api/trading/result?id=" + encodeURIComponent(preview.id),
              );
              if (!result)
                throw new Error("暂时没有确定结果，请先核对挂单和成交");
              save("poly:pending-order", null);
              showOrderResult(result);
              $("#confirm-dialog").close();
            };
            $("#submit-confirm").textContent = "查看提交结果";
          } else save("poly:pending-order", null);
          throw error;
        } finally {
          void refreshTrading();
          void loadOrders();
          void loadAccount();
        }
      },
    );
  } catch (error) {
    $("#order-error").hidden = false;
    $("#order-error").textContent = error.message;
  } finally {
    updateTicket(false);
  }
}
function showOrderResult(result) {
  if (!result.ok) {
    toast("订单未接受：" + result.message);
    return;
  }
  const labels = {
    live: "已挂单",
    matched: "已撮合，等待结算",
    delayed: "已接受，等待延迟撮合",
    unmatched: "未成交",
  };
  toast((labels[result.status] ?? result.status) + " · " + result.orderId);
  $("#order-quantity").value = "";
}
async function refreshTrading() {
  try {
    state.trading = await api("/api/trading/status");
  } catch (error) {
    state.trading = { configured: false, enabled: false, error: error.message };
  }
  updateTicket(false);
  renderUnresolved();
}
async function connectTrading() {
  const buttons = [$("#connect-trading"), $("#settings-connect")];
  buttons.forEach((b) => (b.disabled = true));
  try {
    state.trading = await post("connect");
    toast("账户检查完成");
    showSettings();
    void loadOrders();
    void loadAccount();
  } catch (error) {
    await refreshTrading();
    state.trading.error = error.message;
    showSettings();
  } finally {
    buttons.forEach((b) => (b.disabled = false));
    updateTicket();
  }
}
function showSettings() {
  const s = state.trading,
    r = s?.readiness;
  const checks = [
    ["Session Key", s?.configured ? "本机已配置" : "等待填写"],
    ["交易开关", s?.enabled ? "已开启" : "未开启"],
    ["API 认证", s?.connected ? "已连接" : "未连接"],
  ];
  if (r)
    checks.push(
      ["账户余额", money(r.balance) + " pUSD"],
      ["可用余额", money(r.availableBalance) + " pUSD（已扣除本签名账户挂单）"],
      ["买入授权", r.collateralApproved ? "已授权" : "需在官网完成"],
      ["当前挂单", r.openOrders + " 笔"],
      ["地区检查", r.regionBlocked ? "当前地区不可交易" : "通过"],
      ["账户模式", r.closedOnly ? "仅允许平仓" : "正常"],
    );
  set(
    $("#settings-content"),
    el("p", {
      class: "inline-note",
      text: "看盘钱包：" + (state.config.walletAddress ?? "尚未设置"),
    }),
    s?.account
      ? el("p", { class: "inline-note", text: "签名地址：" + s.account.signer })
      : null,
    table(
      ["检查项目", "状态"],
      checks.map(([label, value]) => el("tr", {}, cell(label), cell(value))),
    ),
    s?.error ? el("p", { class: "error", text: s.error }) : null,
    r
      ? el("p", {
          class: "inline-note",
          text: r.regionBlocked
            ? "当前地区不允许交易。"
            : r.closedOnly
              ? "该账户目前只能卖出平仓。"
              : r.canBuy
                ? "买入条件已通过。下单时会再次核对盘口、余额和授权。"
                : "连接成功；买入仍需足够的可用余额和交易授权。",
        })
      : null,
    el(
      "ol",
      { class: "setup-list" },
      el(
        "li",
        {},
        "在本机 ",
        el("code", { text: ".env.trading" }),
        " 填写已获授权的 Session Key：",
        el("code", { text: "POLYMARKET_SIGNER_PRIVATE_KEY" }),
        "。",
      ),
      el(
        "li",
        {},
        "钱包沿用 .env 的地址；设置 ",
        el("code", { text: "POLYMARKET_ENABLE_TRADING=1" }),
        "。",
      ),
      el(
        "li",
        {},
        "保存文件后点击“检查并连接”，无需重启。已连接后更换密钥或账户需重启服务。",
      ),
    ),
    el("p", {
      class: "inline-note",
      text: "已有授权的 Session Key 可直接连接，无需再次申请 Builder 管理权限。密钥只填写在本机文件中。",
    }),
    el("a", {
      href: "https://docs.polymarket.com/trading/session-keys",
      target: "_blank",
      rel: "noopener noreferrer",
      text: "官方 Session Key 说明 ↗",
    }),
  );
  $("#settings-connect").disabled = false;
  $("#settings-connect").textContent = s?.connected
    ? "重新检查账户"
    : "检查并连接";
  if (!$("#settings-dialog").open) $("#settings-dialog").showModal();
}
let accountRefreshing = false,
  ordersRefreshing = false,
  accountTimer;
function scheduleAccountRefresh() {
  clearTimeout(accountTimer);
  accountTimer = setTimeout(() => {
    void loadAccount();
    void loadOrders();
  }, 800);
}
async function loadAccount() {
  if (accountRefreshing) return;
  accountRefreshing = true;
  try {
    const data = await api("/api/positions");
    state.positions = data.open ?? [];
    state.accountError = null;
    renderPositions($("#positions"), state.positions);
    renderPositions($("#redeemable"), data.redeemable ?? []);
    $("#redeemable-count").textContent = String(data.redeemable?.length ?? 0);
    const sum = (key) =>
      state.positions.reduce((a, p) => a + Number(p[key] ?? 0), 0);
    set(
      $("#account-summary"),
      [
        ["当前持仓", state.positions.length + " 个"],
        ["持仓市值", money(sum("currentValue"))],
        ["持仓总成本", money(sum("totalCost"))],
        ["未实现盈亏", money(sum("unrealizedPnl"))],
      ].map(([label, value]) =>
        el(
          "div",
          { class: "metric" },
          el("span", { text: label }),
          el("strong", { text: value }),
        ),
      ),
    );
    renderDetailAccount();
    updateTicket(false);
  } catch (error) {
    state.accountError = error.message;
    showError($("#positions"), error);
    renderDetailAccount();
  } finally {
    accountRefreshing = false;
  }
}
function positionLink(p) {
  return el("a", {
    href: p.eventSlug
      ? "#event/" +
        encodeURIComponent(p.eventSlug) +
        "?token=" +
        encodeURIComponent(p.tokenId)
      : "#account",
    text: p.title,
    onclick: (e) => {
      e.preventDefault();
      void openPosition(p);
    },
  });
}
async function openPosition(p) {
  try {
    if (p.eventSlug) {
      const event = await api(
        "/api/event?slug=" + encodeURIComponent(p.eventSlug),
      );
      const market = event.markets?.find((m) =>
        arr(m.clobTokenIds).includes(p.tokenId),
      );
      location.hash = eventHref(event, market, p.tokenId);
      return;
    }
    const market = await api(
      "/api/market?conditionId=" + encodeURIComponent(p.conditionId),
    );
    const event = market.events?.[0];
    if (event?.slug) location.hash = eventHref(event, market, p.tokenId);
    else toast("此持仓缺少事件关联，请按市场名称搜索");
  } catch (error) {
    toast(error.message);
  }
}
function renderPositions(node, positions) {
  if (!state.config.walletAddress) {
    empty(node, "尚未设置看盘钱包地址。");
    return;
  }
  if (!positions.length) {
    empty(node, "这里暂无持仓");
    return;
  }
  set(
    node,
    table(
      ["市场 / 结果", "数量", "均价", "现价", "市值", "盈亏"],
      positions.map((p) =>
        el(
          "tr",
          {},
          cell(
            el(
              "div",
              {},
              positionLink(p),
              el("div", { class: "muted", text: outcomeLabel(p.outcome) }),
            ),
          ),
          cell(number(p.size), "num"),
          cell(cents(p.avgPrice), "num"),
          cell(cents(p.currentPrice), "num"),
          cell(money(p.currentValue), "num"),
          cell(money(p.totalPnl), "num " + (p.totalPnl >= 0 ? "up" : "down")),
        ),
      ),
    ),
  );
}
async function loadOrders() {
  if (ordersRefreshing) return;
  ordersRefreshing = true;
  try {
    await refreshTrading();
    if (!state.trading?.connected) {
      state.orders = [];
      state.ordersError = "连接交易账户后查看当前签名账户的挂单。";
    } else {
      state.orders = await api("/api/trading/orders");
      state.ordersError = null;
    }
    renderOrders($("#orders"), state.orders);
    renderDetailAccount();
  } catch (error) {
    state.ordersError = error.message;
    showError($("#orders"), error);
    renderDetailAccount();
  } finally {
    ordersRefreshing = false;
  }
}
function renderOrders(node, orders) {
  if (state.ordersError) {
    empty(node, state.ordersError);
    return;
  }
  if (!orders.length) {
    empty(node, "暂无挂单");
    return;
  }
  set(
    node,
    table(
      ["结果 / 订单", "方向", "价格", "数量 / 已成交", "类型", "操作"],
      orders.map((o) =>
        el(
          "tr",
          {},
          cell(
            el(
              "div",
              {},
              el("span", { text: outcomeLabel(o.outcome) }),
              el("div", { class: "muted mono", text: o.id.slice(0, 14) + "…" }),
            ),
          ),
          cell(
            o.side === "BUY" ? "买入" : "卖出",
            o.side === "BUY" ? "up" : "down",
          ),
          cell(cents(o.price), "num"),
          cell(number(o.originalSize) + " / " + number(o.sizeMatched), "num"),
          cell(o.orderType),
          cell(
            el("button", {
              class: "danger",
              text: "撤单",
              onclick: () => confirmCancel([o]),
            }),
          ),
        ),
      ),
    ),
  );
}
function renderDetailAccount() {
  if (state.view !== "detail") return;
  if (state.accountError)
    showError($("#detail-positions"), new Error(state.accountError));
  else
    renderPositions(
      $("#detail-positions"),
      state.positions.filter(
        (p) => p.conditionId === state.market?.conditionId,
      ),
    );
  renderOrders(
    $("#detail-orders"),
    state.orders.filter((o) => o.conditionId === state.market?.conditionId),
  );
}
function confirmCancel(orders) {
  if (!orders.length) {
    toast("没有可撤销的挂单");
    return;
  }
  const ids = orders.map((o) => o.id);
  dialog(
    "确认撤单",
    el("p", {
      text: "撤销当前列表中的 " + ids.length + " 笔挂单。已成交部分不会撤回。",
    }),
    "确认撤销 " + ids.length + " 笔",
    async () => {
      const result = await post("cancel", { ids });
      const failed = Object.keys(
        result.notCanceled ?? result.not_canceled ?? {},
      ).length;
      toast(
        "已撤销 " +
          (result.canceled?.length ?? 0) +
          " 笔" +
          (failed ? "，" + failed + " 笔未撤销" : ""),
      );
      $("#confirm-dialog").close();
      void loadOrders();
    },
  );
}
function renderUnresolved() {
  const entries = state.trading?.unresolved ?? [];
  set(
    $("#unresolved"),
    entries.map((entry) =>
      el(
        "div",
        { class: "error" },
        el("p", {
          text:
            "有一笔订单结果不确定（" +
            date(entry.at / 1000) +
            "）。请核对本终端与官网的挂单、成交和持仓。",
        }),
        el("button", {
          text: "我已核对这笔订单",
          onclick: () =>
            dialog(
              "确认已人工核对",
              el("p", {
                text: "只有确认这笔请求的实际成交和挂单情况后再继续。此操作不会撤单，也不会重新下单，只解除新订单锁定。",
              }),
              "已核对，解除锁定",
              async () => {
                state.trading = await post("acknowledge", { id: entry.id });
                save("poly:pending-order", null);
                $("#confirm-dialog").close();
                renderUnresolved();
                updateTicket();
              },
            ),
        }),
      ),
    ),
  );
}
async function loadActivity(reset) {
  try {
    const page = await api(
      "/api/activity" +
        (!reset && state.activityCursor
          ? "?cursor=" + encodeURIComponent(state.activityCursor)
          : ""),
    );
    state.activity = reset ? page.data : [...state.activity, ...page.data];
    state.activityCursor = page.nextCursor;
    $("#more-activity").hidden = !page.hasMore || !page.nextCursor;
    if (!state.activity.length) {
      empty($("#activity"), "暂无账户活动");
      return;
    }
    set(
      $("#activity"),
      table(
        ["时间", "类型", "市场", "结果", "数量", "金额"],
        state.activity.map((a) =>
          el(
            "tr",
            {},
            cell(date(a.timestamp)),
            cell(a.type),
            cell(a.title),
            cell(outcomeLabel(a.outcome)),
            cell(number(a.size), "num"),
            cell(money(a.usdcSize), "num"),
          ),
        ),
      ),
    );
  } catch (error) {
    showError($("#activity"), error);
  }
}
let tradesLoading = false;
async function loadTrades(reset) {
  if (tradesLoading) return;
  tradesLoading = true;
  try {
    const page = await api(
      "/api/trades" +
        (!reset && state.tradesCursor
          ? "?cursor=" + encodeURIComponent(state.tradesCursor)
          : ""),
    );
    state.trades = reset ? page.data : [...state.trades, ...page.data];
    state.tradesCursor = page.nextCursor;
    $("#more-trades").hidden = !page.hasMore || !page.nextCursor;
    if (!state.trades.length) {
      empty($("#trades"), "暂无成交");
      return;
    }
    set(
      $("#trades"),
      table(
        ["时间", "市场", "结果", "方向", "价格", "数量"],
        state.trades.map((t) =>
          el(
            "tr",
            {},
            cell(date(t.timestamp)),
            cell(t.title),
            cell(outcomeLabel(t.outcome)),
            cell(
              t.side === "BUY" ? "买入" : "卖出",
              t.side === "BUY" ? "up" : "down",
            ),
            cell(cents(t.price), "num"),
            cell(number(t.size), "num"),
          ),
        ),
      ),
    );
  } catch (error) {
    showError($("#trades"), error);
  } finally {
    tradesLoading = false;
  }
}

$("#categories").addEventListener("click", (e) => {
  const button = e.target.closest("[data-category]");
  if (button) selectCategory(button.dataset.category);
});
$("#search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  state.query = $("#search").value.trim();
  setSearchContext();
  void loadMarkets(true);
});
$("#sort").addEventListener("change", () => {
  state.sort = $("#sort").value;
  void loadMarkets(true);
});
$("#refresh-markets").addEventListener("click", () => loadMarkets(true));
$("#load-more").addEventListener("click", () => loadMarkets(false));
$("#favorite-detail").addEventListener("click", () => {
  if (state.event) toggleFavorite(state.event);
});
$("#outcome-filter").addEventListener("input", renderOutcomes);
$("#intervals").addEventListener("click", (e) => {
  const button = e.target.closest("[data-interval]");
  if (!button) return;
  state.interval = button.dataset.interval;
  for (const b of all("#intervals button"))
    b.classList.toggle("selected", b === button);
  void loadHistory();
});
$("#side-tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-side]");
  if (!b) return;
  state.side = b.dataset.side;
  state.priceEdited = false;
  for (const n of all("#side-tabs button"))
    n.classList.toggle("selected", n === b);
  updateOrderKind();
});
$("#order-kind").addEventListener("change", () => {
  state.priceEdited = false;
  updateOrderKind();
});
$("#order-tif").addEventListener("change", () => {
  $("#expiry-field").hidden = $("#order-tif").value !== "GTD";
  $("#order-expiry").required = !$("#expiry-field").hidden;
});
$("#order-price").addEventListener("input", () => {
  state.priceEdited = true;
  updateEstimate();
});
$("#order-quantity").addEventListener("input", updateEstimate);
$("#quick-sizes").addEventListener("click", (e) => {
  const b = e.target.closest("[data-size]");
  if (b) {
    $("#order-quantity").value = b.dataset.size;
    updateEstimate();
  }
});
$("#order-form").addEventListener("submit", previewOrder);
$("#connect-trading").addEventListener("click", connectTrading);
$("#settings-connect").addEventListener("click", connectTrading);
$("#settings").addEventListener("click", () => {
  void refreshTrading().then(showSettings);
});
$("#abort-confirm").addEventListener("click", () =>
  $("#confirm-dialog").close(),
);
$("#submit-confirm").addEventListener("click", async () => {
  if (!confirmationAction) return;
  $("#submit-confirm").disabled = true;
  $("#abort-confirm").disabled = true;
  $("#confirm-error").hidden = true;
  try {
    await confirmationAction();
  } catch (error) {
    $("#confirm-error").textContent = error.message;
    $("#confirm-error").hidden = false;
  } finally {
    $("#submit-confirm").disabled = false;
    $("#abort-confirm").disabled = false;
  }
});
$("#confirm-dialog").addEventListener("cancel", (e) => {
  if ($("#submit-confirm").disabled) e.preventDefault();
});
$("#refresh-account").addEventListener("click", () => {
  void loadAccount();
  void loadOrders();
  void loadActivity(true);
});
$("#refresh-detail-account").addEventListener("click", () => {
  void loadAccount();
  void loadOrders();
});
$("#cancel-visible").addEventListener("click", () =>
  confirmCancel(state.orders),
);
$("#more-activity").addEventListener("click", () => loadActivity(false));
$("#refresh-trades").addEventListener("click", () => {
  state.browseTrades = false;
  void loadTrades(true);
});
$("#more-trades").addEventListener("click", () => {
  state.browseTrades = true;
  void loadTrades(false);
});
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $("#theme").textContent = theme === "dark" ? "浅色" : "深色";
}
applyTheme(readSaved("poly:theme:v2", "light"));
$("#theme").addEventListener("click", () => {
  const theme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  save("poly:theme:v2", theme);
  applyTheme(theme);
});
window.addEventListener("hashchange", route);
setInterval(() => {
  if (document.hidden) return;
  renderConnection();
  if (state.view === "trades" && !state.browseTrades) void loadTrades(true);
  if (state.view === "detail" || state.view === "account") {
    void loadOrders();
  }
}, 10000);
setInterval(() => {
  if (document.hidden) return;
  if (state.token) {
    void loadSnapshot(state.token);
    void loadHistory(true);
  }
  if (state.view === "detail" || state.view === "account") void loadAccount();
}, 30000);
$("#language").value = marketLocale;
$("#language").addEventListener("change", () => {
  save("poly:locale", $("#language").value);
  location.reload();
});
$("#recurrence").value = state.recurrence;
$("#recurrence").addEventListener("change", () => {
  state.recurrence = $("#recurrence").value;
  void loadMarkets(true);
});
setInterval(() => {
  if (!document.hidden && state.view === "markets") void categories();
}, 300000);
async function init() {
  $("#search").value = state.query;
  $("#sort").value = state.sort;
  setSearchContext();
  try {
    state.config = await api("/api/config");
    $("#settings").textContent = state.config.walletAddress
      ? state.config.walletAddress.slice(0, 6) +
        "…" +
        state.config.walletAddress.slice(-4)
      : "账户设置";
  } catch (error) {
    toast(error.message);
  }
  connectWs();
  void categories();
  void refreshTrading();
  await route();
  const pending = readSaved("poly:pending-order", null);
  if (pending) {
    try {
      const result = await api(
        "/api/trading/result?id=" + encodeURIComponent(pending),
      );
      if (result) {
        showOrderResult(result);
        save("poly:pending-order", null);
      } else toast("有一次提交尚未确认，请先核对挂单和成交");
    } catch (error) {
      toast(error.message);
    }
  }
}
void init();
