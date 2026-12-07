<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  isReaderFont,
  isReadingMode,
  readerFonts,
  readingModes,
  typographyLimits,
  type ReaderSettings,
  type TypographySetting,
} from '../../domain/reader-settings';
import Icon from '../Icon.vue';
import SettingsSelectField from './SettingsSelectField.vue';

defineProps<{ settings: ReaderSettings }>();

const emit = defineEmits<{
  change: [patch: Partial<ReaderSettings>];
  step: [setting: TypographySetting, direction: -1 | 1];
}>();
const { t, n } = useI18n({ useScope: 'global' });
const metrics = Object.keys(typographyLimits) as TypographySetting[];
const modes = computed(() => readingModes.map(value => ({
  value,
  label: t(`settings.modes.${value}`),
})));
const fonts = computed(() => readerFonts.map(value => ({
  value,
  label: t(`settings.fonts.${value}`),
})));

function chooseMode(value: string): void {
  if (isReadingMode(value)) emit('change', { mode: value });
}

function chooseFont(value: string): void {
  if (isReaderFont(value)) emit('change', { font: value });
}
</script>

<template>
  <SettingsSelectField
    :label="t('settings.mode')"
    :value="settings.mode"
    :options="modes"
    stack-on-narrow
    @change="chooseMode"
  />
  <SettingsSelectField
    :label="t('settings.font')"
    :value="settings.font"
    :options="fonts"
    @change="chooseFont"
  />
  <div v-for="key in metrics" :key="key" :class="$style.field">
    <span>{{ t(`settings.${key}`) }}</span>
    <div :class="$style.stepper" role="group" :aria-label="t(`settings.${key}`)">
      <button
        :class="$style.iconButton"
        type="button"
        :aria-label="t('settings.decrease', { setting: t(`settings.${key}`) })"
        :disabled="settings[key] <= typographyLimits[key].min"
        @click="emit('step', key, -1)"
      >
        <Icon name="minus" />
      </button>
      <output>{{ n(settings[key]) }}{{ key === 'lineHeight' ? '' : ' px' }}</output>
      <button
        :class="$style.iconButton"
        type="button"
        :aria-label="t('settings.increase', { setting: t(`settings.${key}`) })"
        :disabled="settings[key] >= typographyLimits[key].max"
        @click="emit('step', key, 1)"
      >
        <Icon name="plus" />
      </button>
    </div>
  </div>
</template>

<style module lang="scss">
@use './layout';

.field {
  @include layout.field;
}

.stepper {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr) 34px;
  align-items: center;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.stepper button.iconButton {
  @include layout.iconButton;
}
</style>
