<script setup lang="ts">
import { ref } from 'vue';
import type { PreferencesService } from '../app/preferences-service';
import type { ReaderService } from '../app/reader-service';
import type { BookFile } from '../domain/library';
import ReaderView from './ReaderView.vue';
import SettingsModal from './SettingsModal.vue';
import { useSettings } from './use-settings';

const props = defineProps<{
  book: BookFile & {
    title: string;
  };
  preferences: PreferencesService;
  service: ReaderService;
}>();
const emit = defineEmits<{
  close: [];
}>();
const reader = ref<InstanceType<typeof ReaderView>>();
const {
  appearance, settingsOpen, openSettings, closeSettings,
  changeTheme, changeCardSize, changeReaderSettings, stepReaderSetting,
} = useSettings(props.preferences);

function flush(final = false): Promise<boolean> {
  return reader.value?.flush(final) ?? Promise.resolve(true);
}

defineExpose({ flush });
</script>

<template>
  <div
    class="jbr-gallery"
    :class="$style.page"
    :data-theme="appearance.theme"
  >
    <ReaderView
      ref="reader"
      :file="book"
      :title="book.title"
      :theme="appearance.theme"
      :settings="appearance.reader"
      :settings-visible="settingsOpen"
      :mobile="preferences.profile === 'mobile'"
      :service="service"
      @close="emit('close')"
      @settings="openSettings"
    />
    <SettingsModal
      v-if="settingsOpen"
      :preferences="appearance"
      @close="closeSettings"
      @reader-change="changeReaderSettings"
      @reader-step="stepReaderSetting"
      @theme-change="changeTheme"
      @card-size-change="changeCardSize"
    />
  </div>
</template>

<style module lang="scss">
.page {
  height: 100%;
  min-height: 320px;
  container: jbr-gallery / inline-size;
}
</style>
