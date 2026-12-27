<script setup lang="ts">
import { useId } from 'vue';
import SelectMenu from '../SelectMenu.vue';

defineProps<{
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  stackOnNarrow?: boolean;
}>();

const emit = defineEmits<{ change: [value: string] }>();
const controlId = useId();
</script>

<template>
  <div :class="[$style.field, { [$style.stacked]: stackOnNarrow }]">
    <label :for="controlId">{{ label }}</label>
    <SelectMenu
      :trigger-id="controlId"
      :label="label"
      :model-value="value"
      :options="options"
      @update:model-value="emit('change', $event)"
    />
  </div>
</template>

<style module lang="scss">
@use './layout';

.field {
  @include layout.field;
}

@container jbr-gallery (max-width: 420px) {
  .stacked {
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }
}
</style>
