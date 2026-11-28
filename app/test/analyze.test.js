'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { shouldSkip, rankFiles, codeCandidates, topFolders, analyzeRepo, templateQuestions, validCitation } = require('../src/analyze');
const { openDb } = require('../src/db');
const { GhError } = require('../src/github');

test('skip rules', () => {
  for (const p of ['node_modules/x/index.js', 'a/vendor/b.go', 'dist/app.js', 'build/x.js', 'package-lock.json', 'yarn.lock', 'Cargo.lock',
    'a.min.js', 'a.js.map', 'logo.png', 'font.woff2', 'x/__pycache__/m.py', 'api.pb.go', 'schema_generated.ts', '.git/hooks/x.sh', 'venv/lib/x.py', 'debug.log', 'target/classes/A.class']) {
    assert.ok(shouldSkip(p), p);
  }
  for (const p of ['src/index.js', 'routes/events.js', 'app.py', 'db/schema.sql']) assert.ok(!shouldSkip(p), p);
});

test('ranking prefers entry points and core dirs over tests and tiny files', () => {
  const r = rankFiles([
    { path: 'test/app.test.js', size: 9000, sha: 'a' },
    { path: 'utils/tiny.js', size: 100, sha: 'b' },
    { path: 'src/routes/users.js', size: 4000, sha: 'c' },
    { path: 'server.js', size: 3000, sha: 'd' },
    { path: 'docs/misc/helper.js', size: 3000, sha: 'e' },
  ]);
  assert.deepStrictEqual(r.slice(0, 2).map((x) => x.path).sort(), ['server.js', 'src/routes/users.js']);
  const last2 = r.slice(-2).map((x) => x.path);
  assert.ok(last2.includes('test/app.test.js') && last2.includes('utils/tiny.js'));
});

function fakeGithub(tree, { blobText = 'function a() {\n  return 1;\n}\n'.repeat(5) } = {}) {
  return () => ({
    repo: async () => ({ default_branch: 'main' }),
    commit: async () => ({ sha: 'a'.repeat(40) }),
    tree: async () => ({ tree, truncated: false }),
    blob: async () => ({ encoding: 'base64', content: Buffer.from(blobText).toString('base64') }),
    readme: async () => null,
  });
}
const blob = (p, size = 800) => ({ type: 'blob', path: p, size, sha: 'b'.repeat(40) });

test('analyze: needsFolder when >15 code files across >1 top-level folders', async () => {
  const tree = [];
  for (let i = 0; i < 10; i++) tree.push(blob(`client/src/c${i}.js`));
  for (let i = 0; i < 10; i++) tree.push(blob(`server/s${i}.js`));
  const db = openDb(':memory:');
  const out = await analyzeRepo({ url: 'o/r', db, github: fakeGithub(tree), llm: null, llmAvailable: () => false });
  assert.strictEqual(out.needsFolder, true);
  assert.deepStrictEqual(out.folders.map((f) => f.path).sort(), ['client', 'server']);
  assert.strictEqual(out.sha, 'a'.repeat(40));
  const ok = await analyzeRepo({ url: 'o/r', folder: 'server', db, github: fakeGithub(tree), llm: null, llmAvailable: () => false });
  assert.strictEqual(ok.questions.length, 6);
  assert.strictEqual(ok.questions[0].text, 'Walk me through your project.');
  assert.ok(ok.files.length <= 15 && ok.files.every((f) => f.path.startsWith('server/')));
  for (const q of ok.questions) assert.ok(validCitation(ok, q), q.id);
  assert.strictEqual(ok.questions[1].explanation, null);
  assert.strictEqual(db.prepare('SELECT key FROM repo_cache').all().length, 1);
});

test('analyze: accurate error codes and helpers', async () => {
  const db = openDb(':memory:');
  const run = (url, tree) => analyzeRepo({ url, db, github: fakeGithub(tree), llm: null, llmAvailable: () => false });
  await assert.rejects(run('https://example.com/a/b', []), (e) => e instanceof GhError && e.code === 'bad_url');
  await assert.rejects(run('o/r', []), (e) => e.code === 'empty_repo');
  await assert.rejects(run('o/r', [blob('logo.png'), blob('README.md')]), (e) => e.code === 'no_code');
  assert.deepStrictEqual(codeCandidates([blob('a.js'), blob('node_modules/x.js')]).map((x) => x.path), ['a.js']);
  assert.deepStrictEqual(topFolders([blob('a/x.js'), blob('a/y.js'), blob('b/z.js'), blob('root.js')]), [{ path: 'a', codeFiles: 2 }, { path: 'b', codeFiles: 1 }]);
  assert.strictEqual(templateQuestions([{ path: 'x.js', lines: ['a', 'b'] }]).length, 6);
});
