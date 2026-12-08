<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { ApiError, api, post } from "../api";
import { cents, feeText, money, number, outcomeLabel, save } from "../format";
import { account } from "../stores/account";
import { detail } from "../stores/detail";
import { connectTrading, session, toast } from "../stores/session";
import type { Draft, OrderResult, Preview } from "../types";
import DialogShell from "./DialogShell.vue";

const emit = defineEmits<{ submitted: [] }>();

const side = ref<"BUY" | "SELL">("BUY");
const kind = ref<"limit" | "market">("market");
const price = ref("99");
const quantity = ref("");
const timeInForce = ref<Draft["timeInForce"]>("FAK");
const postOnly = ref(false);
const expiry = ref("");
const priceEdited = ref(false);
const error = ref("");
const busy = ref(false);

const dialogOpen = ref(false);
const preview = ref<Preview | null>(null);
const confirmError = ref("");
const confirming = ref(false);
/** 提交超时或结果不明时，确认按钮改成再查一次，而不是重新下一单。 */
const lookupMode = ref(false);

const UNCERTAIN = ["order_unknown", "request_timeout", "worker_stopped", "worker_unavailable"];

const market = computed(() => detail.market);
const book = computed(() => detail.book);
const trading = computed(() => session.trading);

const inactive = computed(
  () => !market.value || market.value.closed || market.value.archived || market.value.acceptingOrders !== true,
);

const ready = computed(
  () => Boolean(trading.value?.connected && trading.value.enabled && !trading.value.unresolved?.length),
);

const previewDisabled = computed(
  () =>
    !ready.value ||
    inactive.value ||
    !book.value ||
    Boolean(trading.value?.readiness?.regionBlocked) ||
    Boolean(trading.value?.readiness?.closedOnly && side.value === "BUY"),
);

const stateText = computed(() => {
  if (!ready.value) return trading.value?.unresolved?.length ? "订单待核对" : "未连接";
  return trading.value?.readiness?.closedOnly ? "仅可平仓" : "实盘已连接";
});

const notice = computed(() => {
  if (inactive.value) return "此市场暂不接受订单。";
  if (trading.value?.unresolved?.length) return "有一笔订单结果待核对，请到“持仓与挂单”处理。";
  if (!trading.value?.configured) return "尚未配置交易签名账户。可先看盘，点击右上角账户设置查看接入要求。";
  if (!trading.value.enabled) return "实盘交易开关未开启。";
  if (!trading.value.connected) return "连接账户后可以预览和提交订单。";
  if (trading.value.readiness?.regionBlocked) return "当前地区不允许交易。";
  if (trading.value.readiness?.closedOnly) return "账户当前仅允许卖出平仓。";
  return "订单将提交到真实账户。";
});

const allowedTif = computed(() => (kind.value === "market" ? ["FAK", "FOK"] : ["GTC", "GTD"]));
/** 市价单的保护价：买入不高于 99¢，卖出不低于 1¢。 */
const marketPrice = (): string => (side.value === "BUY" ? "99" : "1");
const amountMode = computed(() => kind.value === "market" && side.value === "BUY");
const priceLabel = computed(() =>
  kind.value === "market" ? (side.value === "BUY" ? "最高成交价（¢）" : "最低成交价（¢）") : "限价（¢）",
);

const position = computed(() => account.positions.find((item) => item.tokenId === detail.token));

/** 当前结果还能卖的股数：持仓减去这个结果上未成交的卖出挂单。 */
const sellable = computed(() => {
  const held = position.value?.size ?? 0;
  const reserved = account.orders
    .filter((order) => order.side === "SELL" && order.tokenId === detail.token)
    .reduce((sum, order) => sum + Math.max(0, order.originalSize - order.sizeMatched), 0);
  return Math.max(0, held - reserved);
});

function fillFraction(fraction: number): void {
  // 股数只允许 2 位小数，必须向下取。四舍五入会比实际持仓多出一截，
  // 100% 卖出时后端按交易所余额校验就会报可卖股数不足。
  quantity.value = String(Math.floor(sellable.value * fraction * 100) / 100);
}

const estimateValue = computed(() => {
  const qty = Number(quantity.value);
  const px = Number(price.value) / 100;
  const value = amountMode.value ? qty : qty * px;
  return Number.isFinite(value) ? money(value) : "--";
});

const checks = computed(() => {
  const current = market.value;
  const currentBook = book.value;
  const currentTrading = trading.value;
  const readiness = currentTrading?.readiness;
  const marketOk = Boolean(current && !current.closed && !current.archived && current.active !== false && current.acceptingOrders === true);
  const bookPrice = side.value === "BUY" ? currentBook?.bestAsk : currentBook?.bestBid;
  const bookOk = Number.isFinite(Number(bookPrice)) && Number(bookPrice) > 0;
  const accountOk = Boolean(currentTrading?.connected && currentTrading.enabled && !currentTrading.unresolved?.length);
  return [
    { label: "市场", state: !current ? "wait" : marketOk ? "ok" : "bad", value: !current ? "等待选择" : marketOk ? "接受订单" : "已关闭或不可交易" },
    { label: "手续费", state: current ? "ok" : "wait", value: current ? feeText(current.feeSchedule) : "等待选择" },
    { label: "盘口", state: !currentBook ? "wait" : bookOk ? "ok" : "bad", value: !currentBook ? "等待行情" : bookOk ? "可用 " + cents(bookPrice) : "暂无可成交报价" },
    {
      label: "账户",
      state: !currentTrading ? "wait" : accountOk ? "ok" : "bad",
      value: !currentTrading
        ? "等待检查"
        : !currentTrading.configured
          ? "未配置"
          : !currentTrading.enabled
            ? "交易开关未开启"
            : currentTrading.unresolved?.length
              ? "有待核对订单"
              : currentTrading.connected
                ? "已连接"
                : "未连接",
    },
    { label: "地区", state: !readiness ? "wait" : readiness.regionBlocked ? "bad" : "ok", value: !readiness ? "连接账户后检查" : readiness.regionBlocked ? "API 不可用" : "通过" },
    {
      label: "余额 / 授权",
      state: !readiness ? "wait" : readiness.collateralApproved && readiness.availableBalance > 0 ? "ok" : "bad",
      value: !readiness
        ? "连接账户后检查"
        : readiness.collateralApproved && readiness.availableBalance > 0
          ? money(readiness.availableBalance) + " 可用"
          : readiness.collateralApproved
            ? "余额不足"
            : "未授权",
    },
  ];
});

watch(kind, () => {
  if (!allowedTif.value.includes(timeInForce.value)) timeInForce.value = allowedTif.value[0] as Draft["timeInForce"];
  if (kind.value === "market") {
    postOnly.value = false;
    price.value = marketPrice();
  }
  priceEdited.value = false;
});

watch(side, () => {
  priceEdited.value = false;
  if (kind.value === "market") price.value = marketPrice();
});

// 限价单的价格跟着盘口，用户改过之后不再覆盖。市价单的保护价固定不动。
watch(
  () => book.value,
  (current) => {
    if (!current || kind.value === "market" || priceEdited.value) return;
    const px = side.value === "BUY" ? current.bestAsk : current.bestBid;
    if (px !== undefined && px !== null) price.value = centsInput(px);
  },
);

watch(
  () => detail.token,
  () => {
    price.value = kind.value === "market" ? marketPrice() : "";
    quantity.value = "";
    priceEdited.value = false;
    error.value = "";
  },
);

function draft(): Draft {
  return {
    tokenId: detail.token,
    conditionId: detail.market?.conditionId ?? "",
    side: side.value,
    kind: kind.value,
    price: Number(price.value) / 100,
    quantity: Number(quantity.value),
    timeInForce: timeInForce.value,
    postOnly: postOnly.value,
    ...(timeInForce.value === "GTD" ? { expiration: Math.floor(new Date(expiry.value).getTime() / 1000) } : {}),
  };
}

const STATUS: Record<string, string> = {
  live: "已挂单",
  matched: "已撮合，等待结算",
  delayed: "已接受，等待延迟撮合",
  unmatched: "未成交",
};

function showResult(result: OrderResult): void {
  if (!result.ok) {
    toast("订单未接受：" + (result.message ?? ""));
    return;
  }
  toast((STATUS[result.status ?? ""] ?? result.status ?? "") + " · " + (result.orderId ?? ""));
  quantity.value = "";
  // 成交和挂单占用都要几秒才反映到余额上，到点再重读一次可用现金。
  window.setTimeout(() => {
    void connectTrading(false).catch(() => undefined);
    emit("submitted");
  }, 4000);
  emit("submitted");
}

async function submitPreview(): Promise<void> {
  error.value = "";
  busy.value = true;
  const current = draft();
  try {
    const result = await post<Preview>("preview", current);
    if (detail.token !== current.tokenId || side.value !== current.side) {
      toast("选择已改变，请重新预览当前订单");
      return;
    }
    preview.value = result;
    lookupMode.value = false;
    confirmError.value = "";
    dialogOpen.value = true;
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    busy.value = false;
  }
}

async function confirm(): Promise<void> {
  const current = preview.value;
  if (!current) return;
  confirming.value = true;
  confirmError.value = "";
  if (!lookupMode.value) save("poly:pending-order", current.id);
  try {
    const result = lookupMode.value
      ? await api<OrderResult | null>("/api/trading/result?id=" + encodeURIComponent(current.id))
      : await post<OrderResult>("confirm", { id: current.id });
    if (!result) throw new Error("暂时没有确定结果，请先核对挂单和成交");
    save("poly:pending-order", null);
    showResult(result);
    dialogOpen.value = false;
  } catch (caught) {
    const uncertain = caught instanceof ApiError && UNCERTAIN.includes(caught.code ?? "");
    const timedOut = caught instanceof DOMException && caught.name === "TimeoutError";
    if (uncertain || timedOut) {
      lookupMode.value = true;
    } else if (!lookupMode.value) {
      save("poly:pending-order", null);
    }
    confirmError.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    confirming.value = false;
    // 现金只在重新检查账户时重读，status 返回的是上次的余额。
    void connectTrading(false).catch(() => undefined);
    emit("submitted");
  }
}

/** 盘口价转成价格框里的美分。浮点直接乘 100 会冒出 3.599999999 这种尾巴。 */
function centsInput(value: number): string {
  return String(Number((value * 100).toFixed(4)));
}

function fillPrice(value: number): void {
  price.value = centsInput(value);
  priceEdited.value = true;
}

defineExpose({ fillPrice });

async function connect(): Promise<void> {
  try {
    await connectTrading(true);
  } catch {
    // 连不上也把设置弹出来，里面能看到失败原因。
  }
  session.settingsOpen = true;
}

const buy = computed(() => (preview.value?.draft.side ?? side.value) === "BUY");
</script>

<template>
  <div class="pane-title">
    <h2>下单</h2>
    <span class="muted">{{ stateText }}</span>
  </div>
  <div class="ticket-outcome">
    {{ detail.market ? detail.outcome : "" }}
  </div>
  <div class="trade-checks" aria-live="polite">
    <div v-for="check in checks" :key="check.label" :class="'trade-check ' + check.state">
      <span class="trade-check-label">{{ check.label }}</span>
      <span class="trade-check-value">{{ check.value }}</span>
    </div>
  </div>
  <div class="side-tabs">
    <button :class="{ selected: side === 'BUY' }" class="buy" @click="side = 'BUY'">买入</button>
    <button :class="{ selected: side === 'SELL' }" class="sell" @click="side = 'SELL'">卖出</button>
  </div>
  <form class="order-form" @submit.prevent="submitPreview">
    <div class="kind-tabs" role="group" aria-label="订单类型">
      <button type="button" :class="{ selected: kind === 'limit' }" @click="kind = 'limit'">限价单</button>
      <button type="button" :class="{ selected: kind === 'market' }" @click="kind = 'market'">市价单</button>
    </div>
    <label>
      <span>{{ priceLabel }}</span>
      <div class="input-unit">
        <input
          id="order-price"
          v-model="price"
          type="number"
          :min="(book?.tickSize ?? 0.00001) * 100"
          :max="(1 - (book?.tickSize ?? 0.00001)) * 100"
          :step="(book?.tickSize ?? 0.001) * 100"
          required
          @input="priceEdited = true"
        /><span>¢</span>
      </div>
    </label>
    <label>
      <span>{{ amountMode ? "总花费上限（含费）" : "数量（股）" }}</span>
      <div class="input-unit">
        <input id="order-quantity" v-model="quantity" type="number" min="0.000001" max="1000000" step="any" required placeholder="0" /><span>{{ amountMode ? "pUSD" : "股" }}</span>
      </div>
    </label>
    <div class="quick-sizes">
      <template v-if="side === 'SELL'">
        <button v-for="fraction in [0.25, 0.5, 1]" :key="fraction" type="button" @click="fillFraction(fraction)">{{ fraction * 100 }}%</button>
      </template>
      <template v-else>
        <button v-for="size in [5, 10, 50]" :key="size" type="button" @click="quantity = String((Number(quantity) || 0) + size)">+{{ size }}</button>
      </template>
    </div>
    <label>
      有效方式
      <select v-model="timeInForce">
        <option v-for="option in allowedTif" :key="option" :value="option">
          {{ { FAK: "FAK · 部分成交，余量取消", FOK: "FOK · 必须全部成交", GTC: "GTC · 撤销前有效", GTD: "GTD · 指定到期" }[option] }}
        </option>
      </select>
    </label>
    <label :class="{ 'slot-hidden': timeInForce !== 'GTD' }">
      到期时间
      <input v-model="expiry" type="datetime-local" :required="timeInForce === 'GTD'" />
    </label>
    <label class="check" :class="{ 'slot-hidden': kind === 'market' }">
      <input v-model="postOnly" type="checkbox" role="switch" /><span>只挂单（Post-only）</span>
      <span class="muted">{{ postOnly ? "开" : "关" }}</span>
    </label>
    <dl class="estimate">
      <dt>{{ side === "BUY" ? "买入金额" + (amountMode ? "（含费上限）" : "（不含费）") : "卖出名义金额" }}</dt>
      <dd>{{ estimateValue }}</dd>
      <dt>价格保护</dt>
      <dd>{{ (side === "BUY" ? "不高于 " : "不低于 ") + cents(Number(price) / 100) }}</dd>
    </dl>
    <p class="inline-note">
      {{ position ? "当前持仓 " + number(position.size) + " 股 · 成本 " + cents(position.avgPrice) : "当前结果暂无持仓" }}
    </p>
    <p class="inline-note">{{ notice }}</p>
    <button v-if="!trading?.connected" type="button" class="secondary" @click="connect">连接交易账户</button>
    <button type="submit" class="primary" :disabled="previewDisabled || busy">
      预览{{ side === "BUY" ? "买入" : "卖出" }}订单
    </button>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </form>
  <p class="ticket-footnote">金额以 pUSD 计。市价单使用价格保护；预览后需再次确认。</p>

  <DialogShell v-model:open="dialogOpen" :title="'确认' + (buy ? '买入' : '卖出')">
    <template v-if="preview">
      <p class="confirmation-title">{{ preview.title }}</p>
      <dl class="estimate">
        <dt>交易钱包</dt>
        <dd class="mono wallet-address">{{ preview.wallet }}</dd>
        <dt>方向 / 结果</dt>
        <dd>{{ (buy ? "买入 " : "卖出 ") + outcomeLabel(preview.outcome, session.locale) }}</dd>
        <dt>订单类型</dt>
        <dd>{{ (preview.draft.kind === "limit" ? "限价 " : "市价 ") + preview.draft.timeInForce + (preview.draft.postOnly ? " · 只挂单" : "") }}</dd>
        <dt>{{ preview.draft.kind === "market" && buy ? "总花费上限" : "数量" }}</dt>
        <dd>{{ preview.draft.kind === "market" && buy ? money(preview.draft.quantity) : number(preview.draft.quantity) + " 股" }}</dd>
        <dt>{{ buy ? "最高价格" : "最低价格" }}</dt>
        <dd>{{ cents(preview.draft.price) }}</dd>
        <dt>当前可用余额</dt>
        <dd>{{ money(preview.balance) }}</dd>
        <dt>当前可卖股数</dt>
        <dd>{{ number(preview.availableShares) }} 股</dd>
        <dt>盘口预估可成交</dt>
        <dd>{{ number(preview.estimate.shares) }} 股</dd>
      </dl>
      <p class="inline-note">预览有效期 30 秒。成交量与均价会随盘口变化；限价单名义金额不含手续费，市价买入的总花费上限包含手续费。</p>
    </template>
    <p v-if="confirmError" class="error" role="alert">{{ confirmError }}</p>
    <div class="dialog-actions">
      <button :disabled="confirming" @click="dialogOpen = false">返回修改</button>
      <button class="primary" :disabled="confirming" @click="confirm">
        {{ lookupMode ? "查看提交结果" : "确认" + (buy ? "买入" : "卖出") + " " + (preview?.outcome ?? "") }}
      </button>
    </div>
  </DialogShell>
</template>
