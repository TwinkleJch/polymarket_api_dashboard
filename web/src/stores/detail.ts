import { reactive } from "vue";

import { api } from "../api";
import { arr, rememberMarket } from "../format";
import type { Book, Comment, EventItem, Market, PricePoint } from "../types";

export const detail = reactive({
  event: null as EventItem | null,
  market: null as Market | null,
  token: "",
  outcome: "",
  book: null as Book | null,
  history: [] as PricePoint[],
  historyError: "",
  interval: "1d",
  comments: null as Comment[] | null,
  commentsEvent: "",
  commentsTranslated: false,
  commentsError: "",
  error: "",
  loading: false,
});

let detailGeneration = 0;
let historyGeneration = 0;
let lastBookReceived = 0;

export function clearDetail(): void {
  detailGeneration++;
  historyGeneration++;
  detail.event = null;
  detail.market = null;
  detail.token = "";
  detail.book = null;
  detail.history = [];
}

export async function openEvent(slug: string, marketId: string | null, tokenId: string | null): Promise<void> {
  const generation = ++detailGeneration;
  detail.error = "";
  if (detail.event?.slug !== slug) {
    detail.event = null;
    detail.market = null;
    detail.token = "";
    detail.book = null;
    detail.history = [];
    detail.loading = true;
  }
  try {
    const event =
      detail.event?.slug === slug
        ? detail.event
        : await api<EventItem>("/api/event?slug=" + encodeURIComponent(slug));
    if (generation !== detailGeneration) return;
    detail.event = event;
    const open = (event.markets ?? []).filter((market) => !market.closed && !market.archived && market.active !== false);
    const market =
      (event.markets ?? []).find((item) => item.id === marketId) ||
      open.slice().sort((a, b) => Number(b.volume24hr ?? 0) - Number(a.volume24hr ?? 0))[0] ||
      event.markets?.[0];
    if (market) selectMarket(market, tokenId);
    void loadComments(event, generation);
  } catch (error) {
    if (generation === detailGeneration) detail.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (generation === detailGeneration) detail.loading = false;
  }
}

export function selectMarket(market: Market, tokenId: string | null): void {
  const tokens = arr(market.clobTokenIds);
  const token = tokenId && tokens.includes(tokenId) ? tokenId : (tokens[0] ?? "");
  detail.market = market;
  detail.token = token;
  detail.outcome = arr(market.outcomes)[tokens.indexOf(token)] ?? "结果";
  const event = detail.event;
  if (event) {
    const snapshot = (value: unknown): number | null =>
      Number.isFinite(Number(value)) ? Number(value) : null;
    rememberMarket({
      eventSlug: event.slug,
      eventTitle: event.title,
      marketId: market.id,
      volume: snapshot(event.volume),
      volume24hr: snapshot(event.volume24hr),
      volume1wk: snapshot(event.volume1wk),
      liquidity: snapshot(event.liquidity),
      openedAt: Date.now(),
    });
  }
  detail.book = null;
  void loadHistory();
  void loadSnapshot(token);
}

/** 行情推送进来。只接受当前 token 的盘口。 */
export function applyBook(tokenId: string, book: Book): void {
  if (tokenId !== detail.token) return;
  detail.book = book;
  lastBookReceived = Date.now();
}

export async function loadSnapshot(token: string): Promise<void> {
  const requestedAt = Date.now();
  const generation = detailGeneration;
  try {
    const book = await api<Book>("/api/book?tokenId=" + encodeURIComponent(token));
    if (detail.token !== token || generation !== detailGeneration) return;
    if (!detail.book || lastBookReceived <= requestedAt) {
      detail.book = { ...book, updatedAt: Date.now(), source: "snapshot" };
    } else {
      detail.book = {
        ...detail.book,
        minOrderSize: book.minOrderSize,
        tickSize: detail.book.tickSize ?? book.tickSize,
        negRisk: book.negRisk,
      };
    }
  } catch (error) {
    if (detail.token === token && !detail.book) detail.error = error instanceof Error ? error.message : String(error);
  }
}

export async function loadHistory(quiet = false): Promise<void> {
  const token = detail.token;
  const generation = ++historyGeneration;
  if (!token) return;
  if (!quiet) detail.historyError = "";
  try {
    const points = await api<PricePoint[]>(
      "/api/history?" + new URLSearchParams({ tokenId: token, interval: detail.interval }),
    );
    if (generation !== historyGeneration || token !== detail.token) return;
    detail.history = points;
  } catch (error) {
    if (generation === historyGeneration && !quiet) {
      detail.historyError = error instanceof Error ? error.message : String(error);
    }
  }
}

async function loadComments(event: EventItem, generation: number): Promise<void> {
  if (detail.commentsEvent === event.id && detail.comments) return;
  detail.comments = null;
  detail.commentsEvent = event.id;
  detail.commentsError = "";
  try {
    const result = await api<{ comments?: Comment[]; translated?: boolean }>(
      "/api/comments?event=" + encodeURIComponent(event.id),
    );
    if (generation !== detailGeneration) return;
    detail.comments = result.comments ?? [];
    detail.commentsTranslated = result.translated === true;
  } catch (error) {
    if (generation === detailGeneration) detail.commentsError = error instanceof Error ? error.message : String(error);
  }
}
