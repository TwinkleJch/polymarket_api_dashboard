import type { RouterHistory } from "vue-router";

/**
 * 旧页面的地址是 `#markets`、`#event/<slug>?market=&token=`，`#` 后面没有斜杠。
 * vue-router 自带的 hash history 会强制写成 `#/markets`，旧书签就打不开了，
 * 所以这里自己实现一份：地址栏保持旧格式，交给路由的路径仍以 `/` 开头。
 */
export function createLegacyHashHistory(): RouterHistory {
  const listeners = new Set<Parameters<RouterHistory["listen"]>[0]>();
  let location = read();
  let state = window.history.state ?? seed(location, true);
  let pause: string | null = null;

  if (!window.history.state) write(location, state, true);

  function onPopState(event: PopStateEvent): void {
    const from = location;
    const fromState = state;
    const next = event.state ?? seed(read(), true);
    if (!event.state) write(read(), next, true);
    location = read();
    state = next;
    if (pause !== null && pause === from) {
      pause = null;
      return;
    }
    const delta = fromState?.position && next.position ? Number(next.position) - Number(fromState.position) : 0;
    for (const listener of listeners) {
      listener(location, from, {
        delta,
        type: "pop" as never,
        direction: (delta > 0 ? "forward" : delta < 0 ? "back" : "") as never,
      });
    }
  }

  window.addEventListener("popstate", onPopState);

  return {
    base: "",
    get location() {
      return location;
    },
    get state() {
      return state;
    },
    push(to, data) {
      const current = { ...state, forward: to, scroll: scroll() };
      write(location, current, true);
      location = to;
      state = { ...seed(to, false), position: Number(current.position ?? 0) + 1, ...data };
      write(to, state, false);
    },
    replace(to, data) {
      location = to;
      state = { ...state, current: to, replaced: true, ...data };
      write(to, state, true);
    },
    go(delta, triggerListeners = true) {
      if (!triggerListeners) pause = location;
      window.history.go(delta);
    },
    listen(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    createHref: (to) => "#" + to.replace(/^\//, ""),
    destroy() {
      listeners.clear();
      window.removeEventListener("popstate", onPopState);
    },
  };
}

/** 地址栏里的 hash 转成路由认识的路径。空 hash 和旧的 `#/` 都回到首页。 */
function read(): string {
  const raw = decodeURI(window.location.hash.slice(1));
  if (!raw || raw === "/") return "/";
  return raw.startsWith("/") ? raw : "/" + raw;
}

function seed(current: string, replaced: boolean): Record<string, unknown> {
  return { back: null, current, forward: null, position: window.history.length, replaced, scroll: null };
}

function write(to: string, value: unknown, replace: boolean): void {
  const url = window.location.pathname + window.location.search + "#" + to.replace(/^\//, "");
  window.history[replace ? "replaceState" : "pushState"](value, "", url);
}

function scroll(): { left: number; top: number } | null {
  return { left: window.scrollX, top: window.scrollY };
}
