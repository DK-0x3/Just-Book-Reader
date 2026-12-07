<script setup lang="ts">
import { useId } from 'vue';

defineProps<{
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  stackOnNarrow?: boolean;
}>();

const emit = defineEmits<{ change: [value: string] }>();
const controlId = useId();

function choose(event: Event): void {
  emit('change', (event.currentTarget as HTMLSelectElement).value);
}
</script>

<template>
  <div :class="[$style.field, { [$style.stacked]: stackOnNarrow }]">
    <label :for="controlId">{{ label }}</label>
    <div :class="$style.selectControl">
      <select :id="controlId" :value="value" @change="choose">
        <option v-for="option in options" :key="option.value" :value="option.value">
          {{ option.label }}
        </option>
      </select>
    </div>
  </div>
</template>

<style module lang="scss">
@use '../controls';
@use './layout';

.field {
  @include layout.field;
}

.selectControl {
  position: relative;
  min-width: 0;

  &::after {
    position: absolute;
    inset-block-start: 50%;
    inset-inline-end: 11px;
    width: 6px;
    height: 6px;
    border-inline-end: 1.5px solid var(--jbr-muted);
    border-block-end: 1.5px solid var(--jbr-muted);
    transform: translateY(-75%) rotate(45deg);
    pointer-events: none;
    content: '';
  }
}

.field .selectControl > select {
  appearance: none;
  width: 100%;
  min-width: 0;
  min-height: 38px;
  padding-inline: 8px 24px;
  border: 1px solid var(--jbr-border);
  border-radius: var(--jbr-card-radius, 6px);
  background-color: var(--jbr-surface);
  color: var(--jbr-text);
  font: inherit;

  &:focus-visible {
    @include controls.focus;
  }
}

@container jbr-gallery (max-width: 420px) {
  .stacked {
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }
}
</style>
