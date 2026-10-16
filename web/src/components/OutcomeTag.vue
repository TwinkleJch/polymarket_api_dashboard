<script setup lang="ts">
import { outcomeLabel, sideClass } from "../format";
import { session } from "../stores/session";

defineProps<{ outcome: unknown }>();
</script>

<template>
  <span :class="'position-side ' + sideClass(outcome)">{{ outcomeLabel(outcome, session.locale) }}</span>
</template>
