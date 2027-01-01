<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { textWidths, validTextWidth } from '../../domain/reader-settings';
import SettingsSelectField from './SettingsSelectField.vue';

const props = defineProps<{ value: number }>();
const emit = defineEmits<{ change: [value: number] }>();
const { t } = useI18n({ useScope: 'global' });
const id = useId();
const options = computed(() => [
  ...textWidths.map(width => ({ value: String(width), label: `${width} ch` })),
  { value: 'custom', label: t('settings.custom') },
]);
const custom = ref(false);
const draft = ref('');
const width = computed(() => /^\d{2,3}$/.test(draft.value) ? Number(draft.value) : NaN);

watch(() => props.value, value => {
  custom.value = !textWidths.some(width => width === value);
  draft.value = String(value);
}, { immediate: true });

function select(value: string): void {
  custom.value = value === 'custom';
  if (!custom.value) emit('change', Number(value));
}

function apply(): void {
  if (!validTextWidth(width.value)) return;
  if (width.value === props.value) {
    custom.value = !textWidths.some(value => value === props.value);
    return;
  }
  emit('change', width.value);
}
</script>

<template>
  <SettingsSelectField
    :label="t('settings.textWidth')"
    :value="custom ? 'custom' : String(value)"
    :options="options"
    stack-on-narrow
    @change="select"
  />
  <form v-if="custom" :class="$style.custom" @submit.prevent="apply">
    <label :for="id">{{ t('settings.customWidth') }}</label>
    <input
      :id="id"
      v-model="draft"
      type="text"
      inputmode="numeric"
      :aria-invalid="!validTextWidth(width)"
    />
    <button type="submit" :disabled="!validTextWidth(width)">{{ t('settings.apply') }}</button>
  </form>
</template>

<style module lang="scss">
@use '../controls';

.custom {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-block: 5px;

  label {
    flex: 1 1 140px;
  }

  input[type='text'] {
    @include controls.field;
    width: 64px;
    height: 42px;
    padding: 8px;
    border: 1px solid var(--jbr-border);
    border-radius: 9px;
    background: var(--jbr-surface);
    color: var(--jbr-text);
    font: inherit;
  }

  button {
    @include controls.control;
  }
}
</style>
