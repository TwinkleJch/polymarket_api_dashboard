<script setup lang="ts">
import { computed, ref } from "vue";

import { date, pct } from "../format";
import type { PricePoint } from "../types";

const props = defineProps<{ points: PricePoint[]; outcome: string; error: string }>();
const hover = defineModel<string>("hover", { required: true });

const sorted = computed(() =>
  props.points
    .filter((point) => Number.isFinite(point.price) && Number.isFinite(point.timestamp))
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp),
);

const geometry = computed(() => {
  const points = sorted.value;
  if (points.length < 2) return null;
  const minT = points[0]!.timestamp;
  const maxT = points.at(-1)!.timestamp;
  let minP = Math.min(...points.map((point) => point.price));
  let maxP = Math.max(...points.map((point) => point.price));
  const pad = Math.max(0.005, (maxP - minP) * 0.15);
  minP = Math.max(0, minP - pad);
  maxP = Math.min(1, maxP + pad);
  const x = (t: number) => 10 + ((t - minT) / Math.max(1, maxT - minT)) * 548;
  const y = (p: number) => 185 - ((p - minP) / Math.max(0.0001, maxP - minP)) * 165;
  return {
    points,
    minT,
    maxT,
    minP,
    maxP,
    x,
    y,
    path: points.map((point, index) => (index ? "L" : "M") + x(point.timestamp).toFixed(2) + " " + y(point.price).toFixed(2)).join(" "),
    grid: [0, 1, 2, 3].map((index) => minP + ((maxP - minP) * index) / 3),
  };
});

const markerX = ref<number | null>(null);
const svg = ref<SVGSVGElement | null>(null);

function move(event: PointerEvent): void {
  const shape = geometry.value;
  const node = svg.value;
  if (!shape || !node) return;
  const bounds = node.getBoundingClientRect();
  // 图按比例居中，四周有空白。鼠标要按曲线的实际边界算，不能按整张图的宽高。
  const scale = Math.min(bounds.width / 620, bounds.height / 220);
  if (scale <= 0) return;
  const px = (event.clientX - bounds.left - (bounds.width - 620 * scale) / 2) / scale;
  const py = (event.clientY - bounds.top - (bounds.height - 220 * scale) / 2) / scale;
  const t = shape.minT + ((px - 10) / 548) * (shape.maxT - shape.minT);
  let nearest = shape.points[0]!;
  let best = Infinity;
  for (let index = 0; index < shape.points.length - 1; index++) {
    const a = shape.points[index]!;
    const b = shape.points[index + 1]!;
    const span = b.timestamp - a.timestamp || 1;
    const f = Math.min(1, Math.max(0, (t - a.timestamp) / span));
    const dx = shape.x(a.timestamp) + (shape.x(b.timestamp) - shape.x(a.timestamp)) * f - px;
    const dy = shape.y(a.price) + (shape.y(b.price) - shape.y(a.price)) * f - py;
    const distance = dx * dx + dy * dy;
    if (distance < best) {
      best = distance;
      nearest = Math.abs(a.timestamp - t) <= Math.abs(b.timestamp - t) ? a : b;
    }
  }
  markerX.value = px;
  hover.value = date(nearest.timestamp) + " · " + pct(nearest.price);
}

function leave(): void {
  markerX.value = null;
  hover.value = "";
}
</script>

<template>
  <div v-if="error" class="error">{{ error }}</div>
  <div v-else-if="!geometry" class="empty">此区间暂无足够的价格历史</div>
  <svg
    v-else
    ref="svg"
    viewBox="0 0 620 220"
    role="img"
    :aria-label="outcome + '价格历史'"
    @pointermove="move"
    @pointerleave="leave"
  >
    <line
      v-for="price in geometry.grid"
      :key="price"
      :x1="10"
      :y1="geometry.y(price)"
      :x2="560"
      :y2="geometry.y(price)"
      class="grid-line"
    />
    <text v-for="price in geometry.grid" :key="'t' + price" :x="570" :y="geometry.y(price) + 3">{{ pct(price) }}</text>
    <path class="price-line" :d="geometry.path" />
    <text :x="10" :y="214">{{ date(geometry.minT) }}</text>
    <text :x="450" :y="214">{{ date(geometry.maxT) }}</text>
    <line
      v-if="markerX !== null"
      :x1="markerX"
      :x2="markerX"
      :y1="10"
      :y2="190"
      stroke="var(--muted)"
    />
  </svg>
</template>
