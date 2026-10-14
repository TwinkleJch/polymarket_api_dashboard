<script setup lang="ts">
defineProps<{ headers: string[]; empty?: string; error?: string; loading?: boolean }>();
</script>

<template>
  <div v-if="loading" class="loading">正在获取数据…</div>
  <div v-else-if="error" class="error">{{ error }}</div>
  <div v-else-if="empty" class="empty">{{ empty }}</div>
  <div v-else class="table-wrap">
    <table>
      <thead>
        <tr>
          <th v-for="header in headers" :key="header">{{ header }}</th>
        </tr>
      </thead>
      <tbody>
        <slot />
      </tbody>
    </table>
  </div>
</template>
