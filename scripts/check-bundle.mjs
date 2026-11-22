import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';

const pluginDirectory = 'dist/plugin';
assert.deepEqual((await readdir(pluginDirectory)).sort(), ['main.js', 'manifest.json', 'styles.css']);
const notices = await readFile('THIRD-PARTY-NOTICES.md', 'utf8');
const plugin = await readFile(path.join(pluginDirectory, 'main.js'), 'utf8');
assert.ok(plugin.startsWith(`/*!\n${notices.replaceAll('*/', '* /')}\n*/\n`));
const manifest = JSON.parse(await readFile(path.join(pluginDirectory, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
assert.equal(manifest.version, pkg.version);
assert.equal(lock.packages[''].version, pkg.version);
assert.equal(pkg.dependencies.epubjs, '0.3.93');
assert.equal(pkg.overrides['@xmldom/xmldom'], '0.8.15');
assert.equal(lock.packages['node_modules/epubjs']?.version, pkg.dependencies.epubjs);
assert.equal(lock.packages['node_modules/@xmldom/xmldom']?.version, pkg.overrides['@xmldom/xmldom']);
for (const [name, record] of Object.entries(lock.packages)) {
  if (name.endsWith('/@xmldom/xmldom')) assert.equal(record.version, '0.8.15');
}

const module = { exports: {} };
const externalModules = new Set();
const host = {
  module, exports: module.exports,
  require(name) {
    assert.equal(name, 'obsidian', 'Only Obsidian may be external in the plugin');
    externalModules.add(name);
    return { Plugin: class {}, ItemView: class {}, Notice: class {}, Platform: { isMobile: false } };
  },
  console, URL, Blob, TextDecoder, TextEncoder, AbortController, DOMException,
  setTimeout, clearTimeout, queueMicrotask,
  fetch() {
    throw new Error('Unexpected network access');
  },
};
vm.runInNewContext(plugin, host, { timeout: 5_000 });
assert.equal(typeof host.module.exports, 'function');
assert.deepEqual([...externalModules], ['obsidian']);
console.log('PASS: offline plugin bundle, package files, licenses and pinned reader dependencies.');
