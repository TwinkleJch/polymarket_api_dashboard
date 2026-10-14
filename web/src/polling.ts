import { onMounted, onUnmounted, watch, type WatchSource } from "vue";

/**
 * 页面级定时刷新。页面隐藏时不触发，离开页面（组件卸载）时停。
 * active 变 false 时也停，用来表达「浏览历史时暂停自动刷新」。
 */
export function usePolling(interval: number, active: WatchSource<boolean>, work: () => void): void {
  let timer = 0;
  function start(): void {
    stop();
    timer = window.setInterval(() => {
      if (!document.hidden) work();
    }, interval);
  }
  function stop(): void {
    clearInterval(timer);
  }
  onMounted(() => {
    if (typeof active === "function" ? active() : active) start();
  });
  onUnmounted(stop);
  watch(active, (value) => (value ? start() : stop()));
}
