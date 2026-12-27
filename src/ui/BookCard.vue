<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Book } from '../domain/library';
import Icon from './Icon.vue';
import { useBookTitleTooltip } from './use-book-title-tooltip';

const METADATA_PRELOAD_MARGIN = '180px';

const props = defineProps<{
  book: Book;
  mobile: boolean;
  progress?: number;
}>();
const emit = defineEmits<{
  visibility: [path: string, visible: boolean];
  read: [];
  details: [path: string, trigger: HTMLButtonElement];
  actions: [path: string, trigger: HTMLButtonElement];
  retry: [path: string];
}>();
const { t, locale } = useI18n({ useScope: 'global' });
const progressText = computed(() => props.progress === undefined
  ? undefined
  : new Intl.NumberFormat(locale.value, { style: 'percent' }).format(Math.round(props.progress) / 100));

const card = ref<HTMLElement>();
const readButton = ref<HTMLButtonElement>();
const imageFailed = ref(false);
const title = ref<HTMLElement>();
const tooltip = ref<HTMLElement>();
const {
  tooltipOpen,
  tooltipPlacement,
  tooltipId,
  pointerEnter,
  pointerLeave,
  focusTitle,
  blurTitle,
  hideTooltip,
  dismissTooltip,
} = useBookTitleTooltip(
  title,
  readButton,
  tooltip,
  () => !props.mobile,
  () => props.book.title,
);
let observer: IntersectionObserver | undefined;

function retry(): void {
  emit('retry', props.book.path);
  readButton.value?.focus();
}

function readBook(): void {
  hideTooltip();
  emit('read');
}

function openBookDialog(event: MouseEvent): void {
  hideTooltip();
  const trigger = event.currentTarget as HTMLButtonElement;
  if (props.mobile) emit('actions', props.book.path, trigger);
  else emit('details', props.book.path, trigger);
}

watch(() => props.book.coverUrl, () => {
  imageFailed.value = false;
});

onMounted(() => {
  if (!card.value) return;
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) emit('visibility', props.book.path, entry.isIntersecting);
  }, { rootMargin: METADATA_PRELOAD_MARGIN });
  observer.observe(card.value);
});

onUnmounted(() => {
  observer?.disconnect();
  emit('visibility', props.book.path, false);
});
</script>

<template>
  <article
    ref="card"
    :class="[$style.jbrBook, { [$style.tooltipActive]: tooltipOpen }]"
    :aria-busy="book.metadataStatus === 'loading'"
    @pointerenter="pointerEnter"
    @pointerleave="pointerLeave"
  >
    <button
      ref="readButton"
      :class="$style.readButton"
      type="button"
      :aria-label="t('reader.open', { title: book.title })"
      :aria-describedby="tooltipOpen ? tooltipId : undefined"
      @focus="focusTitle"
      @blur="blurTitle"
      @keydown.esc="dismissTooltip"
      @click="readBook"
    >
      <span
        v-if="tooltipOpen"
        :id="tooltipId"
        ref="tooltip"
        :class="$style.tooltip"
        :style="tooltipPlacement"
        role="tooltip"
      >{{ book.title }}</span>
    </button>
    <div :class="$style.coverStage" aria-hidden="true">
      <div
        :class="[$style.cover, { [$style.coverFallback]: !book.coverUrl || imageFailed }]"
      >
        <img
          v-if="book.coverUrl && !imageFailed"
          :class="$style.image"
          :src="book.coverUrl"
          alt=""
          loading="lazy"
          decoding="async"
          @error="imageFailed = true"
        />
        <template v-else>
          <span :class="$style.coverAuthor">{{ book.author || 'EPUB' }}</span>
          <span :class="$style.coverTitle">{{ book.title }}</span>
          <span :class="$style.coverBottom">
            <Icon name="book" />
            <span>EPUB</span>
          </span>
        </template>
      </div>
    </div>
    <button
      :class="[$style.cardButton, mobile ? $style.actionsButton : $style.detailsButton]"
      type="button"
      aria-haspopup="dialog"
      :aria-label="t(mobile ? 'library.openActions' : 'library.openDetails', { title: book.title })"
      @click="openBookDialog"
    >
      <Icon :name="mobile ? 'more' : 'info'" />
    </button>
    <div :class="$style.info">
      <h2 ref="title" :class="$style.title">{{ book.title }}</h2>
      <p :class="$style.author">
        {{ book.author || t('library.unknownAuthor') }}
      </p>
      <div :class="$style.meta">
        <span>EPUB</span>
        <span v-if="progress !== undefined" aria-hidden="true">{{ progressText }}</span>
        <span
          v-else
          role="img"
          :aria-label="t('library.progressUnavailable')"
        >—</span>
      </div>
      <div
        v-if="progress !== undefined"
        :class="$style.progress"
        role="progressbar"
        :aria-label="t('library.progress')"
        :aria-valuenow="Math.round(progress)"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <span :style="{ width: `${progress}%` }" />
      </div>
      <div v-else :class="$style.progress" aria-hidden="true" />
    </div>
    <div v-if="book.metadataStatus === 'error'" :class="$style.bookError">
      <p :class="$style.errorMessage" role="alert">
        {{ t(book.metadataError === 'too-large' ? 'library.tooLarge' : 'library.metadataError') }}
      </p>
      <button
        :class="$style.retry"
        type="button"
        @click="retry"
      >{{ t('library.retry') }}</button>
    </div>
  </article>
</template>

<style module lang="scss">

@use './controls';

.jbrBook {
  position: relative;
  min-width: 0;
  align-self: start;
  border: 1px solid var(--jbr-card-border, color-mix(in srgb, var(--jbr-border) 70%, transparent));
  border-radius: var(--jbr-card-radius, 15px);
  background: color-mix(in srgb, var(--jbr-surface) 55%, var(--jbr-background));
  color: var(--jbr-text);
  box-shadow: 0 2px 6px color-mix(in srgb, var(--jbr-shadow) 30%, transparent);
  transition: background-color var(--jbr-duration), border-color var(--jbr-duration),
    box-shadow var(--jbr-duration), transform var(--jbr-duration);
}

.tooltipActive {
  z-index: 10;
}

.jbrBook .cardButton {
  --no-tooltip: true;
  position: absolute;
  inset: 24px 24px auto auto;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  margin: 0;
  padding: 0;
  border: 1px solid var(--jbr-border);
  border-radius: 50%;
  color: var(--jbr-text);
  background: var(--jbr-surface);
  box-shadow: none;
  cursor: pointer;
  transition: color 180ms, border-color 180ms;

  &:is(:hover, :focus-visible, :active) {
    background: var(--jbr-surface);
    border-color: var(--jbr-accent);
    color: var(--jbr-accent);
    box-shadow: none;
  }

  &:focus-visible {
    @include controls.focus;
  }
}

.jbrBook .actionsButton {
  width: 44px;
  height: 44px;
}

.jbrBook .readButton {
  // Obsidian otherwise adds a second tooltip from aria-label.
  --no-tooltip: true;
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: inherit;
  box-shadow: none;
  background: transparent;
  cursor: pointer;

  &:hover, &:active {
    background: transparent;
    box-shadow: none;
  }

  &:focus-visible {
    @include controls.focus;
  }
}

.coverStage {
  padding: 16px 18px 0;
}

.cover {
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  width: 100%;
  aspect-ratio: 2 / 3;
  min-height: 0;
  border: var(--jbr-cover-border, 0);
  overflow: hidden;
  border-radius: var(--jbr-cover-radius, 3px 7px 7px 3px);
  background: var(--jbr-surface);
  box-shadow: 2px 5px 12px var(--jbr-shadow);
  transition: transform var(--jbr-duration), box-shadow var(--jbr-duration);
}

.coverFallback {
  padding: 18px 14px;
  border: 1px solid color-mix(in srgb, var(--jbr-accent) 18%, var(--jbr-border));
  background: var(--jbr-cover-fill, var(--jbr-cover-background,
    linear-gradient(145deg, color-mix(in srgb, var(--jbr-accent) 22%, var(--jbr-surface)), var(--jbr-surface))));

  &::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 5px;
    border-left: 1px solid color-mix(in srgb, var(--jbr-text) 12%, transparent);
  }

  &::after {
    content: '';
    position: absolute;
    width: 140%;
    aspect-ratio: 1;
    left: 24%;
    top: 30%;
    border: 1px solid color-mix(in srgb, var(--jbr-accent) 24%, transparent);
    border-radius: var(--jbr-cover-decoration-radius, 50%);
    transform: var(--jbr-cover-decoration-transform, none);
    display: var(--jbr-cover-decoration-display, block);
    pointer-events: none;
  }
}

.coverAuthor {
  z-index: 1;
  max-height: 3em;
  overflow: hidden;
  overflow-wrap: anywhere;
  font-size: 10px;
  line-height: 1.5;
  text-transform: uppercase;
  letter-spacing: 1.3px;
}

.coverTitle {
  z-index: 1;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 5;
  overflow: hidden;
  overflow-wrap: anywhere;
  font: 400 20px/1.18 Georgia, serif;
  letter-spacing: -.4px;
}

.coverBottom {
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--jbr-muted);
  font-size: 9px;
  letter-spacing: 1.3px;

  svg {
    width: 13px;
    height: 13px;
    flex: none;
  }
}

.image {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  min-height: 0;
  margin: 0;
  object-fit: contain;
  filter: var(--jbr-cover-filter, none);
}

.info {
  padding: 17px 16px 13px;
}

.title {
  transition: color 180ms;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  height: 2.8em;
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--jbr-text);
  overflow-wrap: anywhere;
}

.author {
  height: 1.5em;
  margin: 5px 0 0;
  color: var(--jbr-muted);
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-top: 15px;
  color: var(--jbr-muted);
  font-size: 10px;
  line-height: 1.5;
  letter-spacing: .3px;

  > span {
    padding: 3px 6px;
    border-radius: 4px;
    background: var(--jbr-surface);
  }
}

.progress {
  height: 4px;
  margin-top: 9px;
  overflow: hidden;
  border-radius: 4px;
  background: var(--jbr-border);

  > span {
    display: block;
    height: 100%;
    background: var(--jbr-accent);
  }
}

.bookError {
  position: relative;
  z-index: 2;
  margin: 0 16px 13px;
}

.errorMessage {
  margin: 0;
  color: var(--jbr-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.jbrBook button.retry {
  @include controls.control;
  margin-top: 4px;
  min-height: 36px;
  padding: 4px 8px;
}

.tooltip {
  display: block;
  position: absolute;
  z-index: 1000;
  box-sizing: border-box;
  width: max-content;
  max-width: min(360px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 9px 12px;
  border: 1px solid var(--jbr-border);
  border-radius: 8px;
  background: var(--jbr-surface);
  color: var(--jbr-text);
  box-shadow: var(--jbr-popup-shadow);
  font-size: 14px;
  line-height: 1.5;
  white-space: normal;
  text-align: start;
  overflow-wrap: anywhere;
}

@media (hover: hover) and (pointer: fine) {
  .detailsButton {
    opacity: 0;
    pointer-events: none;
  }

  .jbrBook:hover .detailsButton,
  .jbrBook:focus-within .detailsButton {
    opacity: 1;
    pointer-events: auto;
  }

  .jbrBook:hover {
    background: color-mix(in srgb, var(--jbr-accent) 6%, var(--jbr-surface));
    border-color: color-mix(in srgb, var(--jbr-accent) 40%, var(--jbr-border));
    box-shadow: 0 14px 30px var(--jbr-shadow),
      0 0 22px color-mix(in srgb, var(--jbr-accent) 5%, transparent);
    transform: var(--jbr-card-transform);

    .cover {
      transform: var(--jbr-cover-transform);
      box-shadow: 3px 9px 18px var(--jbr-shadow);
    }

    .title {
      color: var(--jbr-accent);
    }
  }
}

@container jbr-gallery (max-width: 540px) {
  .jbrBook .cardButton {
    inset: 16px 16px auto auto;
  }

  .coverStage {
    padding: 10px 10px 0;
  }

  .coverFallback {
    padding: 12px 10px;
  }

  .coverTitle {
    font-size: 16px;
  }

  .coverAuthor {
    font-size: 9px;
    letter-spacing: .7px;
  }

  .info {
    padding: 13px 11px 10px;
  }

  .title {
    font-size: 13px;
  }

  .meta {
    margin-top: 12px;
  }
}
</style>
