import { readEpubMetadata } from '../src/infrastructure/epub/metadata';
import { createApp, h, ref, shallowRef } from 'vue';
import GalleryApp from '../src/ui/GalleryApp.vue';
import { createLocalization, resolveLocale } from '../src/i18n';
import './styles.scss';
import { LibraryService } from '../src/app/library-service';
import { BrowserVault } from './browser-vault';
import { createBrowserCacheStorage } from './cache';
import { PersistentLibraryCache } from '../src/infrastructure/cache/library-cache';
import { LibraryWorkBudget } from '../src/app/library-work-budget';
import { PreferencesService } from '../src/app/preferences-service';
import { createBrowserPreferencesStorage } from './preferences';
import { ReaderService } from '../src/app/reader-service';
import { ReaderEngine } from '../src/infrastructure/epub/reader-engine';

const localization = createLocalization('ru');
const { locale, t } = localization.global;
const vault = new BrowserVault();
const cache = new PersistentLibraryCache(createBrowserCacheStorage());
const budget = new LibraryWorkBudget();
const preferences = new PreferencesService(createBrowserPreferencesStorage(),
  new URLSearchParams(window.location.search).get('device') === 'mobile' ? 'mobile' : 'desktop');
void preferences.load();
const service = shallowRef<LibraryService | null>(new LibraryService(vault, readEpubMetadata, cache, budget));
const upload = ref<HTMLInputElement>();
const gallery = shallowRef<InstanceType<typeof GalleryApp>>();
const reader = new ReaderService(vault, preferences.readingStore, ReaderEngine.open, budget);
let viewId = 0;

async function toggleView(): Promise<void> {
  const closingService = service.value;
  if (closingService) {
    if (await gallery.value?.flushReader() === false) return;
    if (service.value !== closingService) return;
    closingService.destroy();
    service.value = null;
  } else {
    service.value = new LibraryService(vault, readEpubMetadata, cache, budget);
    viewId++;
  }
}

const app = createApp({
  setup() {
    return () => h('div', { class: 'dev-shell' }, [
      h('div', { class: 'dev-toolbar' }, [
        h('span', t('development.title')),
        h('button', { onClick: () => upload.value?.click() }, t('development.chooseFiles')),
        h('input', {
          ref: upload, type: 'file', accept: '.epub', multiple: true, hidden: true,
          'aria-label': t('development.chooseFiles'),
          onChange: (event: Event) => {
            const input = event.target as HTMLInputElement;
            vault.add(Array.from(input.files || []));
            input.value = '';
          },
        }),
        h('button', { onClick: () => vault.clear() }, t('development.clearFiles')),
        h('label', [
          `${t('development.language')} `,
          h('select', {
            value: locale.value,
            onChange: (event: Event) => {
              locale.value = resolveLocale((event.target as HTMLSelectElement).value);
            },
          }, [h('option', { value: 'ru' }, 'Русский'), h('option', { value: 'en' }, 'English')]),
        ]),
        h('button', { onClick: toggleView },
          t(service.value ? 'development.closeView' : 'development.openView')),
      ]),
      service.value ? h(GalleryApp, { key: viewId, ref: gallery, service: service.value, preferences, reader }) : null,
    ]);
  },
});
app.use(localization);
app.mount('#app');

let disposed = false;

function dispose(): void {
  if (disposed) return;
  disposed = true;
  window.removeEventListener('pagehide', dispose);
  const saving = gallery.value?.flushReader();
  app.unmount();
  service.value?.destroy();
  void cache.flush();
  void Promise.resolve(saving).finally(() => preferences.flush()).finally(() => preferences.dispose());
}

window.addEventListener('pagehide', dispose, { once: true });
if (import.meta.hot) import.meta.hot.dispose(dispose);
