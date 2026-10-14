import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// 后端校验 Origin 必须等于 http:// 加 Host。开发服务器在另一个端口，
// 浏览器带过来的 Origin 对不上，所以在代理层改写，不放宽后端的校验。
const ORIGIN = "http://127.0.0.1:3100";

export default defineConfig({
  plugins: [vue()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: ORIGIN,
        changeOrigin: true,
        headers: { origin: ORIGIN },
      },
      "/ws": {
        target: "ws://127.0.0.1:3100",
        ws: true,
        changeOrigin: true,
        headers: { origin: ORIGIN },
      },
    },
  },
});
