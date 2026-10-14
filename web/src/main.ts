import { createApp } from "vue";

import App from "./App.vue";
import { router } from "./router";
import { connectStream } from "./stream";
import "./styles.css";

// 主题要在挂载前就写上，否则保存了深色的人会先闪一帧浅色。
// 这里直接读存储，不经过 session：session 会连带引入 api，而 api 又依赖 session。
try {
  document.documentElement.dataset.theme = localStorage.getItem("poly:theme:v2") === '"dark"' ? "dark" : "light";
} catch {
  document.documentElement.dataset.theme = "light";
}

connectStream();

createApp(App).use(router).mount("#app");
