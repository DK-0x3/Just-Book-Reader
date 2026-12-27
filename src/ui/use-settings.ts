import { nextTick, onUnmounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import type { PreferencesService } from '../app/preferences-service';
import { isGalleryCardSize, isGalleryTheme, isInterfaceLanguage } from '../domain/preferences';
import {
  typographyLimits,
  type ReaderSettings,
  type TypographySetting,
} from '../domain/reader-settings';

export function useSettings(preferences: PreferencesService) {
  const { locale } = useI18n({ useScope: 'global' });
  const hostLocale = locale.value;
  const appearance = shallowRef(preferences.snapshot());
  const settingsOpen = ref(false);
  let settingsTrigger: HTMLButtonElement | undefined;
  const unsubscribe = preferences.subscribe(value => {
    appearance.value = value;
    locale.value = value.language === 'auto' ? hostLocale : value.language;
  });
  onUnmounted(unsubscribe);

  function changeLanguage(value: string): void {
    if (isInterfaceLanguage(value)) void preferences.setLanguage(value);
  }

  function changeTheme(value: string): void {
    if (isGalleryTheme(value)) void preferences.setTheme(value);
  }

  function changeCardSize(value: string): void {
    if (isGalleryCardSize(value)) void preferences.setCardSize(value);
  }

  function changeReaderSettings(patch: Partial<ReaderSettings>): void {
    void preferences.setReaderSettings({ ...preferences.snapshot().reader, ...patch });
  }

  function stepReaderSetting(key: TypographySetting, direction: -1 | 1): void {
    const { min, max, step } = typographyLimits[key];
    const current = preferences.snapshot().reader[key];
    const next = Number((current + direction * step).toFixed(2));
    changeReaderSettings({ [key]: Math.min(max, Math.max(min, next)) });
  }

  function openSettings(trigger: HTMLButtonElement): void {
    settingsTrigger = trigger;
    settingsOpen.value = true;
  }

  function closeSettings(): void {
    settingsOpen.value = false;
    void nextTick(() => {
      settingsTrigger?.focus({ preventScroll: true });
      settingsTrigger = undefined;
    });
  }

  return {
    appearance,
    settingsOpen,
    openSettings,
    closeSettings,
    changeLanguage,
    changeTheme,
    changeCardSize,
    changeReaderSettings,
    stepReaderSetting,
  };
}
