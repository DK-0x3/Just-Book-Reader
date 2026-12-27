<script setup lang="ts">
import { ref } from 'vue';
import Icon from './Icon.vue';
import type { IconName } from './icons';

defineProps<{
  icon: IconName;
  label: string;
}>();

const button = ref<HTMLButtonElement>();
defineExpose({ focus: () => button.value?.focus() });
</script>

<template>
  <button ref="button" :class="$style.iconButton" type="button" :aria-label="label">
    <Icon :name="icon" />
  </button>
</template>

<style module lang="scss">
@use './controls';

button.iconButton {
  @include controls.control;
  --no-tooltip: true;
  flex: none;
  width: 34px;
  min-height: 36px;
  padding: 0;
}
</style>
