<script setup lang="ts">
type HeaderConfig = string | { label: string; align?: 'left' | 'right' | 'center' };

defineProps<{ headers: HeaderConfig[]; empty?: string; error?: string; loading?: boolean }>();

function getLabel(header: HeaderConfig): string {
  return typeof header === 'string' ? header : header.label;
}

function getAlign(header: HeaderConfig): string | undefined {
  return typeof header === 'string' ? undefined : header.align;
}
</script>

<template>
  <div v-if="loading" class="loading">正在获取数据…</div>
  <div v-else-if="error" class="error">{{ error }}</div>
  <div v-else-if="empty" class="empty">{{ empty }}</div>
  <div v-else class="table-wrap">
    <table>
      <thead>
        <tr>
          <th v-for="(header, index) in headers" :key="index" :class="getAlign(header) ? `align-${getAlign(header)}` : undefined">
            {{ getLabel(header) }}
          </th>
        </tr>
      </thead>
      <tbody>
        <slot />
      </tbody>
    </table>
  </div>
</template>
