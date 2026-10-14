import { detail, applyBook } from "./stores/detail";
import { session } from "./stores/session";
import { toast } from "./stores/session";
import type { Book } from "./types";

let socket: WebSocket | null = null;
let attempt = 0;
let accountChanged: (() => void) | null = null;

/** 账户变动的回调由启动时注册，避免行情模块直接依赖账户模块。 */
export function onAccountChanged(handler: () => void): void {
  accountChanged = handler;
}

function send(): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "subscribe", tokenIds: session.token ? [session.token] : [] }));
  }
}

/** 路由守卫调用：进入或换 token 时订阅，离开详情页时传空串退订。 */
export function subscribe(token: string): void {
  session.token = token;
  send();
}

export function connectStream(): void {
  const ws = new WebSocket((location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + "/ws/market");
  socket = ws;
  ws.onopen = () => {
    attempt = 0;
    send();
  };
  ws.onclose = () => {
    // 被换掉的旧连接关闭时不要再开一条新的，否则会越关越多。
    if (socket !== ws) return;
    session.connected = false;
    window.setTimeout(connectStream, Math.min(15000, 500 * 2 ** attempt++));
  };
  ws.onerror = () => {
    session.connected = false;
  };
  ws.onmessage = (event) => {
    let message: { type?: string; tokenId?: string; data?: Book; connected?: boolean; message?: string };
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.type === "book" && message.tokenId && message.data) applyBook(message.tokenId, message.data);
    if (message.type === "connection") session.connected = message.connected === true;
    if (message.type === "account_changed") accountChanged?.();
    if (message.type === "error" && message.message) toast(message.message);
  };
}

export function streamOpen(): boolean {
  return socket?.readyState === WebSocket.OPEN;
}

/** 供连接状态文案读取当前盘口来源。 */
export function currentBook(): Book | null {
  return detail.book;
}
