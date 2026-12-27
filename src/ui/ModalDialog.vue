<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isOutsideDialog, keepDialogFocus } from './dialog';
import IconButton from './IconButton.vue';

defineProps<{
  title: string;
  label?: string;
  sheet?: boolean;
}>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n({ useScope: 'global' });
const dialog = ref<HTMLDialogElement>();
const closeButton = ref<InstanceType<typeof IconButton>>();
let startedOutside = false;

function close(): void {
  dialog.value?.close();
}

function outsideClick(event: MouseEvent): void {
  if (startedOutside && isOutsideDialog(event, dialog.value)) close();
  startedOutside = false;
}

function focusClose(): void {
  closeButton.value?.focus();
}

onMounted(() => dialog.value?.showModal());
onBeforeUnmount(close);
</script>

<template>
  <dialog
    ref="dialog"
    :class="[$style.dialog, { [$style.sheet]: sheet }]"
    :aria-label="label || title"
    @close="dialog && emit('close')"
    @keydown.tab="keepDialogFocus($event, dialog)"
    @pointerdown="startedOutside = isOutsideDialog($event, dialog)"
    @pointercancel="startedOutside = false"
    @click="outsideClick"
  >
    <header :class="$style.header">
      <h2>{{ title }}</h2>
      <IconButton
        ref="closeButton"
        icon="close"
        :label="t('library.close')"
        autofocus
        @click="close"
      />
    </header>
    <slot :focus-close="focusClose" />
  </dialog>
</template>

<style module lang="scss">
.dialog {
  box-sizing: border-box;
  width: min(460px, calc(100% - 24px));
  max-height: calc(100% - 24px);
  margin: auto;
  padding: 18px;
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--jbr-border);
  border-radius: var(--jbr-card-radius, 14px);
  background: var(--jbr-background);
  color: var(--jbr-text);
  box-shadow: var(--jbr-popup-shadow);
  font: inherit;

  &::backdrop {
    background: rgb(0 0 0 / 38%);
  }
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;

  h2 {
    min-width: 0;
    margin: 0;
    font-size: 17px;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }
}

.sheet {
  position: fixed;
  inset: auto 0 0;
  width: 100%;
  max-width: 100%;
  margin: 0;
  padding: 18px 20px 24px;
  border-radius: 16px 16px 0 0;

  .header button {
    width: 44px;
    min-height: 44px;
  }
}
</style>
