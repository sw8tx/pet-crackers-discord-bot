'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { BotUpdater, sha256, POINTER_URL } = require('../updater.cjs');

function bundle(number) {
  const version = 'retention.' + number;
  const pkg = { name: 'retention-test', version: '1.0.0', private: true, dependencies: {} };
  const files = [
    { path: 'index.cjs', content: "'use strict';\n// " + version + '\n' },
    { path: 'package.json', content: JSON.stringify(pkg) },
    { path: 'package-lock.json', content: JSON.stringify({ lockfileVersion: 3, packages: { '': pkg } }) },
    { path: 'lib/helper.cjs', content: 'module.exports = true;\n' },
  ].map(file => ({ ...file, sha256: sha256(Buffer.from(file.content)) }));
  const bytes = Buffer.from(JSON.stringify({ schema: 1, version, entryPoint: 'index.cjs', files }));
  return { bytes, pointer: { schema: 1, version, bundlePath: 'releases/' + version + '.json', sha256: sha256(bytes), bytes: bytes.length } };
}
async function exists(filename) { return Boolean(await fs.lstat(filename).catch(() => null)); }
async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-retention-'));
  const dataDir = path.join(root, 'data');
  const bootstrapPath = path.join(root, 'bootstrap.json');
  const first = bundle(1);
  await fs.writeFile(bootstrapPath, first.bytes);
  await fs.mkdir(path.join(dataDir, 'secrets'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'bug-reports', 'records'), { recursive: true });
  const privateFiles = [
    [path.join(dataDir, 'secrets', 'discord-token.dpapi'), 'encrypted-token-marker'],
    [path.join(dataDir, 'server-layout.json'), '{"private":"layout-binding"}'],
    [path.join(dataDir, 'bug-reports', 'records', 'report.json'), '{"private":"report-with-attachment"}'],
  ];
  for (const [filename, value] of privateFiles) await fs.writeFile(filename, value);
  const state = { remote: bundle(2), logs: [], children: [], failNext: false };
  const settings = {
    dataDir, bootstrapPath, token: 'retention-test-secret', retainVersions: 3,
    readyTimeoutMs: 100, stopTimeoutMs: 5, crashBaseMs: 60000,
    logger: message => state.logs.push(message),
    fetchImpl: async url => new Response(url === POINTER_URL ? JSON.stringify(state.remote.pointer) : state.remote.bytes),
    install: async directory => {
      await fs.mkdir(path.join(directory, 'node_modules', 'fixture'), { recursive: true });
      await fs.writeFile(path.join(directory, 'node_modules', 'fixture', 'index.js'), 'module.exports = {};\n');
    },
    forkImpl: () => {
      const child = new EventEmitter();
      child.pid = 800000 + state.children.length;
      child.connected = true;
      child.send = (_message, callback) => { callback?.(); if (!child.ignoreStop) setImmediate(() => child.emit('close', 0)); return true; };
      child.kill = () => { if (!child.ignoreStop) setImmediate(() => child.emit('close', 0)); return !child.ignoreStop; };
      state.children.push(child);
      if (state.failNext) { state.failNext = false; setImmediate(() => child.emit('close', 1)); }
      else setImmediate(() => child.emit('message', { type: 'bot-ready' }));
      return child;
    },
    ...options,
  };
  const updater = new BotUpdater(settings);
  const runners = [updater];
  t.after(async () => {
    for (const runner of runners) {
      if (runner.record?.child.ignoreStop) { runner.record.child.ignoreStop = false; runner.record.child.emit('close', 0); }
      await runner.stop();
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  await updater.start({ watch: false });
  return { root, dataDir, first, state, updater, settings, runners, privateFiles };
}
function directory(f, release) { return path.join(f.dataDir, 'versions', release.pointer.sha256); }
async function update(f, number) {
  const release = bundle(number);
  f.state.remote = release;
  assert.equal((await f.updater.checkForUpdate()).status, 'updated');
  return release;
}
async function seed(f, number) {
  const release = bundle(number);
  await f.updater.stageBundle(release.bytes);
  return release;
}

test('opt-in retains three caches across releases, protects current/previous and leaves private data untouched', async t => {
  const f = await fixture(t);
  const releases = [f.first];
  for (const number of [2, 3, 4, 5]) {
    const before = f.updater.record;
    releases.push(await update(f, number));
    assert.equal(before.exited, true, 'Pruning follows an observed handover close.');
    const names = await fs.readdir(path.join(f.dataDir, 'versions'));
    assert.equal(names.length, Math.min(number, 3));
    assert.ok(names.includes(releases.at(-1).pointer.sha256));
    assert.ok(names.includes(releases.at(-2).pointer.sha256));
    const current = JSON.parse(await fs.readFile(path.join(f.dataDir, 'current.json'), 'utf8'));
    assert.equal(current.previousSha256, releases.at(-2).pointer.sha256);
  }
  assert.equal(await exists(directory(f, releases[0])), false);
  assert.equal(await exists(directory(f, releases[1])), false);
  for (const [filename, value] of f.privateFiles) assert.equal(await fs.readFile(filename, 'utf8'), value);
  assert.ok(f.state.logs.every(message => !message.includes(f.dataDir) && !message.includes('retention-test-secret')));
});

test('default disabled, explicit zero and invalid settings never authorize cache cleanup', async t => {
  const original = process.env.PET_CRACKERS_RETAIN_VERSIONS;
  delete process.env.PET_CRACKERS_RETAIN_VERSIONS;
  t.after(() => { if (original === undefined) delete process.env.PET_CRACKERS_RETAIN_VERSIONS; else process.env.PET_CRACKERS_RETAIN_VERSIONS = original; });
  const f = await fixture(t, { retainVersions: undefined });
  for (const number of [2, 3, 4]) await update(f, number);
  assert.equal((await fs.readdir(path.join(f.dataDir, 'versions'))).length, 4);
  const installed = JSON.parse(await fs.readFile(path.join(directory(f, f.first), 'installed.json'), 'utf8'));
  assert.equal(installed.cacheSha256, undefined);
  const current = JSON.parse(await fs.readFile(path.join(f.dataDir, 'current.json'), 'utf8'));
  assert.equal(current.previousSha256, undefined, 'Default Windows pointer shape stays unchanged.');
  for (const setting of [0, '0', '', '1', 1, '-1', '03', '11', 100, ' 3 ', '3.0', true, null, [], {}, 'private-invalid-value']) {
    const messages = [];
    const runner = new BotUpdater({ retainVersions: setting, logger: message => messages.push(message) });
    assert.equal(runner.retainVersions, 0, String(setting));
    assert.ok(messages.every(message => !message.includes('private-invalid-value')));
  }
  for (const setting of [2, '3', 10]) assert.equal(new BotUpdater({ retainVersions: setting }).retainVersions, Number(setting));
  process.env.PET_CRACKERS_RETAIN_VERSIONS = '3';
  assert.equal(new BotUpdater().retainVersions, 3);
});

test('restart preserves the previous confirmed hash; startup alone never prunes', async t => {
  const f = await fixture(t, { retainVersions: 2 });
  const second = await update(f, 2);
  const spare = await seed(f, 30);
  await f.updater.stop();
  const restarted = new BotUpdater(f.settings);
  f.runners.push(restarted);
  await restarted.start({ watch: false });
  assert.equal(restarted.previousHash, f.first.pointer.sha256);
  assert.equal((await fs.readdir(path.join(f.dataDir, 'versions'))).length, 3);
  assert.equal(JSON.parse(await fs.readFile(path.join(f.dataDir, 'current.json'), 'utf8')).previousSha256, f.first.pointer.sha256);
  f.updater = restarted;
  const third = await update(f, 3);
  assert.equal(await exists(directory(f, f.first)), false);
  assert.equal(await exists(directory(f, spare)), false);
  assert.ok(await exists(directory(f, second)));
  assert.ok(await exists(directory(f, third)));
});

test('failed startup and a failed current commit leave all caches intact', async t => {
  for (const failure of ['ready', 'commit']) await t.test(failure, async sub => {
    const f = await fixture(sub, { retainVersions: 2 });
    const spare = await seed(f, 30);
    if (failure === 'ready') f.state.failNext = true;
    else {
      const original = f.updater.writeCurrent;
      f.updater.writeCurrent = value => value.version === 'retention.2' ? Promise.reject(new Error('private-disk-error')) : original(value);
    }
    assert.equal((await f.updater.checkForUpdate()).status, 'rolled-back');
    for (const release of [f.first, spare, f.state.remote]) assert.ok(await exists(directory(f, release)));
    assert.equal(f.updater.current.sha256, f.first.pointer.sha256);
    assert.equal(f.updater.status.state, 'online');
    assert.ok(f.state.logs.every(message => !message.includes('private-disk-error')));
  });
});

test('an unconfirmed previous process prevents every deletion and replacement', async t => {
  const f = await fixture(t, { retainVersions: 2 });
  const spare = await seed(f, 30);
  f.updater.record.child.ignoreStop = true;
  assert.equal((await f.updater.checkForUpdate()).status, 'waiting-for-stop');
  assert.equal(f.state.children.length, 1);
  for (const release of [f.first, spare, f.state.remote]) assert.ok(await exists(directory(f, release)));
});

test('old, modified, unknown and symlink caches are excluded; staging remains untouched', async t => {
  const f = await fixture(t, { retainVersions: 2 });
  const legacy = await seed(f, 10);
  const markerPath = path.join(directory(f, legacy), 'installed.json');
  const marker = JSON.parse(await fs.readFile(markerPath, 'utf8'));
  delete marker.cacheSha256;
  await fs.writeFile(markerPath, JSON.stringify(marker));
  const modified = await seed(f, 11);
  await fs.writeFile(path.join(directory(f, modified), 'index.cjs'), '// edited by owner\n');
  const extra = await seed(f, 12);
  await fs.writeFile(path.join(directory(f, extra), 'node_modules', 'fixture', 'private-state.json'), 'private-added-data');
  const foreign = path.join(f.dataDir, 'versions', 'f'.repeat(64));
  await fs.mkdir(foreign);
  await fs.writeFile(path.join(foreign, 'private.txt'), 'foreign');
  const stage = path.join(f.dataDir, 'versions', 'staging-do-not-delete');
  await fs.mkdir(stage);
  await fs.writeFile(path.join(stage, 'private.txt'), 'staging');
  const linked = await seed(f, 13);
  const linkSource = path.join(directory(f, linked), 'node_modules');
  await fs.rename(linkSource, path.join(f.root, 'linked-dependencies'));
  await fs.symlink(path.join(f.root, 'linked-dependencies'), linkSource, 'junction');
  const markerLink = await seed(f, 14);
  const originalMarker = path.join(directory(f, markerLink), 'installed.json');
  const externalMarker = path.join(f.root, 'external-installed.json');
  await fs.rename(originalMarker, externalMarker);
  try { await fs.symlink(externalMarker, originalMarker, 'file'); }
  catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    // File symlinks need Windows Developer Mode; directory-junction coverage
    // above remains mandatory on Windows CI.
    await fs.rename(externalMarker, originalMarker);
    const altered = JSON.parse(await fs.readFile(originalMarker, 'utf8'));
    altered.schema = 99;
    await fs.writeFile(originalMarker, JSON.stringify(altered));
  }
  const directoryLink = await seed(f, 15);
  const externalDirectory = path.join(f.root, 'external-version');
  await fs.rename(directory(f, directoryLink), externalDirectory);
  await fs.symlink(externalDirectory, directory(f, directoryLink), 'junction');
  await update(f, 2);
  for (const release of [legacy, modified, extra, linked, markerLink, directoryLink]) assert.ok(await exists(directory(f, release)));
  assert.equal(await fs.readFile(path.join(directory(f, extra), 'node_modules', 'fixture', 'private-state.json'), 'utf8'), 'private-added-data');
  assert.equal(await fs.readFile(path.join(foreign, 'private.txt'), 'utf8'), 'foreign');
  assert.equal(await fs.readFile(path.join(stage, 'private.txt'), 'utf8'), 'staging');
  assert.ok((await fs.lstat(linkSource)).isSymbolicLink());
  assert.ok((await fs.lstat(directory(f, directoryLink))).isSymbolicLink());
  assert.ok(await exists(path.join(externalDirectory, 'installed.json')));
});

test('cleanup errors cannot roll back a ready and committed new bot or log raw details', async t => {
  const f = await fixture(t, { retainVersions: 2 });
  const spare = await seed(f, 30);
  const original = fs.unlink;
  t.mock.method(fs, 'unlink', async (filename, ...args) => {
    if (String(filename).startsWith(directory(f, spare) + path.sep)) throw new Error('private-unlink-error-' + filename);
    return original(filename, ...args);
  });
  const second = await update(f, 2);
  assert.equal(f.updater.current.sha256, second.pointer.sha256);
  assert.equal(f.updater.status.state, 'online');
  assert.equal(f.state.children.length, 2);
  assert.equal(f.updater.blocked.has(second.pointer.sha256), false);
  assert.ok(await exists(directory(f, f.first)));
  assert.ok(await exists(directory(f, spare)));
  assert.ok(f.state.logs.some(message => message.includes('Cache-Aufbewahrung konnte nicht abgeschlossen')));
  assert.ok(f.state.logs.every(message => !message.includes(f.dataDir) && !message.includes('private-unlink-error')));
});

test('corrupt optional rollback metadata does not prevent startup and cannot authorize cleanup', async t => {
  const f = await fixture(t, { retainVersions: 2 });
  const spare = await seed(f, 30);
  await f.updater.stop();
  const filename = path.join(f.dataDir, 'current.json');
  const current = JSON.parse(await fs.readFile(filename, 'utf8'));
  current.previousSha256 = 'damaged';
  await fs.writeFile(filename, JSON.stringify(current));
  const restarted = new BotUpdater(f.settings);
  f.runners.push(restarted);
  await restarted.start({ watch: false });
  assert.equal(restarted.status.state, 'online');
  assert.equal(restarted.retentionStateValid, false);
  assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).previousSha256, 'damaged');
  f.updater = restarted;
  await update(f, 2);
  assert.ok(await exists(directory(f, spare)));
  assert.ok(await exists(directory(f, f.first)));
});

test('foreign files added during verification keep the entire candidate untouched', async t => {
  const f = await fixture(t, { retainVersions: 2 });
  const spare = await seed(f, 30);
  const probe = path.join(directory(f, spare), 'node_modules', 'fixture', 'index.js');
  const added = path.join(directory(f, spare), 'node_modules', 'fixture', 'private-state.json');
  const original = fs.lstat;
  let inserted = false;
  t.mock.method(fs, 'lstat', async (filename, ...args) => {
    const stat = await original(filename, ...args);
    if (!inserted && filename === probe) {
      inserted = true;
      await fs.writeFile(added, 'new-private-data');
    }
    return stat;
  });
  await update(f, 2);
  assert.equal(inserted, true);
  assert.equal(await fs.readFile(added, 'utf8'), 'new-private-data');
  assert.ok(await exists(path.join(directory(f, spare), 'index.cjs')));
  assert.ok(await exists(path.join(directory(f, spare), 'installed.json')));
});

test('candidate and versions-root replacement during inspection never authorize deleting replacement data', async t => {
  for (const target of ['candidate', 'versions']) await t.test(target, async sub => {
    const f = await fixture(sub, { retainVersions: 2 });
    const spare = await seed(f, 30);
    const probe = path.join(directory(f, spare), 'node_modules', 'fixture', 'index.js');
    const replaced = target === 'candidate' ? directory(f, spare) : path.join(f.dataDir, 'versions');
    const moved = path.join(f.root, 'original-' + target);
    const original = fs.lstat;
    let replacedOnce = false;
    sub.mock.method(fs, 'lstat', async (filename, ...args) => {
      const stat = await original(filename, ...args);
      if (!replacedOnce && filename === probe) {
        replacedOnce = true;
        await fs.rename(replaced, moved);
        await fs.mkdir(replaced);
        await fs.writeFile(path.join(replaced, 'private-state.json'), 'replacement-private-data');
      }
      return stat;
    });
    await update(f, 2);
    assert.equal(replacedOnce, true);
    assert.equal(await fs.readFile(path.join(replaced, 'private-state.json'), 'utf8'), 'replacement-private-data');
    const originalSpare = target === 'candidate' ? moved : path.join(moved, spare.pointer.sha256);
    assert.ok(await exists(path.join(originalSpare, 'index.cjs')));
    assert.ok(await exists(path.join(originalSpare, 'installed.json')));
  });
});

test('a current-pointer change during inspection invalidates the prepared cleanup', async t => {
  const f = await fixture(t, { retainVersions: 2 });
  const spare = await seed(f, 30);
  const probe = path.join(directory(f, spare), 'node_modules', 'fixture', 'index.js');
  const original = fs.lstat;
  let changed = false;
  t.mock.method(fs, 'lstat', async (filename, ...args) => {
    const stat = await original(filename, ...args);
    if (!changed && filename === probe) {
      changed = true;
      const currentPath = path.join(f.dataDir, 'current.json');
      const current = JSON.parse(await fs.readFile(currentPath, 'utf8'));
      current.previousSha256 = 'externally-changed';
      await fs.writeFile(currentPath, JSON.stringify(current));
    }
    return stat;
  });
  await update(f, 2);
  assert.equal(changed, true);
  assert.ok(await exists(path.join(directory(f, spare), 'index.cjs')));
  assert.ok(await exists(path.join(directory(f, spare), 'installed.json')));
});

test('unknown large cache files are bounded and retained without blocking the new bot', async t => {
  const f = await fixture(t, { retainVersions: 2 });
  const spare = await seed(f, 30);
  const filename = path.join(directory(f, spare), 'node_modules', 'fixture', 'index.js');
  const handle = await fs.open(filename, 'r+');
  await handle.truncate(65 * 1024 * 1024);
  await handle.close();
  await update(f, 2);
  assert.equal((await fs.lstat(filename)).size, 65 * 1024 * 1024);
  assert.ok(await exists(path.join(directory(f, spare), 'installed.json')));
  assert.equal(f.updater.status.state, 'online');
});
