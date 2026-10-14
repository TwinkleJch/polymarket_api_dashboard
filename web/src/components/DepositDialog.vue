<script setup lang="ts">
import { computed } from "vue";

import { number } from "../format";
import { toast } from "../stores/session";
import { wallet } from "../stores/wallet";
import DialogShell from "./DialogShell.vue";

const open = defineModel<boolean>("open", { required: true });

const BNB_DEPOSIT_QR = "0x0000000000000000000000000000000000000000";
const BNB_CHAIN_ID = "56";

const tokens = computed(() => wallet.assets.filter((asset) => asset.chainId === BNB_CHAIN_ID && asset.token.symbol === "USDT"));

const minimum = computed(() => tokens.value.reduce((min, asset) => Math.min(min, asset.minCheckoutUsd), Infinity));

const showQr = computed(() => wallet.address.toLowerCase() === BNB_DEPOSIT_QR.toLowerCase());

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
    <img v-if="showQr" class="deposit-qr" src="/deposit-bnb.png" alt="BNB 收款地址二维码" width="196" height="196" />
    <p v-if="!tokens.length" class="error">当前没有查到 BNB 链上受支持的 USDT，先不要转账。</p>
  </DialogShell>
</template>
