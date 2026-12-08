<script setup lang="ts">
import { computed } from "vue";

import { number } from "../format";
import { session, toast } from "../stores/session";
import { wallet } from "../stores/wallet";
import DialogShell from "./DialogShell.vue";

const open = defineModel<boolean>("open", { required: true });

const BNB_CHAIN_ID = "56";
// 用绑定写法传图片地址。模板里的静态 src 会被 Vite 当资源解析，/api 开头的路径会构建失败。
const QR_SRC = "/api/deposit-qr";

const tokens = computed(() => wallet.assets.filter((asset) => asset.chainId === BNB_CHAIN_ID && asset.token.symbol === "USDT"));

const minimum = computed(() => tokens.value.reduce((min, asset) => Math.min(min, asset.minCheckoutUsd), Infinity));

// 二维码只在本机配置了对应地址、且当前钱包就是那个地址时才显示。图片走本机接口。
const showQr = computed(() => {
  const configured = session.config.bnbQrAddress;
  return Boolean(configured) && wallet.address.toLowerCase() === configured!.toLowerCase();
});

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(wallet.address);
    toast("地址已复制");
  } catch {
    toast("复制失败，请手动选择地址");
  }
}
</script>

<template>
  <DialogShell v-model:open="open" title="充值">
    <p>
      钱包里的网络选 BNB Smart Chain，币种选 USDT，转到下面这个地址，最低 ${{
        number(Number.isFinite(minimum) ? minimum : 2, 0)
      }}。到账后会计成 pUSD。这里只申请地址和查询到账，不会替你转账。
    </p>
    <div class="deposit-address">
      <code :title="wallet.address">{{ wallet.address || "没有拿到收款地址" }}</code>
      <button :disabled="!wallet.address" @click="copy">复制</button>
    </div>
    <img v-if="showQr" class="deposit-qr" :src="QR_SRC" alt="BNB 收款地址二维码" width="196" height="196" />
    <p v-if="!tokens.length" class="error">当前没有查到 BNB 链上受支持的 USDT，先不要转账。</p>
  </DialogShell>
</template>
