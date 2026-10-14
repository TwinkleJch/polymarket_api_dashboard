import { createRouter } from "vue-router";

import { createLegacyHashHistory } from "./history";
import { clearDetail } from "./stores/detail";
import { session } from "./stores/session";
import { subscribe } from "./stream";
import AccountView from "./views/AccountView.vue";
import DetailView from "./views/DetailView.vue";
import DocsView from "./views/DocsView.vue";
import MarketsView from "./views/MarketsView.vue";
import TradesView from "./views/TradesView.vue";
import WalletView from "./views/WalletView.vue";

export const router = createRouter({
  history: createLegacyHashHistory(),
  routes: [
    { path: "/", redirect: "/markets" },
    { path: "/markets", component: MarketsView },
    { path: "/favorites", component: MarketsView },
    { path: "/event/:slug", component: DetailView },
    { path: "/trades", component: TradesView },
    { path: "/account", component: AccountView },
    { path: "/wallet", component: WalletView },
    { path: "/fees", component: DocsView },
    { path: "/:pathMatch(.*)*", redirect: "/markets" },
  ],
  scrollBehavior(to, from) {
    // 同一事件里只换 market 或 token 时不滚动，换事件或换页面才回顶部。
    if (to.path === from.path) return false;
    return { top: 0 };
  },
});

router.afterEach((to) => {
  if (to.path.startsWith("/event/")) return;
  clearDetail();
  if (session.token) subscribe("");
});
