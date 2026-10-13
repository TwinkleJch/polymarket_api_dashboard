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
        year: "numeric",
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
function stamp(button) {
  const time = button.querySelector(".refresh-time");
  if (time)
    time.textContent = new Date().toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
}
function refreshing(button, work) {
  if (button.dataset.busy === "1") return Promise.resolve();
  const label = [...button.childNodes].find((node) => node.nodeType === 3);
  const original = label?.textContent ?? "";
  button.dataset.busy = "1";
  button.disabled = true;
  // 只改原有文字，不往按钮里插新节点，否则每点一次就多一段「刷新中」。
  if (label) label.textContent = "刷新中 ";
  const spin = el("span", { class: "spin", "aria-hidden": "true" });
  button.insertBefore(spin, button.querySelector(".refresh-time"));
  return Promise.resolve()
    .then(work)
    .then(
      (value) => {
        stamp(button);
        return value;
      },
      (error) => {
        stamp(button);
        throw error;
      },
    )
    .finally(() => {
      spin.remove();
      if (label) label.textContent = original;
      button.disabled = false;
      delete button.dataset.busy;
    });
}
function table(headers, rows) {
  const numeric = headers.map((_, index) =>
    rows.some((row) => row.children[index]?.classList.contains("num")),
  );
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
          headers.map((h, index) =>
            el("th", { class: numeric[index] ? "num" : "", text: h }),
          ),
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
function sideClass(value) {
  const key = String(value).toLowerCase();
  if (key === "yes" || key === "up" || key === "over") return "up";
  if (key === "no" || key === "down" || key === "under") return "down";
  return "";
}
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
  deadline: ["", "2026-11-01", "2026-12-01", "2027-01-01"].includes(
    browse?.deadline,
  )
    ? browse.deadline
    : "2026-11-01",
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
  activityPage: 0,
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
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error ?? data.detail ?? "请求失败");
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
function parsePolymarketMarketUrl(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw.length > 2048) throw new Error("请粘贴完整的 Polymarket 市场链接");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("链接格式无效，请粘贴 https://polymarket.com/zh/event/.../... 链接");
  }
  if (url.protocol !== "https:" || !["polymarket.com", "www.polymarket.com"].includes(url.hostname.toLowerCase()))
    throw new Error("只接受 Polymarket 官方 https 链接");
  const parts = url.pathname.split("/").filter(Boolean);
  const eventIndex = parts.indexOf("event");
  const eventSlug = eventIndex >= 0 ? parts[eventIndex + 1] : "";
  const marketSlug = eventIndex >= 0 ? parts[eventIndex + 2] : "";
  // 官网事件页只有 /event/{slug} 一段；具体市场才会再带一段市场名。
  if (!eventSlug || !/^[a-z0-9-]+$/.test(eventSlug))
    throw new Error("链接格式无效，请粘贴 https://polymarket.com/zh/event/... 链接");
  if (marketSlug && !/^[a-z0-9-]+$/.test(marketSlug))
    throw new Error("链接中的市场名称无效，请重新从 Polymarket 复制");
  return { eventSlug, marketSlug };
}
async function openMarketUrl(value) {
  const { eventSlug, marketSlug } = parsePolymarketMarketUrl(value);
  const event = await api("/api/event?slug=" + encodeURIComponent(eventSlug));
  const markets = event.markets ?? [];
  // 只给了事件链接时，优先定位到还在交易的市场，否则取第一个。
  const market = marketSlug
    ? markets.find((item) => item.slug === marketSlug)
    : (markets.find((item) => !item.closed && item.active !== false) ??
      markets[0]);
  if (!market) throw new Error("找不到这个市场，可能已下架或链接已变化");
  const token = arr(market.clobTokenIds)[0];
  if (!token) throw new Error("这个市场暂时没有可交易的结果 token");
  location.hash = eventHref(event, market, token);
}
function marketLabel(market, event = state.event) {
  const label =
    market.groupItemTitle ||
    (event?.markets?.length === 1 ? event.title : market.question);
  // 官网分组名的日期格式不统一，有的是“10 月 12 日”，有的是“10月13日”。
  // 空格既会出现在数字前面，也会出现在数字后面，两个方向都去掉。
  return String(label ?? "")
    .replace(/(\d)\s+([年月日时分秒])/g, "$1$2")
    .replace(/([年月日时分秒])\s+(\d)/g, "$1$2");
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
    deadline: state.deadline,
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
        .map((r) => r.value)
        .filter((event) => beforeDeadline(event, state.deadline));
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed) toast(failed + " 个自选市场加载失败，收藏已保留，请刷新重试");
    } else if (state.query) {
      const data = await api(
        "/api/search?" +
          new URLSearchParams({ q: state.query, page: String(state.page) }),
      );
      events = (data.events ?? []).filter((event) =>
        beforeDeadline(event, state.deadline),
      );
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
            ...(state.deadline ? { endBefore: state.deadline } : {}),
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
    stamp($("#refresh-markets"));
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
    : ["markets", "favorites", "account", "wallet", "trades", "fees"].includes(
          pathname,
        )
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
    void loadActivity(true);
  } else if (state.view === "account") {
    void loadAccount();
    void loadOrders();
    void loadActivity(true);
  } else if (state.view === "wallet") {
    void loadDeposit();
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
    void loadComments(event, generation);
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
  // 已结束、下架或停用的市场不进结果列表，避免和仍在交易的混在一起。
  const open = (state.event?.markets ?? [])
    .filter((m) => !m.closed && !m.archived && m.active !== false)
    .sort((a, b) => {
      // 按截止日期从近到远；没有日期的放在最后，保持原顺序。
      const ta = Date.parse(a.endDate ?? ""),
        tb = Date.parse(b.endDate ?? "");
      return (Number.isNaN(ta) ? Infinity : ta) - (Number.isNaN(tb) ? Infinity : tb);
    });
  const markets = open.filter((m) =>
    marketLabel(m).toLowerCase().includes(query),
  );
  $("#outcomes-count").textContent = String(open.length);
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
        // 中间价由后端按最优买卖价算好放在 mid。上游不给 midpoint，
        // 再赋一次会把算好的值覆盖成空，大号价格就退回到一笔旧成交。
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
    const r = svg.getBoundingClientRect();
    // 图按比例居中，四周有空白。鼠标要按曲线的实际边界算，不能按整张图的宽高。
    const scale = Math.min(r.width / 620, r.height / 220);
    if (scale <= 0) return;
    const px = (e.clientX - r.left - (r.width - 620 * scale) / 2) / scale,
      py = (e.clientY - r.top - (r.height - 220 * scale) / 2) / scale,
      t = minT + ((px - 10) / 548) * (maxT - minT),
      price = minP + ((185 - py) / 165) * (maxP - minP);
    let nearest = points[0],
      best = Infinity;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i],
        b = points[i + 1];
      const span = b.timestamp - a.timestamp || 1,
        f = Math.min(1, Math.max(0, (t - a.timestamp) / span)),
        dx = x(a.timestamp) + (x(b.timestamp) - x(a.timestamp)) * f - px,
        dy = y(a.price) + (y(b.price) - y(a.price)) * f - py,
        d = dx * dx + dy * dy;
      if (d < best) {
        best = d;
        nearest = Math.abs(a.timestamp - t) <= Math.abs(b.timestamp - t) ? a : b;
      }
    }
    marker.setAttribute("x1", px);
    marker.setAttribute("x2", px);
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
function renderTradeChecks() {
  const node = $("#trade-checks");
  if (!node) return;
  const market = state.market,
    book = state.book,
    trading = state.trading,
    readiness = trading?.readiness;
  const marketOk = Boolean(
    market &&
      !market.closed &&
      !market.archived &&
      market.active !== false &&
      market.acceptingOrders === true,
  );
  const bookPrice = state.side === "BUY" ? book?.bestAsk : book?.bestBid;
  const bookOk = Number.isFinite(Number(bookPrice)) && Number(bookPrice) > 0;
  const accountOk = Boolean(
    trading?.connected && trading.enabled && !trading.unresolved?.length,
  );
  const checks = [
    {
      label: "市场",
      state: !market ? "wait" : marketOk ? "ok" : "bad",
      value: !market ? "等待选择" : marketOk ? "接受订单" : "已关闭或不可交易",
    },
    {
      label: "手续费",
      state: market ? "ok" : "wait",
      value: market ? feeText(market.feeSchedule) : "等待选择",
    },
    {
      label: "盘口",
      state: !book ? "wait" : bookOk ? "ok" : "bad",
      value: !book
        ? "等待行情"
        : bookOk
          ? "可用 " + cents(bookPrice)
          : "暂无可成交报价",
    },
    {
      label: "账户",
      state: !trading ? "wait" : accountOk ? "ok" : "bad",
      value: !trading
        ? "等待检查"
        : !trading.configured
          ? "未配置"
          : !trading.enabled
            ? "交易开关未开启"
            : trading.unresolved?.length
              ? "有待核对订单"
              : trading.connected
                ? "已连接"
                : "未连接",
    },
    {
      label: "地区",
      state: !readiness ? "wait" : readiness.regionBlocked ? "bad" : "ok",
      value: !readiness
        ? "连接账户后检查"
        : readiness.regionBlocked
          ? "API 不可用"
          : "通过",
    },
    {
      label: "余额 / 授权",
      state: !readiness
        ? "wait"
        : readiness.collateralApproved && readiness.availableBalance > 0
          ? "ok"
          : "bad",
      value: !readiness
        ? "连接账户后检查"
        : readiness.collateralApproved && readiness.availableBalance > 0
          ? money(readiness.availableBalance) + " 可用"
          : readiness.collateralApproved
            ? "余额不足"
            : "未授权",
    },
  ];
  set(
    node,
    checks.map((check) =>
      el(
        "div",
        { class: "trade-check " + check.state },
        el("span", { class: "trade-check-label", text: check.label }),
        el("span", { class: "trade-check-value", text: check.value }),
      ),
    ),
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
    // 市价单的价格是保护价，固定 99.9，不随盘口覆盖；限价单才跟盘口。
    if (isMarketOrder()) {
      if (!$("#order-price").value) $("#order-price").value = "99.9";
    } else if (
      !state.priceEdited &&
      (resetPrice || !$("#order-price").value)
    ) {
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
  renderTradeChecks();
}
function isMarketOrder() {
  return $("#order-kind .selected")?.dataset.kind === "market";
}
function updateOrderKind() {
  const market = isMarketOrder();
  const allowed = market ? ["FAK", "FOK"] : ["GTC", "GTD"];
  for (const option of $("#order-tif").options)
    option.hidden = !allowed.includes(option.value);
  if (!allowed.includes($("#order-tif").value))
    $("#order-tif").value = allowed[0];
  // 用占位隐藏，切换时表单高度不变。
  $("#post-only-field").classList.toggle("slot-hidden", market);
  if (market) $("#order-post-only").checked = false;
  $("#expiry-field").classList.toggle(
    "slot-hidden",
    $("#order-tif").value !== "GTD",
  );
  $("#order-expiry").required = !$("#expiry-field").classList.contains(
    "slot-hidden",
  );
  $("#price-label").textContent = market
    ? state.side === "BUY"
      ? "最高成交价（¢）"
      : "最低成交价（¢）"
    : "限价（¢）";
  if (market) $("#order-price").value = "99.9";
  const amount = market && state.side === "BUY";
  $("#quantity-label").textContent = amount
    ? "总花费上限（含费）"
    : "数量（股）";
  $("#quantity-unit").textContent = amount ? "pUSD" : "股";
  updateEstimate();
}
function updateEstimate() {
  const quantity = Number($("#order-quantity").value),
    price = Number($("#order-price").value) / 100,
    amount = isMarketOrder() && state.side === "BUY";
  const value = amount ? quantity : quantity * price;
  $("#estimate-label").textContent =
    state.side === "BUY"
      ? "买入金额" + (amount ? "（含费上限）" : "（不含费）")
      : "卖出名义金额";
  $("#estimate-value").textContent = Number.isFinite(value) ? money(value) : "--";
  $("#estimate-guard").textContent =
    (state.side === "BUY" ? "不高于 " : "不低于 ") + cents(price);
}
function draftFromForm() {
  return {
    tokenId: state.token,
    conditionId: state.market?.conditionId,
    side: state.side,
    kind: isMarketOrder() ? "market" : "limit",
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
          // 现金只在重新检查账户时重读，status 返回的是上次的余额。
          void connectTrading(false);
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
  // 已撮合的记录写入活动接口要几秒，到点再取一次，不用手动刷新。
  if (result.status === "matched" || result.status === "delayed")
    setTimeout(() => {
      void loadActivity(true);
    }, 4000);
}
let fundsLoading = false;
async function loadHeaderFunds() {
  if (fundsLoading) return;
  fundsLoading = true;
  try {
    const [positions, trading] = await Promise.all([
      api("/api/positions").catch(() => null),
      api("/api/trading/status").catch(() => null),
    ]);
    const readiness = trading?.readiness;
    const positionValue = (positions?.open ?? []).reduce(
      (sum, position) => sum + Number(position.currentValue ?? 0),
      0,
    );
    $("#header-portfolio").textContent =
      readiness && positions ? money(readiness.balance + positionValue) : "—";
    $("#header-cash").textContent = readiness ? money(readiness.balance) : "—";
  } finally {
    fundsLoading = false;
  }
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
async function connectTrading(interactive = true) {
  const buttons = [$("#connect-trading"), $("#settings-connect")];
  buttons.forEach((b) => (b.disabled = true));
  try {
    state.trading = await post("connect");
    if (interactive) {
      toast("账户检查完成");
      showSettings();
    }
    void loadOrders();
    void loadAccount();
    void loadActivity(true);
    void loadHeaderFunds();
    if (state.view === "wallet") void loadDeposit();
  } catch (error) {
    await refreshTrading();
    state.trading.error = error.message;
    if (interactive) showSettings();
    else toast("交易账户连接失败：" + error.message);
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
    void connectTrading(false);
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
    // 挂单的市场名来自持仓，持仓回来后补一次。
    renderOrders($("#orders"), state.orders);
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
// 官网手续费按 fee = 成交额 × 费率 × (1 - 成交价) 收，只收吃单的一方。
// 费率在 50¢ 时费用最高，价格越靠近 0 或 1 越低。
function feeText(schedule) {
  const rate = Number(schedule?.rate);
  if (!Number.isFinite(rate) || rate <= 0) return "免手续费";
  const who = schedule?.takerOnly === false ? "挂单与吃单均收费" : "仅吃单收费";
  return "费率 " + Number((rate * 100).toFixed(2)) + "% · " + who;
}
function feePercent(position) {
  const cost = Number(position.initialValue);
  if (!Number.isFinite(cost) || cost <= 0) return null;
  return Number(((Number(position.entryFees) / cost) * 100).toFixed(2));
}
// 只在点号处分成左右两段。金额靠右、百分比靠左，点号夹在中间，
// $ 落在金额段的最左边，% 落在百分比段的最右边。百分比缺失时只留金额。
function amountRate(amount, percent) {
  return el(
    "span",
    { class: "amount-rate" },
    el("span", { class: "amount-rate-money", text: money(amount) }),
    percent === null
      ? null
      : el("span", {
          class: "amount-rate-pct",
          text: "· " + percent + "%",
        }),
  );
}
function positionRow(p) {
  const pnl = Number(p.totalPnl);
  const cost = Number(p.initialValue);
  const avg = Number(p.avgPrice);
  const current = Number(p.currentPrice);
  const value = Number(p.currentValue);
  // 结算为 1 时相对买入成本的利润：数量 × (1 − 买入均价)。均价按 0 到 1，
  // 页面上的 100 就是 1 美元。均价不低于 1 时没有可赢利空间。
  const toWin = Math.max(0, Number(p.size) * (1 - avg));
  const pnlPercent =
    cost > 0 ? Number(((pnl / cost) * 100).toFixed(2)) : null;
  // 现价对买入价、市值对成本，高的标盈利色，低的标亏损色。
  const tone = (amount, better) =>
    el("td", { class: better ? "up" : "down" }, amount);
  return el(
    "tr",
    {},
    el(
      "td",
      { class: "position-market" },
      el("span", {
        class: "position-side " + sideClass(p.outcome),
        text: outcomeLabel(p.outcome),
      }),
      positionLink(p),
    ),
    el("td", {}, number(p.size)),
    el("td", { class: "rate" }, amountRate(p.entryFees, feePercent(p))),
    el("td", {}, money(toWin)),
    el("td", {}, cents(avg)),
    tone(cents(current), current >= avg),
    el("td", {}, money(cost)),
    tone(money(value), value >= cost),
    el(
      "td",
      { class: "rate " + (pnl >= 0 ? "up" : "down") },
      amountRate(pnl, pnlPercent),
    ),
  );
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
  // 不走通用表格：那里数字列右对齐、表头左对齐，列名和值对不齐。
  // 持仓表全部左对齐，列名和值共用同一条左边线。
  // rate 列的列名居中，对准下面金额和百分比之间的点号。
  const headers = [
    ["市场", ""],
    ["数量", ""],
    ["手续费", "rate"],
    ["可赢利", ""],
    ["买入均价", ""],
    ["当前价", ""],
    ["成本", ""],
    ["市值", ""],
    ["盈亏", "rate"],
  ];
  set(
    node,
    el(
      "div",
      { class: "table-wrap" },
      el(
        "table",
        { class: "positions" },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            headers.map(([header, cls]) => el("th", { class: cls, text: header })),
          ),
        ),
        el(
          "tbody",
          {},
          positions.map((p) => positionRow(p)),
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
const orderTitles = new Map();
function orderTitle(order) {
  // 标题只从持仓记录取，不用当前打开的事件。详情页的市场名是短名，
  // 用它会把「事件 · 结果」覆盖成只剩结果。
  const position = state.positions.find(
    (p) => p.conditionId === order.conditionId,
  );
  if (position?.title) orderTitles.set(order.conditionId, position.title);
  return orderTitles.get(order.conditionId) || "";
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
      ["市场 / 结果", "方向", "价格", "数量 / 已成交", "类型", "下单时间", "失效时间", "操作"],
      orders.map((o) =>
        el(
          "tr",
          {},
          cell(
            el(
              "div",
              {},
              el("span", { text: orderTitle(o) || "—" }),
              el("div", {
                class: "muted",
                text: outcomeLabel(o.outcome),
              }),
            ),
          ),
          cell(
            o.side === "BUY" ? "买入" : "卖出",
            o.side === "BUY" ? "up" : "down",
          ),
          cell(cents(o.price), "num"),
          cell(number(o.originalSize) + " / " + number(o.sizeMatched), "num"),
          cell(o.orderType),
          cell(date(o.createdAt)),
          cell(o.orderType === "GTC" || !o.expiresAt ? "—" : date(o.expiresAt)),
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
async function loadComments(event, generation) {
  const node = $("#comments");
  if (!node) return;
  // 同一事件重复打开时不重新拉取，译文缓存在服务端。
  if (state.commentsEvent === event.id && state.comments) {
    renderComments();
    return;
  }
  state.comments = null;
  state.commentsEvent = event.id;
  busy(node);
  $("#comments-count").textContent = "";
  try {
    const result = await api("/api/comments?event=" + encodeURIComponent(event.id));
    if (generation !== state.detailGeneration) return;
    state.comments = result.comments ?? [];
    state.commentsTranslated = result.translated === true;
    renderComments();
  } catch (error) {
    if (generation === state.detailGeneration)
      showError(node, error);
  }
}
function commentNode(comment, reply) {
  // 译文与原文相同说明本来就是中文或无需翻译，不再下面重复一行。
  const translated =
    state.commentsTranslated &&
    comment.translation &&
    comment.translation !== comment.body;
  return el(
    "article",
    { class: "comment" + (reply ? " reply" : "") },
    el(
      "div",
      { class: "comment-meta" },
      el("span", { class: "comment-author", text: comment.author || "匿名" }),
      el("span", { text: date(comment.createdAt) }),
      comment.reactions
        ? el("span", { text: "♥ " + number(comment.reactions, 0) })
        : null,
    ),
    el("p", {
      class: "comment-text",
      text: translated ? comment.translation : comment.body,
    }),
    translated
      ? el("p", { class: "comment-original", text: comment.body })
      : null,
    (comment.replies ?? []).map((item) => commentNode(item, true)),
  );
}
function renderComments() {
  const node = $("#comments");
  const rows = state.comments ?? [];
  const count = rows.reduce(
    (sum, row) => sum + 1 + (row.replies?.length ?? 0),
    0,
  );
  $("#comments-count").textContent = count ? count + " 条" : "";
  if (!rows.length) {
    empty(node, "这个事件还没有评论");
    return;
  }
  set(node, rows.map((row) => commentNode(row, false)));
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
  renderDetailActivity();
}
function renderDetailActivity() {
  const node = $("#detail-activity");
  if (!node) return;
  const rows = visibleActivity().filter(
    (a) => a.conditionId && a.conditionId === state.market?.conditionId,
  );
  if (!rows.length) {
    empty(node, "这个市场暂无账户活动");
    return;
  }
  set(
    node,
    table(
      ["时间", "类型", "结果", "数量", "均价", "金额"],
      rows.map((a) =>
        el(
          "tr",
          {},
          cell(date(a.timestamp)),
          cell(a.type),
          cell(outcomeLabel(a.outcome)),
          cell(number(a.size), "num"),
          cell(a.price ? cents(a.price) : "—", "num"),
          cell(money(a.usdcSize), "num"),
        ),
      ),
    ),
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
      void connectTrading(false);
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
// 只展示 BNB Smart Chain。USDT 和 USDC 共用同一个 EVM 收款地址，
// 但必须是官方支持的那两个合约，同名的其他合约不会被处理。
// 二维码是这一个地址的静态图。地址变了就不能再显示，否则会扫到旧地址。
const BNB_DEPOSIT_QR = "0x0000000000000000000000000000000000000000";
const BNB_CHAIN_ID = "56";
const BRIDGE_STATUS = {
  DEPOSIT_DETECTED: "已发现转账",
  PROCESSING: "处理中",
  ORIGIN_TX_CONFIRMED: "来源链已确认",
  SUBMITTED: "已提交",
  COMPLETED: "已完成",
  FAILED: "失败",
};
const POLYGON_CHAIN_ID = "137";
// 一笔跨链在 Bridge 上会留下两条记录：来源链的转出，和目标链的到账。
// 两条的 txHash 不同，但金额接近、时间只差几秒。配成对之后显示成一行。
function bridgeTransfers(transactions) {
  const rows = transactions.map((item, index) => ({ ...item, index }));
  const used = new Set();
  const transfers = [];
  for (const row of rows) {
    if (used.has(row.index)) continue;
    const match = rows.find(
      (other) =>
        !used.has(other.index) &&
        other.index !== row.index &&
        other.status === row.status &&
        other.fromChainId !== row.fromChainId &&
        other.createdTimeMs !== undefined &&
        row.createdTimeMs !== undefined &&
        Math.abs(other.createdTimeMs - row.createdTimeMs) <= 60000,
    );
    used.add(row.index);
    if (match) used.add(match.index);
    const [sent, received] = !match
      ? [row, undefined]
      : row.createdTimeMs <= match.createdTimeMs
        ? [row, match]
        : [match, row];
    transfers.push({
      time: (sent ?? received).createdTimeMs,
      sent,
      received,
      status: row.status,
    });
  }
  return transfers.sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
}
function chainName(assets, chainId) {
  return assets.find((asset) => asset.chainId === chainId)?.chainName ?? chainId;
}
function tokenAmount(assets, chainId, tokenAddress, baseUnit) {
  const asset = assets.find(
    (item) => item.chainId === chainId && item.token.address === tokenAddress,
  );
  const raw = BigInt(baseUnit || "0");
  const decimals = asset?.token.decimals ?? 6;
  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const fraction = (raw % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  const text = fraction === "" ? whole.toString() : whole.toString() + "." + fraction;
  return text + " " + (asset?.token.symbol ?? "");
}
async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    toast("地址已复制");
  } catch {
    toast("复制失败，请手动选择地址");
  }
}
let depositLoading = false;
async function loadDeposit() {
  const node = $("#deposit-metrics");
  const historyNode = $("#deposit-history");
  if (!node || depositLoading) return;
  if (!state.config.walletAddress) {
    empty(node, "尚未设置看盘钱包地址，无法申请入金地址。");
    return;
  }
  depositLoading = true;
  if (!node.childElementCount) busy(node);
  try {
    const data = await api("/api/deposit");
    const assets = data.assets ?? [];
    const tokens = assets.filter(
      (asset) =>
        asset.chainId === BNB_CHAIN_ID && asset.token.symbol === "USDT",
    );
    const address = data.addresses?.evm ?? "";
    const minimum = tokens.reduce(
      (min, asset) => Math.min(min, asset.minCheckoutUsd),
      Infinity,
    );
    const [transfers, pending, positions, trading] = await Promise.all([
      api("/api/transfers"),
      Promise.resolve(bridgeTransfers(data.transactions ?? [])),
      api("/api/positions").catch(() => null),
      api("/api/trading/status").catch(() => null),
    ]);
    const readiness = trading?.readiness;
    const positionValue = (positions?.open ?? []).reduce(
      (sum, position) => sum + Number(position.currentValue ?? 0),
      0,
    );
    const positionCost = (positions?.open ?? []).reduce(
      (sum, position) => sum + Number(position.totalCost ?? 0),
      0,
    );
    const positionPnl = (positions?.open ?? []).reduce(
      (sum, position) => sum + Number(position.unrealizedPnl ?? 0),
      0,
    );
    const reserved =
      readiness == null
        ? null
        : Math.max(0, readiness.balance - readiness.availableBalance);
    const metrics = [
      ["现金余额", readiness ? money(readiness.balance) : "未连接"],
      ["挂单占用", reserved === null ? "未连接" : money(reserved)],
      ["可用余额", readiness ? money(readiness.availableBalance) : "未连接"],
      ["持仓市值", positions ? money(positionValue) : "—"],
      ["持仓成本", positions ? money(positionCost) : "—"],
      [
        "持仓盈亏",
        positions
          ? (positionPnl > 0 ? "+" : "") + money(positionPnl)
          : "—",
      ],
    ];
    const recorded = (transfers.data ?? []).map((item) =>
      Math.round(item.timestamp),
    );
    const settled = (transfer) =>
      recorded.some(
        (timestamp) => Math.abs(timestamp - (transfer.time ?? 0) / 1000) <= 120,
      );
    const bridgeAmount = (row) => {
      const raw = row?.fromAmountBaseUnit;
      if (raw === undefined) return null;
      const asset = assets.find(
        (item) =>
          item.chainId === row.fromChainId &&
          item.token.address.toLowerCase() === row.fromTokenAddress.toLowerCase(),
      );
      const decimals = asset?.token.decimals ?? 6;
      return Number(raw) / 10 ** decimals;
    };
    const history = [
      ...pending
        .filter((transfer) => transfer.received === undefined || !settled(transfer))
        .map((transfer) => ({
          timestamp: (transfer.time ?? 0) / 1000,
          type: transfer.sent?.fromChainId === POLYGON_CHAIN_ID ? "WITHDRAWAL" : "DEPOSIT",
          sentAmount: bridgeAmount(transfer.sent),
          usdcSize: bridgeAmount(transfer.received),
          pending: true,
          status: transfer.status,
        })),
      ...(transfers.data ?? []).map((item) => {
        const match = pending.find(
          (transfer) =>
            transfer.received !== undefined &&
            Math.abs((transfer.time ?? 0) / 1000 - item.timestamp) <= 120,
        );
        return {
          ...item,
          pending: false,
          sentAmount: match ? bridgeAmount(match.sent) : null,
        };
      }),
    ].sort((a, b) => b.timestamp - a.timestamp);
    const feeOf = (item) =>
      item.sentAmount === null || item.usdcSize === null
        ? null
        : item.sentAmount - item.usdcSize;
    const totals = history.reduce(
      (sum, item) => {
        if (item.pending || item.usdcSize === null) return sum;
        const key = item.type === "WITHDRAWAL" ? "out" : "in";
        sum[key] += item.usdcSize;
        const fee = feeOf(item);
        if (fee !== null) {
          sum.fee += fee;
          sum.feeBase += item.sentAmount;
        }
        return sum;
      },
      { in: 0, out: 0, fee: 0, feeBase: 0 },
    );
    const netDeposit = totals.in - totals.out;
    const totalAssets =
      readiness && positions ? readiness.balance + positionValue : null;
    const netLoss = totalAssets === null ? null : netDeposit - totalAssets;
    metrics.push(
      ["总资产", totalAssets === null ? "—" : money(totalAssets)],
      ["净入金", money(netDeposit)],
      ["净亏损", netLoss === null ? "—" : money(netLoss)],
    );
    set(
      node,
      el(
        "div",
        { class: "account-metrics wallet-metrics" },
        metrics.map(([label, value]) =>
          el(
            "div",
            { class: "metric" },
            el("span", { text: label }),
            el("strong", { text: value }),
          ),
        ),
      ),
    );
    set(
      historyNode,
      history.length
        ? el(
            "div",
            { class: "transfer-summary" },
            [
              ["入金合计", money(totals.in)],
              ["出金合计", money(totals.out)],
              ["净入金", money(totals.in - totals.out)],
              [
                "跨链费用",
                totals.feeBase > 0
                  ? money(totals.fee) +
                    " · " +
                    number((totals.fee / totals.feeBase) * 100, 2) +
                    "%"
                  : "—",
              ],
            ].map(([label, value]) =>
              el(
                "div",
                {},
                el("span", { text: label }),
                el("strong", { text: value }),
              ),
            ),
          )
        : null,
      history.length
        ? table(
            ["时间", "方向", "转出", "到账", "费用", "费率", "状态"],
            history.map((item) => {
              const fee = feeOf(item);
              return el(
                "tr",
                {},
                cell(item.timestamp ? date(item.timestamp) : "—"),
                cell(item.type === "WITHDRAWAL" ? "出金" : "入金"),
                cell(item.sentAmount === null ? "—" : money(item.sentAmount), "num"),
                cell(item.usdcSize === null ? "确认中" : money(item.usdcSize), "num"),
                cell(fee === null ? "—" : money(fee), "num"),
                cell(
                  fee === null || !item.sentAmount
                    ? "—"
                    : number((fee / item.sentAmount) * 100, 2) + "%",
                  "num",
                ),
                cell(
                  el("span", {
                    class:
                      "status " +
                      (item.status === "FAILED"
                        ? "down"
                        : item.pending
                          ? "warn"
                          : "up"),
                    text: item.pending
                      ? (BRIDGE_STATUS[item.status] ?? item.status)
                      : "已入账",
                  }),
                ),
              );
            }),
          )
        : el("p", { class: "inline-note", text: "还没有出入金记录。" }),
    );
    set(
      $("#deposit-dialog-content"),
      el("p", {
        text:
          "钱包里的网络选 BNB Smart Chain，币种选 USDT，转到下面这个地址，最低 $" +
          number(Number.isFinite(minimum) ? minimum : 2, 0) +
          "。到账后会计成 pUSD。这里只申请地址和查询到账，不会替你转账。",
      }),
      el(
        "div",
        { class: "deposit-address" },
        el("code", { title: address, text: address || "没有拿到收款地址" }),
        el("button", {
          text: "复制",
          disabled: address === "",
          onclick: () => copyText(address),
        }),
      ),
      address.toLowerCase() === BNB_DEPOSIT_QR.toLowerCase()
        ? el("img", {
            class: "deposit-qr",
            src: "/deposit-bnb.png",
            alt: "BNB 收款地址二维码",
            width: "196",
            height: "196",
          })
        : null,
      tokens.length
        ? null
        : el("p", {
            class: "error",
            text: "当前没有查到 BNB 链上受支持的 USDT，先不要转账。",
          }),
    );
  } catch (error) {
    showError(node, error);
  } finally {
    depositLoading = false;
  }
}
const ACTIVITY_PAGE_SIZE = 20;
function visibleActivity() {
  // 收益发放（YIELD）不在这里显示。
  return state.activity.filter((a) => a.type !== "YIELD");
}
function renderActivity() {
  const rows = visibleActivity();
  const pages = Math.max(1, Math.ceil(rows.length / ACTIVITY_PAGE_SIZE));
  state.activityPage = Math.min(state.activityPage, pages - 1);
  const slice = rows.slice(
    state.activityPage * ACTIVITY_PAGE_SIZE,
    (state.activityPage + 1) * ACTIVITY_PAGE_SIZE,
  );
  if (!rows.length) empty($("#activity"), "暂无账户活动");
  else
    set(
      $("#activity"),
      table(
        ["时间", "类型", "市场", "结果", "数量", "均价", "金额"],
        slice.map((a) =>
          el(
            "tr",
            {},
            cell(date(a.timestamp)),
            cell(a.type),
            cell(a.title),
            cell(outcomeLabel(a.outcome)),
            cell(number(a.size), "num"),
            cell(a.price ? cents(a.price) : "—", "num"),
            cell(money(a.usdcSize), "num"),
          ),
        ),
      ),
    );
  $("#activity-page").textContent = state.activityPage + 1 + " / " + pages;
  $("#activity-prev").disabled = state.activityPage === 0;
  // 游标还在就先放行，翻过去时再取下一页。
  $("#activity-next").disabled =
    state.activityPage >= pages - 1 && !state.activityCursor;
}
async function loadActivity(reset) {
  try {
    const page = await api(
      "/api/activity" +
        (!reset && state.activityCursor
          ? "?cursor=" + encodeURIComponent(state.activityCursor)
          : ""),
    );
    if (reset) state.activityPage = 0;
    state.activity = reset ? page.data : [...state.activity, ...page.data];
    state.activityCursor = page.hasMore ? page.nextCursor : null;
    renderDetailActivity();
    renderActivity();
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

for (const dialog of all("dialog"))
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
$("#deposit-open").addEventListener("click", () =>
  $("#deposit-dialog").showModal(),
);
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
$("#market-url-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const button = form.querySelector("button[type=submit]");
  const errorNode = $("#market-url-error");
  errorNode.hidden = true;
  button.disabled = true;
  try {
    await openMarketUrl($("#market-url").value);
  } catch (error) {
    errorNode.textContent = error.message;
    errorNode.hidden = false;
  } finally {
    button.disabled = false;
  }
});
$("#sort").addEventListener("change", () => {
  state.sort = $("#sort").value;
  void loadMarkets(true);
});
function beforeDeadline(event, deadline) {
  if (!deadline) return true;
  const time = Date.parse(event.endDate ?? "");
  return Number.isFinite(time) && time < Date.parse(deadline + "T00:00:00Z");
}
$("#deadline").value = state.deadline;
$("#deadline").addEventListener("change", () => {
  state.deadline = $("#deadline").value;
  void loadMarkets(true);
});
$("#refresh-markets").addEventListener("click", () =>
  refreshing($("#refresh-markets"), () => loadMarkets(true)),
);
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
$("#order-kind").addEventListener("click", (e) => {
  const b = e.target.closest("[data-kind]");
  if (!b || b.classList.contains("selected")) return;
  for (const n of all("#order-kind button"))
    n.classList.toggle("selected", n === b);
  state.priceEdited = false;
  updateOrderKind();
});
$("#order-tif").addEventListener("change", () => {
  $("#expiry-field").classList.toggle(
    "slot-hidden",
    $("#order-tif").value !== "GTD",
  );
  $("#order-expiry").required = !$("#expiry-field").classList.contains(
    "slot-hidden",
  );
});
$("#order-post-only").addEventListener("change", () => {
  $("#post-only-state").textContent = $("#order-post-only").checked
    ? "开"
    : "关";
});
$("#order-price").addEventListener("input", () => {
  state.priceEdited = true;
  updateEstimate();
});
$("#order-quantity").addEventListener("input", updateEstimate);
$("#quick-sizes").addEventListener("click", (e) => {
  const b = e.target.closest("[data-size]");
  if (b) {
    const current = Number($("#order-quantity").value);
    $("#order-quantity").value = (Number.isFinite(current) ? current : 0) +
      Number(b.dataset.size);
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
$("#refresh-account").addEventListener("click", () =>
  refreshing($("#refresh-account"), () =>
    Promise.all([loadAccount(), loadOrders(), loadActivity(true)]),
  ),
);
$("#refresh-deposit").addEventListener("click", () =>
  refreshing($("#refresh-deposit"), () => loadDeposit()),
);
$("#refresh-detail-account").addEventListener("click", () =>
  refreshing($("#refresh-detail-account"), () =>
    Promise.all([loadAccount(), loadOrders(), loadActivity(true)]),
  ),
);
$("#cancel-visible").addEventListener("click", () =>
  confirmCancel(state.orders),
);
$("#history-tabs").addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  for (const tab of all("#history-tabs button"))
    tab.classList.toggle("selected", tab === button);
  const activity = button.dataset.history === "activity";
  $("#history-redeemable").hidden = activity;
  $("#history-activity").hidden = !activity;
});
const DOC_SOURCES = {
  fees: "https://docs.polymarket.com/trading/fees",
  keys: "https://docs.polymarket.com/trading/session-keys",
  wallet: "https://docs.polymarket.com/trading/bridge/deposit",
  market: "https://docs.polymarket.com/trading/place-orders",
  limit: "https://docs.polymarket.com/trading/place-orders",
  records: "https://docs.polymarket.com/trading/wallet-activity",
  twap: "https://docs.polymarket.com/market-data/chainlink-twap",
};
$("#doc-tabs").addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  for (const tab of all("#doc-tabs button"))
    tab.classList.toggle("selected", tab === button);
  for (const panel of all(".doc-panel"))
    panel.hidden = panel.dataset.docPanel !== button.dataset.doc;
  $("#doc-source").href = DOC_SOURCES[button.dataset.doc];
});
$("#activity-prev").addEventListener("click", () => {
  state.activityPage = Math.max(0, state.activityPage - 1);
  renderActivity();
});
$("#activity-next").addEventListener("click", async () => {
  const rows = visibleActivity();
  const pages = Math.ceil(rows.length / ACTIVITY_PAGE_SIZE);
  if (state.activityPage < pages - 1) {
    state.activityPage++;
    renderActivity();
    return;
  }
  if (!state.activityCursor) return;
  $("#activity-next").disabled = true;
  await loadActivity(false);
  state.activityPage = Math.min(
    state.activityPage + 1,
    Math.ceil(visibleActivity().length / ACTIVITY_PAGE_SIZE) - 1,
  );
  renderActivity();
});
$("#refresh-trades").addEventListener("click", () => {
  state.browseTrades = false;
  void refreshing($("#refresh-trades"), () => loadTrades(true));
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
  void loadHeaderFunds();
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
  void (async () => {
    await refreshTrading();
    // 余额只在 connect 里返回。服务端记着已连接时也要读一次，
    // 否则刷新后 readiness 是空的，钱包一直显示未连接。
    if (state.trading?.configured && state.trading.enabled)
      await connectTrading(false);
    else void loadHeaderFunds();
  })();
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
