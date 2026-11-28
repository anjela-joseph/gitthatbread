'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseRepoUrl } = require('../src/github');

test('parses good GitHub URLs', () => {
  const ok = [
    ['https://github.com/octocat/hello-world', 'octocat', 'hello-world'],
    ['https://github.com/octocat/hello-world.git', 'octocat', 'hello-world'],
    ['http://www.github.com/octocat/Hello_World.js/tree/main/src', 'octocat', 'Hello_World.js'],
    ['github.com/octocat/hello-world/', 'octocat', 'hello-world'],
    ['octocat/hello-world', 'octocat', 'hello-world'],
    ['  https://github.com/a/b?tab=readme#x ', 'a', 'b'],
  ];
  for (const [input, owner, repo] of ok) assert.deepStrictEqual(parseRepoUrl(input), { owner, repo }, input);
});

test('rejects bad and malicious URLs', () => {
  const bad = [
    '', null, undefined, 42, 'https://github.com/onlyowner', 'https://gitlab.com/a/b', 'https://evil.com/github.com/a/b',
    'https://github.com.evil.com/a/b', 'https://user:pw@github.com/a/b', 'https://github.com/a/..', 'a/..', '../etc/passwd',
    'https://github.com/a/b/../../../etc/passwd', 'https://github.com/../a', 'file:///etc/passwd', 'javascript:alert(1)',
    'https://github.com/a%2fb/c', 'https://github.com/-bad-/repo', 'a/b/c', 'https://github.com:8080/a/b',
    'https://github.com/' + 'a'.repeat(40) + '/b', 'https://github.com/a/b c',
  ];
  for (const input of bad) assert.strictEqual(parseRepoUrl(input), null, String(input));
});
