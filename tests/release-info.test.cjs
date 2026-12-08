'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readReleaseVersion } = require('../bot/release-info.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-release-info-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, filename: path.join(dir, 'release-info.json') };
}

test('release metadata returns only its exact validated immutable build ID', t => {
  const { filename } = fixture(t);
  for (const version of ['2026.12.08.6', 'preview-1_test.2', 'a'.repeat(64)]) {
    fs.writeFileSync(filename, JSON.stringify({ schema: 1, version }));
    assert.equal(readReleaseVersion(filename), version);
  }
});

test('missing, corrupt, foreign-schema, oversized and unknown-field metadata stays unavailable without raw errors', t => {
  const { dir, filename } = fixture(t);
  assert.equal(readReleaseVersion(filename), null);
  assert.equal(readReleaseVersion(dir), null);
  for (const value of ['{PRIVATE_BROKEN_DATA', 'null', '[]', '{}',
    JSON.stringify({ schema: 2, version: '2026.12.08.6' }),
    JSON.stringify({ schema: 1, version: null }),
    JSON.stringify({ schema: 1, version: '../PRIVATE_VERSION' }),
    JSON.stringify({ schema: 1, version: 'a'.repeat(65) }),
    JSON.stringify({ schema: 1, version: '2026.12.08.6', privateValue: 'PRIVATE_EXTRA_FIELD' }),
    JSON.stringify({ schema: 1, version: '2026.12.08.6' }) + ' '.repeat(1025),
    Buffer.from([0x7b, 0xff, 0x7d])]) {
    fs.writeFileSync(filename, value);
    assert.equal(readReleaseVersion(filename), null);
  }
  for (const value of [null, {}, 4, '']) assert.equal(readReleaseVersion(value), null);
});

test('the default identity belongs to the running code directory, independent of cwd and launcher environment', t => {
  const { dir, filename } = fixture(t);
  const loader = path.join(dir, 'release-info.cjs');
  fs.copyFileSync(path.resolve(__dirname, '../bot/release-info.cjs'), loader);
  fs.writeFileSync(filename, JSON.stringify({ schema: 1, version: '2026.12.08.running-child' }));
  const result = execFileSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(require(process.argv[1]).readReleaseVersion()))', loader], {
    cwd: os.tmpdir(), encoding: 'utf8', env: { ...process.env,
      DISCORD_BOT_TOKEN: 'PRIVATE_SYNTHETIC_TOKEN', npm_package_version: 'PRIVATE_WRONG_VERSION' },
  });
  assert.equal(JSON.parse(result), '2026.12.08.running-child');
  assert.doesNotMatch(result, /PRIVATE/);
});

test('metadata reads are bounded and a file changed while open cannot supply a version', t => {
  const { filename } = fixture(t);
  fs.writeFileSync(filename, JSON.stringify({ schema: 1, version: '2026.12.08.before' }));
  const originalRead = fs.readSync;
  let changed = false;
  fs.readSync = (...args) => {
    assert.ok(args[3] <= 1025);
    const bytes = originalRead(...args);
    if (!changed) {
      changed = true;
      fs.appendFileSync(filename, ' ');
    }
    return bytes;
  };
  try { assert.equal(readReleaseVersion(filename), null); }
  finally { fs.readSync = originalRead; }
  assert.equal(changed, true);
  fs.writeFileSync(filename, Buffer.alloc(1025));
  fs.readSync = () => assert.fail('Oversized metadata must be rejected before reading.');
  try { assert.equal(readReleaseVersion(filename), null); }
  finally { fs.readSync = originalRead; }
});

test('symlinked metadata cannot substitute an identity from outside the version directory', t => {
  const { dir, filename } = fixture(t);
  const outside = path.join(dir, 'other.json');
  fs.writeFileSync(outside, JSON.stringify({ schema: 1, version: '2026.12.08.other' }));
  try { fs.symlinkSync(outside, filename, 'file'); }
  catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'ENOTSUP'].includes(error.code)) {
      t.skip('File symlinks are unavailable on this Windows runner.'); return;
    }
    throw error;
  }
  assert.equal(readReleaseVersion(filename), null);
});
