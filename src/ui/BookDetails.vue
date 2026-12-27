<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Book } from '../domain/library';
import ModalDialog from './ModalDialog.vue';

const BYTES_PER_KIB = 1024;
const BYTES_PER_MIB = BYTES_PER_KIB ** 2;

const props = defineProps<{
  book: Book;
}>();
const emit = defineEmits<{
  close: [];
  retry: [path: string];
}>();
const { t, locale } = useI18n({ useScope: 'global' });

const filename = computed(
  () => props.book.path.split('/').pop() || props.book.name,
);
const size = computed(() => {
  const bytes = props.book.size;
  const divisor =
    bytes >= BYTES_PER_MIB
      ? BYTES_PER_MIB
      : bytes >= BYTES_PER_KIB
        ? BYTES_PER_KIB
        : 1;
  const unit =
    divisor === BYTES_PER_MIB
      ? 'mib'
      : divisor === BYTES_PER_KIB
        ? 'kib'
        : 'bytes';
  return `${new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(bytes / divisor)} ${t(`library.${unit}`)}`;
});

function retry(focusClose: () => void): void {
  emit('retry', props.book.path);
  focusClose();
}
</script>

<template>
  <ModalDialog
    v-slot="{ focusClose }"
    :class="$style.details"
    :title="t('library.details')"
    @close="emit('close')"
  >
    <h3 :class="$style.title">{{ book.title }}</h3>
    <p :class="$style.author">
      {{ book.author || t('library.unknownAuthor') }}
    </p>
    <dl :class="$style.properties">
      <dt>{{ t('library.file') }}</dt>
      <dd>{{ filename }}</dd>
      <dt>{{ t('library.path') }}</dt>
      <dd>{{ book.path }}</dd>
      <dt>{{ t('library.size') }}</dt>
      <dd>{{ size }}</dd>
      <dt>{{ t('library.format') }}</dt>
      <dd>EPUB</dd>
    </dl>
    <p v-if="book.metadataStatus === 'loading'" role="status">
      {{ t('library.loadingMetadata') }}
    </p>
    <div v-if="book.metadataStatus === 'error'" :class="$style.error">
      <p role="alert">
        {{
          t(
            book.metadataError === 'too-large'
              ? 'library.tooLarge'
              : 'library.metadataError',
          )
        }}
      </p>
      <button
        :class="$style.control"
        type="button"
        @click="retry(focusClose)"
      >
        {{ t('library.retry') }}
      </button>
    </div>
  </ModalDialog>
</template>

<style module lang="scss">
@use './controls';

dialog.details {
  width: min(520px, calc(100% - 24px));
  overflow-wrap: anywhere;
}

.title {
  margin: 0 0 8px;
  font-size: 18px;
}

.author {
  margin: 0 0 24px;
  color: var(--jbr-muted);
}

.properties {
  display: grid;
  grid-template-columns: minmax(0, 100px) minmax(0, 1fr);
  gap: 12px;
  margin: 0;

  dt {
    color: var(--jbr-muted);
  }

  dd {
    margin: 0;
    min-width: 0;
  }

  @media (max-width: 375px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;

    dd {
      margin-bottom: 12px;
    }
  }
}

button.control {
  @include controls.control;
}

.error {
  margin-top: 24px;
}
</style>
