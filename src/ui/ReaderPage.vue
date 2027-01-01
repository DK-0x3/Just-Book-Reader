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
  hostBody: HTMLElement;
}>();
const emit = defineEmits<{
  close: [];
}>();
const mobile = props.preferences.profile === 'mobile';
const active = ref(!mobile);
const reader = ref<InstanceType<typeof ReaderView>>();
const {
  appearance, settingsOpen, openSettings, closeSettings,
  changeLanguage, changeTheme, changeCardSize, changeReaderSettings, stepReaderSetting,
} = useSettings(props.preferences);

function flush(final = false): Promise<boolean> {
  return reader.value?.flush(final) ?? Promise.resolve(true);
}

function setActive(value: boolean): void {
  if (!mobile || active.value === value) return;
  active.value = value;
  if (!value) {
    settingsOpen.value = false;
    reader.value?.closePanels();
  }
}

defineExpose({ flush, setActive });
</script>

<template>
  <Teleport :to="hostBody" :disabled="!mobile">
    <div
      v-show="active"
      class="jbr-gallery"
      :class="mobile ? $style.fullscreen : $style.page"
      :data-theme="appearance.theme"
    >
      <ReaderView
        ref="reader"
        :file="book"
        :title="book.title"
        :theme="appearance.theme"
        :settings="appearance.reader"
        :settings-visible="settingsOpen"
        :mobile="mobile"
        :service="service"
        @close="emit('close')"
        @settings="openSettings"
      />
      <SettingsModal
        v-if="settingsOpen"
        :mobile="mobile"
        :preferences="appearance"
        @close="closeSettings"
        @reader-change="changeReaderSettings"
        @reader-step="stepReaderSetting"
        @theme-change="changeTheme"
        @language-change="changeLanguage"
        @card-size-change="changeCardSize"
      />
    </div>
  </Teleport>
</template>

<style module lang="scss">
.page {
  height: 100%;
  min-height: 320px;
  container: jbr-gallery / inline-size;
}

.fullscreen {
  position: fixed;
  inset: 0;
  z-index: 100;
  height: 100%;
  height: 100dvh;
  overflow: hidden;
  container-type: normal;
  isolation: auto;
}
</style>
