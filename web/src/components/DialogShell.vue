<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

const open = defineModel<boolean>("open", { required: true });
defineProps<{ title: string }>();

const dialog = ref<HTMLDialogElement | null>(null);

watch(open, (value) => {
  const node = dialog.value;
  if (!node) return;
  if (value && !node.open) node.showModal();
  if (!value && node.open) node.close();
});

function onClose(): void {
  open.value = false;
}

function onClick(event: MouseEvent): void {
  if (event.target === dialog.value) dialog.value?.close();
}

onMounted(() => {
  if (open.value) dialog.value?.showModal();
  dialog.value?.addEventListener("close", onClose);
  dialog.value?.addEventListener("click", onClick);
});

onBeforeUnmount(() => {
  dialog.value?.removeEventListener("close", onClose);
  dialog.value?.removeEventListener("click", onClick);
  dialog.value?.close();
});
</script>

<template>
  <dialog ref="dialog">
    <form method="dialog">
      <div class="dialog-heading">
        <h2>{{ title }}</h2>
        <button aria-label="关闭">×</button>
      </div>
    </form>
    <slot />
  </dialog>
</template>
