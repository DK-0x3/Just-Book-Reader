<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { PreferencesSnapshot } from '../domain/preferences';
import type { ReaderSettings, TypographySetting } from '../domain/reader-settings';
import { isOutsideDialog } from './dialog';
import Icon from './Icon.vue';
import LibraryAppearanceSection from './settings/LibraryAppearanceSection.vue';
import ReadingSettingsSection from './settings/ReadingSettingsSection.vue';

defineProps<{ preferences: PreferencesSnapshot }>();

const emit = defineEmits<{
  close: [];
  readerChange: [patch: Partial<ReaderSettings>];
  readerStep: [setting: TypographySetting, direction: -1 | 1];
  themeChange: [value: string];
  cardSizeChange: [value: string];
}>();
const { t } = useI18n({ useScope: 'global' });
const dialog = ref<HTMLDialogElement>();
let startedOutside = false;

function close(): void {
  dialog.value?.close();
}

function outsideClick(event: MouseEvent): void {
  if (startedOutside && isOutsideDialog(event, dialog.value)) close();
  startedOutside = false;
}

onMounted(() => dialog.value?.showModal());
</script>

<template>
  <dialog
    ref="dialog"
    :class="$style.dialog"
    :aria-label="t('settings.title')"
    @close="emit('close')"
    @pointerdown="startedOutside = isOutsideDialog($event, dialog)"
    @pointercancel="startedOutside = false"
    @click="outsideClick"
  >
    <header :class="$style.header">
      <h2>{{ t('settings.title') }}</h2>
      <button
        :class="$style.iconButton"
        type="button"
        :aria-label="t('library.close')"
        autofocus
        @click="close"
      >
        <Icon name="close" />
      </button>
    </header>

    <fieldset :class="$style.group" :disabled="preferences.loading">
      <legend>{{ t('settings.reading') }}</legend>
      <ReadingSettingsSection
        :settings="preferences.reader"
        @change="emit('readerChange', $event)"
        @step="(setting, direction) => emit('readerStep', setting, direction)"
      />
    </fieldset>

    <fieldset :class="$style.group" :disabled="preferences.loading">
      <legend>{{ t('settings.appearance') }}</legend>
      <LibraryAppearanceSection
        :theme="preferences.theme"
        :card-size="preferences.cardSize"
        @theme="emit('themeChange', $event)"
        @card-size="emit('cardSizeChange', $event)"
      />
    </fieldset>
    <p
      v-if="preferences.error"
      :class="$style.message"
      role="alert"
    >{{ t(preferences.error === 'load' ? 'appearance.loadError' : 'appearance.saveError') }}</p>
  </dialog>
</template>

<style module lang="scss">
@use './settings/layout';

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
    margin: 0;
    font-size: 17px;
    line-height: 1.3;
  }
}

.group {
  min-width: 0;
  margin: 0 0 14px;
  padding: 8px 10px;
  border: 1px solid var(--jbr-border);
  border-radius: var(--jbr-card-radius, 9px);

  legend {
    padding-inline: 6px;
    color: var(--jbr-muted);
    font-size: 12px;
    font-weight: 650;
  }
}

.dialog button.iconButton {
  @include layout.iconButton;
}

.message {
  margin: 0;
}
</style>
