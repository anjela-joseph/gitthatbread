'use strict';
// The browser code has no bundler to catch a broken path, and the React Bits / Vanta islands deliberately
// fall back to plain DOM when their files fail to load, so a missing file would go unnoticed. Check on disk.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const pub = path.join(__dirname, '..', 'public');
const jsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? jsFiles(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);

test('every relative import in public/js resolves to a file (vendor bundles included)', () => {
  const missing = [];
  for (const file of jsFiles(path.join(pub, 'js'))) {
    const src = fs.readFileSync(file, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, ''); // skip examples in comments
    for (const [, spec] of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      if (!fs.existsSync(path.resolve(path.dirname(file), spec))) missing.push(`${path.relative(pub, file)} -> ${spec}`);
    }
  }
  assert.deepStrictEqual(missing, []);
});

test('every file the service worker precaches exists', () => {
  const sw = fs.readFileSync(path.join(pub, 'sw.js'), 'utf8');
  const shell = JSON.parse(sw.match(/const SHELL = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"').replace(/,\s*\]/, ']'));
  const missing = shell.filter((u) => u !== '/' && !fs.existsSync(path.join(pub, u)));
  assert.deepStrictEqual(missing, []);
});
