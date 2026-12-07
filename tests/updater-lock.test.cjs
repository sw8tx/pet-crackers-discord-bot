'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { BotUpdater } = require('../updater.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-updater-lock-'));
  const dataDir = path.join(root, 'data');
  const lockDirectory = path.join(root, 'runtime');
  const updaters = [];
  await fs.mkdir(dataDir, { mode: 0o700 });
  t.after(async () => {
    for (const updater of updaters) await updater.releaseLock();
    await fs.rm(root, { recursive: true, force: true });
  });
  return {
    root, dataDir, lockDirectory,
    make(options = {}) {
      const updater = new BotUpdater({ dataDir, ...options });
      updaters.push(updater);
      return updater;
    },
  };
}

test('the legacy persistent lock remains authoritative even when its PID is reused', async t => {
  const f = await fixture(t);
  // A prior container's persisted PID can identify an unrelated live process in
  // the new namespace. The old format cannot safely prove that owner dead.
  const previous = JSON.stringify({ pid: process.pid, startedAt: '2020-01-01T00:00:00.000Z', nonce: 'prior-container-lock' });
  const filename = path.join(f.dataDir, 'updater.lock');
  await fs.writeFile(filename, previous);
  await assert.rejects(f.make().acquireLock(), { code: 'ALREADY_RUNNING' });
  assert.equal(await fs.readFile(filename, 'utf8'), previous);
});

test('an explicit ephemeral lock directory avoids persistent PID reuse without deleting the old lock or data', async t => {
  const f = await fixture(t);
  const previous = JSON.stringify({ pid: process.pid, startedAt: '2020-01-01T00:00:00.000Z', nonce: 'prior-container-lock' });
  const oldLock = path.join(f.dataDir, 'updater.lock');
  const featurePath = path.join(f.dataDir, 'server-layout.json');
  await fs.writeFile(oldLock, previous);
  await fs.writeFile(featurePath, '{"schema":1,"marker":"saved-binding"}');
  const updater = f.make({ lockDirectory: f.lockDirectory });

  await updater.acquireLock();

  const filename = path.join(f.lockDirectory, 'updater.lock');
  const current = JSON.parse(await fs.readFile(filename, 'utf8'));
  assert.equal(current.pid, process.pid);
  assert.equal(current.nonce, updater.lockNonce);
  assert.equal(await fs.readFile(oldLock, 'utf8'), previous);
  assert.equal(await fs.readFile(featurePath, 'utf8'), '{"schema":1,"marker":"saved-binding"}');
  assert.equal(updater.dataDir, f.dataDir, 'Runtime locking must not relocate feature data.');
  if (process.platform !== 'win32') assert.equal((await fs.stat(f.lockDirectory)).mode & 0o777, 0o700);

  await assert.rejects(f.make({ lockDirectory: f.lockDirectory }).acquireLock(), { code: 'ALREADY_RUNNING' });
  await updater.releaseLock();
  assert.equal(await fs.stat(filename).catch(() => null), null);
  assert.equal(await fs.readFile(oldLock, 'utf8'), previous);
  const restarted = f.make({ lockDirectory: f.lockDirectory });
  await restarted.acquireLock();
  assert.equal(restarted.hasLock, true);
});

test('the explicit lock is released only when both the PID and nonce still belong to this updater', async t => {
  for (const difference of ['pid', 'nonce']) {
    const f = await fixture(t);
    const updater = f.make({ lockDirectory: f.lockDirectory });
    await updater.acquireLock();
    const filename = path.join(f.lockDirectory, 'updater.lock');
    const replacement = JSON.parse(await fs.readFile(filename, 'utf8'));
    if (difference === 'pid') replacement.pid = process.pid + 1;
    else replacement.nonce = 'another-owner';
    const source = JSON.stringify(replacement);
    await fs.writeFile(filename, source);
    await updater.releaseLock();
    assert.equal(await fs.readFile(filename, 'utf8'), source);
  }
});

test('invalid explicit lock directory configuration fails with a fixed code before creating files', async t => {
  const f = await fixture(t);
  for (const lockDirectory of [null, false, 1, {}, '', ' ', '.', '../runtime', 'relative/runtime', '/run/\u0000bad', path.parse(f.root).root]) {
    assert.throws(() => f.make({ lockDirectory }), { code: 'LOCK_DIRECTORY_INVALID' });
  }
  assert.deepEqual(await fs.readdir(f.dataDir), []);
});

test('an unavailable or symlinked explicit lock directory does not fall back to the data directory', async t => {
  const f = await fixture(t);
  const filename = path.join(f.root, 'not-a-directory');
  await fs.writeFile(filename, 'not a directory');
  await assert.rejects(f.make({ lockDirectory: filename }).acquireLock(), { code: 'LOCK_DIRECTORY_UNAVAILABLE' });
  const target = path.join(f.root, 'other-runtime');
  await fs.mkdir(target);
  await fs.symlink(target, f.lockDirectory, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.make({ lockDirectory: f.lockDirectory }).acquireLock(), { code: 'LOCK_DIRECTORY_INVALID' });
  assert.equal(await fs.stat(path.join(f.dataDir, 'updater.lock')).catch(() => null), null);
  assert.deepEqual(await fs.readdir(target), []);
});

test('PET_CRACKERS_LOCK_DIR configures only the explicit runtime lock and an option takes precedence', async t => {
  const f = await fixture(t);
  const alternate = path.join(f.root, 'alternate-runtime');
  const script = [
    "const assert = require('node:assert/strict');",
    "const path = require('node:path');",
    "const fs = require('node:fs/promises');",
    `const { BotUpdater } = require(${JSON.stringify(path.join(__dirname, '..', 'updater.cjs'))});`,
    '(async () => {',
    '  const updater = new BotUpdater({ dataDir: process.env.TEST_DATA_DIR });',
    '  await updater.acquireLock();',
    "  assert.ok(await fs.stat(path.join(process.env.PET_CRACKERS_LOCK_DIR, 'updater.lock')));",
    "  assert.equal(await fs.stat(path.join(process.env.TEST_DATA_DIR, 'updater.lock')).catch(() => null), null);",
    '  await updater.releaseLock();',
    '  const explicit = new BotUpdater({ dataDir: process.env.TEST_DATA_DIR, lockDirectory: process.env.TEST_OPTION_DIR });',
    '  await explicit.acquireLock();',
    "  assert.ok(await fs.stat(path.join(process.env.TEST_OPTION_DIR, 'updater.lock')));",
    '  await explicit.releaseLock();',
    "})().catch(error => { console.error(error.code || 'TEST_FAILED'); process.exitCode = 1; });",
  ].join('\n');
  const child = spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, PET_CRACKERS_LOCK_DIR: f.lockDirectory, TEST_DATA_DIR: f.dataDir, TEST_OPTION_DIR: alternate },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(child.status, 0, child.stderr);
});

test('invalid CLI lock configuration exposes only its fixed error code', async t => {
  const f = await fixture(t);
  const child = spawnSync(process.execPath, [path.join(__dirname, '..', 'updater.cjs')], {
    env: { ...process.env, PET_CRACKERS_DATA_DIR: f.dataDir, PET_CRACKERS_LOCK_DIR: 'private-invalid-runtime-path' },
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(child.status, 1);
  assert.equal(child.stdout, '');
  assert.equal(child.stderr.trim(), '[Pet Crackers] Start fehlgeschlagen: LOCK_DIRECTORY_INVALID');
  assert.deepEqual(await fs.readdir(f.dataDir), []);
});
