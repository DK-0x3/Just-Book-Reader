import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Script } from 'node:vm';
import ts from 'typescript';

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

new Script(plugin);
const source = ts.createSourceFile('main.js', plugin, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
const externalModules = new Set();

function inspect(node) {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
    const [name] = node.arguments;
    assert.ok(name && ts.isStringLiteral(name), 'Unexpected dynamic dependency');
    externalModules.add(name.text);
  }
  ts.forEachChild(node, inspect);
}

inspect(source);
assert.deepEqual([...externalModules], ['obsidian']);
console.log('PASS: plugin syntax, external dependencies, package files, licenses and pinned reader dependencies.');
