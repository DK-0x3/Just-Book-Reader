<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { computed, nextTick, onMounted, onUnmounted, ref, shallowReactive, shallowRef, watch } from 'vue';
import { progressFor } from '../app/reading-positions';
import type { LibraryService } from '../app/library-service';
import type { PreferencesService } from '../app/preferences-service';
import { filterBooks, type Book, type LibrarySnapshot } from '../domain/library';
import type { ReadingPosition } from '../domain/reader';
import BookActions from './BookActions.vue';
import BookCard from './BookCard.vue';
import BookDetails from './BookDetails.vue';
import SettingsModal from './SettingsModal.vue';
import SelectMenu from './SelectMenu.vue';
import Icon from './Icon.vue';
import IconButton from './IconButton.vue';
import { galleryCardSizes, galleryThemes, isGallerySort } from '../domain/preferences';
import { useSettings } from './use-settings';

const props = defineProps<{
  service: LibraryService;
  preferences: PreferencesService;
  openBook: (book: Book) => void;
}>();
const service = props.service;
const preferences = props.preferences;
const {
  appearance, settingsOpen, openSettings, closeSettings,
  changeLanguage, changeTheme, changeCardSize, changeReaderSettings, stepReaderSetting,
} = useSettings(preferences);
const { t } = useI18n({ useScope: 'global' });
const snapshot = shallowRef<LibrarySnapshot>({ books: [], scanning: true });
const query = ref('');
const sort = computed(() => appearance.value.sort);
const themeOptions = computed(() => galleryThemes.map(value => ({
  value,
  label: t(`appearance.${value}`),
})));
const cardSizeOptions = computed(() => galleryCardSizes.map(value => ({
  value,
  label: t(`appearance.sizes.${value}`),
})));
const sortOptions = computed(() => [
  { value: 'title', label: t('library.sortTitle') },
  { value: 'author', label: t('library.sortAuthor') },
]);
const searchInput = ref<HTMLInputElement>();
const bookDialog = shallowRef<{ kind: 'details' | 'actions'; path: string }>();
const orderedPaths = ref<string[]>([]);
const books = computed(() => {
  const byPath = new Map(snapshot.value.books.map(book => [book.path, book]));
  const ordered = orderedPaths.value.flatMap(path => {
    const book = byPath.get(path);
    return book ? [book] : [];
  });
  return filterBooks(ordered, query.value);
});
const selectedBook = computed(() => {
  const path = bookDialog.value?.path;
  return path ? snapshot.value.books.find(book => book.path === path) : undefined;
});
const readingPositions = shallowReactive(new Map<string, ReadingPosition>());
const positionsLoadFailed = ref(false);
const indexing = computed(() => snapshot.value.indexing);
const indexingActive = computed(() => indexing.value
  && indexing.value.completed + indexing.value.failed < indexing.value.total);
const searchIncomplete = computed(() => indexing.value && indexing.value.completed < indexing.value.total);
let bookDialogTrigger: HTMLButtonElement | undefined;
let stopLibrary: (() => void) | undefined;
let stopReadingPositions: (() => void) | undefined;
let mounted = false;
let positionsRequest = 0;

async function loadReadingPositions(refreshPreferences = false): Promise<void> {
  const request = ++positionsRequest;
  try {
    const stored = await (refreshPreferences ? preferences.refresh() : preferences.readingStore.loadAll());
    if (!mounted || request !== positionsRequest) return;
    if (refreshPreferences) readingPositions.clear();
    // Keep saves that completed while the initial read was in flight.
    for (const [path, position] of stored) {
      if (!readingPositions.has(path)) readingPositions.set(path, position);
    }
    positionsLoadFailed.value = false;
  } catch {
    if (mounted && request === positionsRequest) positionsLoadFailed.value = true;
  }
}

function changeSort(value: string): void {
  if (isGallerySort(value)) void preferences.setSort(value);
}

function setBookVisibility(path: string, visible: boolean): void {
  service.setVisible(path, visible);
}

function retryMetadata(path: string): void {
  service.retryMetadata(path);
}

function sortBooks(): void {
  orderedPaths.value = filterBooks(snapshot.value.books, '', sort.value).map(book => book.path);
}

function reconcileOrder(current: readonly Book[]): void {
  const paths = new Set(current.map(book => book.path));
  const previous = new Set(orderedPaths.value);
  const retained = orderedPaths.value.filter(path => paths.has(path));
  const added = filterBooks(current.filter(book => !previous.has(book.path)), '', sort.value);
  if (retained.length !== orderedPaths.value.length || added.length) {
    orderedPaths.value = [...retained, ...added.map(book => book.path)];
  }
}

async function refresh(): Promise<void> {
  await Promise.all([service.scan(), positionsLoadFailed.value && loadReadingPositions()]);
  sortBooks();
}

watch(sort, sortBooks);

function clearSearch(): void {
  query.value = '';
  searchInput.value?.focus();
}

function openBookDialog(kind: 'details' | 'actions', path: string, trigger: HTMLButtonElement): void {
  bookDialogTrigger = trigger;
  bookDialog.value = { kind, path };
}

function openActionDetails(): void {
  if (bookDialog.value?.kind === 'actions') bookDialog.value = { kind: 'details', path: bookDialog.value.path };
}

function closeBookDialog(): void {
  bookDialog.value = undefined;
  const trigger = bookDialogTrigger;
  bookDialogTrigger = undefined;
  void nextTick(() => {
    if (trigger?.isConnected) trigger.focus();
    else searchInput.value?.focus();
  });
}

function gallerySettings(event: MouseEvent): void {
  openSettings(event.currentTarget as HTMLButtonElement);
}

defineExpose({ refreshPreferences: () => loadReadingPositions(true) });

watch(selectedBook, book => {
  if (bookDialog.value && !book) closeBookDialog();
});

onMounted(() => {
  mounted = true;
  stopLibrary = service.subscribe(value => {
    snapshot.value = value;
    reconcileOrder(value.books);
  });
  stopReadingPositions = preferences.subscribeReadingPositions((path, position) => {
    readingPositions.set(path, position);
  });
  void loadReadingPositions();
  void service.scan();
});

onUnmounted(() => {
  mounted = false;
  stopLibrary?.();
  stopReadingPositions?.();
});
</script>

<template>
  <section
    class="jbr-gallery"
    :class="$style.jbrGallery"
    :data-theme="appearance.theme"
    :data-card-size="appearance.cardSize"
    :aria-busy="snapshot.scanning"
  >
    <div :class="$style.page">
      <header :class="$style.heading">
        <div :class="$style.brand">
          <span :class="$style.logo"><Icon name="bookOpen" /></span>
          <div>
            <p :class="$style.eyebrow">Just Book Reader</p>
            <h1 :class="$style.title">{{ t('library.title') }}</h1>
          </div>
        </div>
        <div :class="$style.actions">
          <button :class="$style.control" type="button" @click="gallerySettings">
            <Icon name="settings" />{{ t('settings.title') }}
          </button>
          <div :class="[$style.field, $style.theme]">
            <span :class="$style.label">
              {{ t('appearance.theme') }}
              <span v-if="appearance.saving" role="status">· {{ t('appearance.saving') }}</span>
            </span>
            <SelectMenu
              :model-value="appearance.theme"
              :options="themeOptions"
              :label="t('appearance.theme')"
              icon="palette"
              :disabled="appearance.loading"
              @update:model-value="changeTheme"
            />
          </div>
          <button
            :class="$style.control"
            type="button"
            :disabled="snapshot.scanning"
            @click="refresh"
          >
            <Icon name="refresh" />
            {{ t('library.refresh') }}
          </button>
        </div>
      </header>
      <div :class="$style.toolbar">
        <div :class="$style.search">
          <label :class="$style.searchField">
            <Icon name="search" />
            <input
              ref="searchInput"
              v-model="query"
              type="search"
              :aria-label="t('library.search')"
              :placeholder="t('library.search')"
            />
          </label>
          <IconButton
            v-if="query"
            :class="$style.clearButton"
            icon="close"
            :label="t('library.clearSearch')"
            @click="clearSearch"
          />
        </div>
        <div :class="[$style.field, $style.cardSize]">
          <span :class="$style.label">{{ t('appearance.cardSize') }}</span>
          <SelectMenu
            :model-value="appearance.cardSize"
            :options="cardSizeOptions"
            :label="t('appearance.cardSize')"
            :disabled="appearance.loading"
            @update:model-value="changeCardSize"
          />
        </div>
        <div :class="[$style.field, $style.sort]">
          <span :class="$style.label">{{ t('library.sort') }}</span>
          <SelectMenu
            :model-value="sort"
            :options="sortOptions"
            :label="t('library.sort')"
            icon="sort"
            :disabled="appearance.loading"
            @update:model-value="changeSort"
          />
        </div>
      </div>
      <p
        v-if="appearance.error"
        :class="$style.error"
        role="alert"
      >{{ t(appearance.error === 'load' ? 'appearance.loadError' : 'appearance.saveError') }}</p>
      <p
        v-if="positionsLoadFailed && appearance.error !== 'load'"
        :class="$style.status"
        role="status"
      >{{ t('library.progressLoadError') }}</p>
      <p
        v-if="snapshot.scanning"
        :class="$style.status"
        role="status"
      >{{ t('library.scanning') }}</p>
      <p
        v-if="snapshot.error"
        :class="$style.error"
        role="alert"
      >{{ t('library.error') }}</p>
      <p
        v-if="snapshot.cacheError"
        :class="$style.error"
        role="alert"
      >{{ t('library.cacheError') }}</p>
      <p
        v-if="indexingActive"
        :class="$style.status"
        role="status"
      >
        {{ t('library.indexing', { done: (indexing?.completed ?? 0) + (indexing?.failed ?? 0), total: indexing?.total ?? 0 }) }}
        {{ t('library.searchIncomplete') }}
      </p>
      <p
        v-else-if="indexing?.failed"
        :class="$style.status"
        role="status"
      >{{ t('library.indexErrors', { count: indexing.failed }) }}</p>
      <div
        v-if="!snapshot.scanning && !snapshot.error && !snapshot.books.length"
        :class="$style.empty"
      >
        <Icon name="book" />
        <p>{{ t('library.empty') }}</p>
        <p :class="$style.caption">{{ t('library.emptyHint') }}</p>
      </div>
      <div
        v-else-if="!snapshot.scanning && snapshot.books.length && !books.length"
        :class="$style.empty"
        role="status"
      >
        <p>{{ t(searchIncomplete ? 'library.noResultsYet' : 'library.noResults') }}</p>
      </div>
      <ul
        v-if="books.length"
        :class="$style.grid"
        :aria-label="t('library.books')"
      >
        <li v-for="book in books" :key="book.path">
          <BookCard
            :book="book"
            :mobile="preferences.profile === 'mobile'"
            :progress="progressFor(book, readingPositions.get(book.path))"
            @visibility="setBookVisibility"
            @read="openBook(book)"
            @details="(path, trigger) => openBookDialog('details', path, trigger)"
            @actions="(path, trigger) => openBookDialog('actions', path, trigger)"
            @retry="retryMetadata"
          />
        </li>
      </ul>
    </div>
    <BookActions
      v-if="selectedBook && bookDialog?.kind === 'actions'"
      :title="selectedBook.title"
      @close="closeBookDialog"
      @details="openActionDetails"
    />
    <BookDetails
      v-else-if="selectedBook && bookDialog?.kind === 'details'"
      :key="selectedBook.path"
      :book="selectedBook"
      @close="closeBookDialog"
      @retry="retryMetadata"
    />
    <SettingsModal
      v-if="settingsOpen"
      :mobile="preferences.profile === 'mobile'"
      :preferences="appearance"
      @close="closeSettings"
      @reader-change="changeReaderSettings"
      @reader-step="stepReaderSetting"
      @theme-change="changeTheme"
      @language-change="changeLanguage"
      @card-size-change="changeCardSize"
    />
  </section>
</template>

<style module lang="scss">
@use './controls';

.jbrGallery {
  min-height: 100%;
  container: jbr-gallery / inline-size;
  --jbr-card-width: 180px;

  &[data-card-size='small'] {
    --jbr-card-width: 140px;
  }

  &[data-card-size='large'] {
    --jbr-card-width: 220px;
  }

  &[data-card-size='xlarge'] {
    --jbr-card-width: 280px;
  }

  &[data-card-size='huge'] {
    --jbr-card-width: 340px;
  }
}

.page {
  max-width: 1280px;
  margin: auto;
  padding: 40px;

  @media (max-width: 600px) {
    padding: 28px 20px;
  }
}

.heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 24px;
  margin-bottom: 30px;
}

.actions {
  display: flex;
  align-items: end;
  gap: 12px;
  max-width: 100%;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}

.label {
  color: var(--jbr-muted);
  font-size: 12px;
  font-weight: 500;
}

.theme {
  width: 190px;
}

.cardSize, .sort {
  flex: 0 1 190px;
}

.jbrGallery button.control {
  @include controls.control;
  flex: none;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 16px;
  margin-bottom: 28px;
}

.search {
  display: flex;
  align-items: center;
  flex: 1 1 260px;
  gap: 8px;
  min-width: 0;
}

.search button.clearButton {
  width: 44px;
  min-height: 44px;
}

.searchField {
  @include controls.field;
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 10px;
  min-height: 44px;
  padding: 0 13px;
  border: 1px solid var(--jbr-border);
  border-radius: 9px;
  color: var(--jbr-muted);
  background: var(--jbr-surface);

  > input[type='search'] {
    @include controls.searchInput;
    width: 100%;
    height: 42px;
    padding: 0;
  }
}

.status {
  margin: 0 0 24px;
  color: var(--jbr-muted);
}

.error {
  margin: 0 0 24px;
  padding: 14px 16px;
  border: 1px solid var(--jbr-border);
  border-radius: 9px;
  color: var(--jbr-text);
  background: var(--jbr-surface);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(var(--jbr-card-width), 100%), 1fr));
  gap: 24px 20px;
  list-style: none;
  padding: 0;
  margin: 0;

  > li {
    min-width: 0;
  }

  > li:nth-child(3n + 2) {
    --jbr-cover-background: linear-gradient(160deg, var(--jbr-surface), color-mix(in srgb, var(--jbr-muted) 25%, var(--jbr-surface)));
  }

  > li:nth-child(3n) {
    --jbr-cover-decoration-radius: 18%;
    --jbr-cover-decoration-transform: rotate(30deg);
  }
}

.brand {
  display: flex;
  align-items: center;
  gap: 18px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.logo {
  display: grid;
  place-items: center;
  flex: none;
  width: 54px;
  height: 54px;
  border-radius: var(--jbr-card-radius, 17px);
  border: 1px solid color-mix(in srgb, var(--jbr-accent) 20%, var(--jbr-border));
  background: color-mix(in srgb, var(--jbr-accent) 10%, var(--jbr-background));
  color: var(--jbr-accent);

  > svg {
    width: 26px;
    height: 26px;
  }
}

.eyebrow {
  margin: 0 0 6px;
  font-size: 10px;
  font-weight: 600;
  color: var(--jbr-muted);
  text-transform: uppercase;
  letter-spacing: .16em;
}

.title {
  margin: 0;
  font-size: 30px;
  letter-spacing: -.04em;
  font-weight: 600;
  line-height: 1.2;
  color: var(--jbr-text);
}

.empty {
  padding: 48px 20px;
  text-align: center;
  border: 1px dashed var(--jbr-border);
  border-radius: 12px;
  background: var(--jbr-surface);

  > svg {
    width: 32px;
    height: 32px;
    margin: 0 auto 16px;
    color: var(--jbr-muted);
  }

  p {
    margin: 0;
  }

  .caption {
    margin-top: 8px;
    color: var(--jbr-muted);
  }
}

@container jbr-gallery (max-width: 540px) {
  .grid {
    --jbr-card-width: 130px;
    gap: 18px 13px;
  }

  .jbrGallery[data-card-size='small'] .grid {
    --jbr-card-width: 110px;
  }

  .jbrGallery[data-card-size='large'] .grid {
    --jbr-card-width: 170px;
  }

  .jbrGallery[data-card-size='xlarge'] .grid {
    --jbr-card-width: 220px;
  }

  .jbrGallery[data-card-size='huge'] .grid {
    --jbr-card-width: 280px;
  }
}

@media (max-width: 600px) {
  .actions {
    width: 100%;
  }

  .theme {
    flex: 1;
    width: auto;
  }

  .cardSize, .sort {
    flex: 1 1 190px;
  }
}
</style>
