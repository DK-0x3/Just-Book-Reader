<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import Icon from './Icon.vue';
import ModalDialog from './ModalDialog.vue';

defineProps<{ title: string }>();
const emit = defineEmits<{ close: []; details: [] }>();
const { t } = useI18n({ useScope: 'global' });
</script>

<template>
  <ModalDialog :title="title" :label="t('library.actions')" sheet @close="emit('close')">
    <button :class="$style.action" type="button" @click="emit('details')">
      <Icon name="info" />{{ t('library.details') }}
    </button>
  </ModalDialog>
</template>

<style module lang="scss">
@use './controls';

button.action {
  @include controls.control;
  justify-content: flex-start;
  width: 100%;
  min-height: 44px;
}
</style>
