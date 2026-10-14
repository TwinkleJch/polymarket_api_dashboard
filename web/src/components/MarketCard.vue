<script setup lang="ts">
import { computed } from "vue";

import { arr, cents, compact, date, marketLabel, outcomeLabel, pct, safeUrl } from "../format";
import { isFavorite, session, toggleFavorite } from "../stores/session";
import type { EventItem, Market } from "../types";

const props = defineProps<{ event: EventItem }>();

const markets = computed(() => {
  const open = (props.event.markets ?? []).filter((market) => !market.closed && !market.archived && market.active !== false);
  return (open.length ? open : (props.event.markets ?? []))
    .slice()
    .sort((a, b) => Number(b.volume24hr ?? 0) - Number(a.volume24hr ?? 0))
    .slice(0, 3);
});

function rows(market: Market): { outcome: string; price: string; token: string }[] {
  const outcomes = arr(market.outcomes);
  const prices = arr(market.outcomePrices);
  const tokens = arr(market.clobTokenIds);
  return outcomes.map((outcome, index) => ({ outcome, price: prices[index] ?? "", token: tokens[index] ?? "" }));
}

function href(market?: Market, token?: string): string {
  const params = new URLSearchParams();
  if (market) params.set("market", market.id);
  if (token) params.set("token", token);
  return "/event/" + encodeURIComponent(props.event.slug) + (params.size ? "?" + params : "");
}

const icon = computed(() => safeUrl(props.event.icon || props.event.image));
const saved = computed(() => isFavorite(props.event.slug));
</script>

<template>
  <article class="market-card">
    <div class="market-card-head">
      <img v-if="icon" class="market-thumb" :src="icon" alt="" loading="lazy" @error="($event.target as HTMLImageElement).hidden = true" />
      <span v-else class="market-thumb" aria-hidden="true"></span>
      <router-link :to="href()">{{ event.title }}</router-link>
      <button
        :class="'star' + (saved ? ' saved' : '')"
        :aria-label="saved ? '移出自选' : '加入自选'"
        @click="toggleFavorite(event)"
      >
        {{ saved ? "★" : "☆" }}
      </button>
    </div>
    <div class="market-options">
      <template v-for="market in markets" :key="market.id">
        <div v-if="markets.length === 1 && rows(market).length === 2" class="option-row">
          <span class="option-price">{{ pct(rows(market)[0]?.price) }}</span>
          <button
            v-for="(row, index) in rows(market)"
            :key="row.token"
            :class="'outcome-quote' + (index ? ' no' : '')"
            @click="$router.push(href(market, row.token))"
          >
            {{ outcomeLabel(row.outcome, session.locale) }} {{ cents(row.price) }}
          </button>
        </div>
        <div v-else class="option-row">
          <router-link :to="href(market)" :title="market.question">
            {{ marketLabel(market, (event.markets?.length ?? 0) === 1, event.title) }}
          </router-link>
          <span class="option-price">{{ pct(arr(market.outcomePrices)[0]) }}</span>
        </div>
      </template>
    </div>
    <div class="card-foot">
      <span>24h ${{ compact(event.volume24hr ?? 0) }}</span>
      <span v-if="(event.markets ?? []).filter((m) => !m.closed && !m.archived && m.active !== false).length > 3">
        共 {{ (event.markets ?? []).filter((m) => !m.closed && !m.archived && m.active !== false).length }} 个市场
      </span>
      <span v-else-if="event.endDate">结束 {{ date(event.endDate) }}</span>
      <span v-else>流动性 ${{ compact(event.liquidity ?? 0) }}</span>
    </div>
  </article>
</template>
