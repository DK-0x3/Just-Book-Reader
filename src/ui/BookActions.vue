<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isOutsideDialog, keepDialogFocus } from './dialog';
import Icon from './Icon.vue';

defineProps<{ title: string }>();
const emit = defineEmits<{ close: []; details: [] }>();
const { t } = useI18n({ useScope: 'global' });
const dialog = ref<HTMLDialogElement>();
let startedOutside = false;

function outsideClick(event: MouseEvent): void {
  if (startedOutside && isOutsideDialog(event, dialog.value)) emit('close');
  startedOutside = false;
}

onMounted(() => dialog.value?.showModal());
onBeforeUnmount(() => dialog.value?.close());
</script>

<template>
  <dialog
    ref="dialog"
    :class="$style.actions"
    :aria-label="t('library.actions')"
    @cancel.prevent="emit('close')"
    @keydown.tab="keepDialogFocus($event, dialog)"
    @pointerdown="startedOutside = isOutsideDialog($event, dialog)"
    @pointercancel="startedOutside = false"
    @click="outsideClick"
  >
    <header :class="$style.heading">
      <h2>{{ title }}</h2>
      <button
        :class="[$style.control, $style.close]"
        type="button"
        :aria-label="t('library.close')"
        autofocus
        @click="emit('close')"
      >
        <Icon name="close" />
      </button>
    </header>
    <button :class="[$style.control, $style.action]" type="button" @click="emit('details')">
      <Icon name="info" />{{ t('library.details') }}
    </button>
  </dialog>
</template>

<style module lang="scss">
@use './controls';

.actions {
  box-sizing: border-box;
  position: fixed;
  inset: auto 0 0;
  width: 100%;
  max-width: 100%;
  max-height: calc(100% - 24px);
  margin: 0;
  padding: 18px 20px 24px;
  overflow: auto;
  border: 1px solid var(--jbr-border);
  border-radius: 16px 16px 0 0;
  background: var(--jbr-background);
  color: var(--jbr-text);
  box-shadow: var(--jbr-popup-shadow);
  font: inherit;

  &::backdrop {
    background: rgb(0 0 0 / 45%);
  }
}

.heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;

  h2 {
    min-width: 0;
    margin: 0;
    font-size: 18px;
    overflow-wrap: anywhere;
  }
}

.control {
  @include controls.control;
  min-height: 44px;
}

.close {
  flex: none;
  width: 44px;
  padding: 9px;
}

.action {
  justify-content: flex-start;
  width: 100%;
}
</style>
