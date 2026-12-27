<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { galleryCardSizes, galleryThemes, interfaceLanguages, type GalleryAppearance } from '../../domain/preferences';
import SettingsSelectField from './SettingsSelectField.vue';

defineProps<GalleryAppearance>();

const emit = defineEmits<{
  language: [value: string];
  theme: [value: string];
  cardSize: [value: string];
}>();
const { t } = useI18n({ useScope: 'global' });
const languages = computed(() => interfaceLanguages.map(value => ({
  value,
  label: t(`appearance.languages.${value}`),
})));
const themes = computed(() => galleryThemes.map(value => ({
  value,
  label: t(`appearance.${value}`),
})));
const cardSizes = computed(() => galleryCardSizes.map(value => ({
  value,
  label: t(`appearance.sizes.${value}`),
})));
</script>

<template>
  <SettingsSelectField
    :label="t('appearance.language')"
    :value="language"
    :options="languages"
    @change="emit('language', $event)"
  />
  <SettingsSelectField
    :label="t('appearance.theme')"
    :value="theme"
    :options="themes"
    @change="emit('theme', $event)"
  />
  <SettingsSelectField
    :label="t('appearance.cardSize')"
    :value="cardSize"
    :options="cardSizes"
    @change="emit('cardSize', $event)"
  />
</template>
