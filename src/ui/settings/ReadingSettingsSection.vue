<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  isReaderAlignment,
  isReaderFont,
  isReadingNavigation,
  isReadingScope,
  readerAlignments,
  readerFonts,
  readingNavigations,
  readingScopes,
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
const scopes = computed(() => readingScopes.map(value => ({
  value,
  label: t(`settings.scopes.${value}`),
})));
const navigations = computed(() => readingNavigations.map(value => ({
  value,
  label: t(`settings.navigations.${value}`),
})));
const alignments = computed(() => readerAlignments.map(value => ({
  value,
  label: t(`settings.alignments.${value}`),
})));
const fonts = computed(() => readerFonts.map(value => ({
  value,
  label: t(`settings.fonts.${value}`),
})));

function chooseScope(value: string): void {
  if (isReadingScope(value)) emit('change', { scope: value });
}

function chooseNavigation(value: string): void {
  if (isReadingNavigation(value)) emit('change', { navigation: value });
}

function chooseAlignment(value: string): void {
  if (isReaderAlignment(value)) emit('change', { alignment: value });
}

function chooseFont(value: string): void {
  if (isReaderFont(value)) emit('change', { font: value });
}
</script>

<template>
  <SettingsSelectField
    :label="t('settings.scope')"
    :value="settings.scope"
    :options="scopes"
    stack-on-narrow
    @change="chooseScope"
  />
  <SettingsSelectField
    :label="t('settings.navigation')"
    :value="settings.navigation"
    :options="navigations"
    stack-on-narrow
    @change="chooseNavigation"
  />
  <SettingsSelectField
    :label="t('settings.alignment')"
    :value="settings.alignment"
    :options="alignments"
    stack-on-narrow
    @change="chooseAlignment"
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
