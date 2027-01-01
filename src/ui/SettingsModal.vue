<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { PreferencesSnapshot } from '../domain/preferences';
import type { ReaderSettings, TypographySetting } from '../domain/reader-settings';
import ModalDialog from './ModalDialog.vue';
import TextWidthField from './settings/TextWidthField.vue';
import LibraryAppearanceSection from './settings/LibraryAppearanceSection.vue';
import ReadingSettingsSection from './settings/ReadingSettingsSection.vue';

defineProps<{ preferences: PreferencesSnapshot; mobile: boolean }>();

const emit = defineEmits<{
  close: [];
  readerChange: [patch: Partial<ReaderSettings>];
  readerStep: [setting: TypographySetting, direction: -1 | 1];
  languageChange: [value: string];
  themeChange: [value: string];
  cardSizeChange: [value: string];
}>();
const { t } = useI18n({ useScope: 'global' });
</script>

<template>
  <ModalDialog :title="t('settings.title')" @close="emit('close')">
    <fieldset :class="$style.group" :disabled="preferences.loading">
      <legend>{{ t('settings.reading') }}</legend>
      <ReadingSettingsSection
        :settings="preferences.reader"
        @change="emit('readerChange', $event)"
        @step="(setting, direction) => emit('readerStep', setting, direction)"
      />
      <TextWidthField
        v-if="!mobile"
        :value="preferences.reader.textWidth"
        @change="emit('readerChange', { textWidth: $event })"
      />
    </fieldset>

    <fieldset :class="$style.group" :disabled="preferences.loading">
      <legend>{{ t('settings.appearance') }}</legend>
      <LibraryAppearanceSection
        :language="preferences.language"
        :theme="preferences.theme"
        :card-size="preferences.cardSize"
        @language="emit('languageChange', $event)"
        @theme="emit('themeChange', $event)"
        @card-size="emit('cardSizeChange', $event)"
      />
    </fieldset>
    <p
      v-if="preferences.error"
      :class="$style.message"
      role="alert"
    >{{ t(preferences.error === 'load' ? 'appearance.loadError' : 'appearance.saveError') }}</p>
  </ModalDialog>
</template>

<style module lang="scss">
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

.message {
  margin: 0;
}
</style>
