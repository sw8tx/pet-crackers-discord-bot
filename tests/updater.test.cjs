'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { BotUpdater, validateBundle, validatePointer, sha256, POINTER_URL, RELEASE_ROOT } = require('../updater.cjs');

const TOKEN = 'dummy-discord-token-for-lifecycle-tests';
function bundle(version, behavior = 'good') {
  const script = [
    "'use strict';",
    "if (!process.env.DISCORD_BOT_TOKEN) process.exit(79);",
    "const ticker = setInterval(() => {}, 10000);",
    "process.on('message', message => {",
    "  if (message && message.type === 'bot-stop') { clearInterval(ticker); process.exit(0); }",
    "});",
    behavior === 'bad' ? 'setTimeout(() => process.exit(1), 15);' :
      behavior === 'hang' ? '// Deliberately never sends ready.' :
      "setTimeout(() => { console.log(process.env.DISCORD_BOT_TOKEN); process.send({type:'bot-ready'}); }, 20);",
  ].join('\n') + '\n';
  const pkg = { name: 'pet-crackers-test-fixture', version: '1.0.0', private: true, dependencies: {} };
  const lock = { name: pkg.name, version: pkg.version, lockfileVersion: 3, packages: { '': pkg } };
  const files = [
    { path: 'index.cjs', content: script },
    { path: 'package.json', content: JSON.stringify(pkg) },
    { path: 'package-lock.json', content: JSON.stringify(lock) },
  ].map(file => ({ ...file, sha256: sha256(Buffer.from(file.content)) }));
  const value = { schema: 1, version, entryPoint: 'index.cjs', files };
  const bytes = Buffer.from(JSON.stringify(value));
  return {
    value, bytes,
    pointer: { schema: 1, version, bundlePath: 'releases/' + version + '.json', sha256: sha256(bytes), bytes: bytes.length },
  };
}
async function waitFor(predicate, message, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(message);
}
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function setup(t, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-updater-'));
  const dataDir = path.join(root, 'data');
  const bootstrapPath = path.join(root, 'bootstrap.json');
  const bootstrap = bundle('2026.12.07.1');
  await fs.writeFile(bootstrapPath, bootstrap.bytes);
  await fs.mkdir(path.join(dataDir, 'secrets'), { recursive: true });
  const secretPath = path.join(dataDir, 'secrets', 'token.dpapi');
  await fs.writeFile(secretPath, 'pretend-encrypted-windows-data');
  const state = {
    remote: bundle('2026.12.07.2'),
    requests: [],
    installs: [],
    logs: [],
    installHook: null,
    tamperBundle: false,
  };
  const options = {
    dataDir, bootstrapPath, token: TOKEN,
    environment: { ...process.env, DISCORD_BOT_TOKEN: TOKEN, discord_bot_token: TOKEN },
    logger: message => state.logs.push(message),
    readyTimeoutMs: 1200, stopTimeoutMs: 200, crashBaseMs: 30, crashMaxMs: 100,
    stopPollMs: 20,
    fetchImpl: async (url, requestOptions) => {
      state.requests.push({ url, options: requestOptions });
      assert.equal(requestOptions.redirect, 'error');
      assert.ok(!JSON.stringify({ url, ...requestOptions, signal: undefined }).includes(TOKEN));
      assert.ok(!Object.keys(requestOptions.headers).some(key => key.toLowerCase() === 'authorization'));
      if (url === POINTER_URL) return new Response(JSON.stringify(state.remote.pointer));
      assert.equal(url, RELEASE_ROOT + state.remote.pointer.bundlePath);
      let bytes = state.remote.bytes;
      if (state.tamperBundle) {
        bytes = Buffer.from(bytes);
        const position = bytes.indexOf(Buffer.from('2026.12.07.2'));
        assert.notEqual(position, -1);
        bytes[position] = '3'.charCodeAt(0);
      }
      return new Response(bytes);
    },
    install: async (directory, installOptions) => {
      state.installs.push({ directory, options: installOptions });
      assert.ok(!Object.keys(installOptions.env).some(key => key.toUpperCase() === 'DISCORD_BOT_TOKEN'));
      assert.ok(!Object.values(installOptions.env).includes(TOKEN));
      if (state.installHook) await state.installHook(directory, installOptions);
    },
    ...overrides,
  };
  const updater = new BotUpdater(options);
  const runners = [updater];
  t.after(async () => {
    for (const runner of runners) await runner.stop();
    await fs.rm(root, { recursive: true, force: true });
  });
  await updater.start({ watch: false });
  assert.equal(updater.status.state, 'online');
  return { updater, state, root, dataDir, bootstrapPath, secretPath, bootstrap, options, runners };
}

test('updates a running bot only after preparation; preserves token and excludes it from network/install', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const previousPid = f.updater.record.child.pid;
  f.state.installHook = async () => {
    assert.equal(f.updater.record.child.pid, previousPid);
    assert.ok(alive(previousPid), 'old bot must remain running during preparation');
    assert.equal(f.updater.current.version, '2026.12.07.1');
  };
  const result = await f.updater.checkForUpdate();
  assert.equal(result.status, 'updated');
  assert.equal(f.updater.current.version, '2026.12.07.2');
  assert.notEqual(f.updater.record.child.pid, previousPid);
  assert.equal(alive(previousPid), false);
  assert.equal(f.updater.status.state, 'online');
  assert.equal(await fs.readFile(f.secretPath, 'utf8'), 'pretend-encrypted-windows-data');
  const saved = JSON.parse(await fs.readFile(path.join(f.dataDir, 'current.json'), 'utf8'));
  assert.equal(saved.sha256, f.state.remote.pointer.sha256);
  const statusText = await fs.readFile(path.join(f.dataDir, 'runner-status.json'), 'utf8');
  assert.equal(JSON.parse(statusText).version, '2026.12.07.2');
  assert.ok(!statusText.includes(TOKEN));
  assert.ok(!f.state.logs.join('\n').includes(TOKEN), 'child output containing a token must not be forwarded');
  assert.equal(f.state.requests.length, 2);
  assert.equal(f.state.installs.length, 2);
});

test('failed startup rolls back and blocks exactly that bundle; a changed release can update', { timeout: 10000 }, async t => {
  const f = await setup(t);
  f.state.remote = bundle('2026.12.07.2', 'bad');
  const result = await f.updater.checkForUpdate();
  assert.equal(result.status, 'rolled-back');
  assert.equal(f.updater.current.version, '2026.12.07.1');
  assert.equal(f.updater.status.state, 'online');
  assert.equal(f.updater.status.lastError, 'UPDATE_ROLLED_BACK');
  const current = JSON.parse(await fs.readFile(path.join(f.dataDir, 'current.json'), 'utf8'));
  assert.equal(current.sha256, f.bootstrap.pointer.sha256);
  assert.ok(f.updater.blocked.has(f.state.remote.pointer.sha256));
  const requests = f.state.requests.length;
  const installs = f.state.installs.length;
  assert.equal((await f.updater.checkForUpdate()).status, 'blocked');
  assert.equal(f.state.requests.length, requests + 1, 'blocked bundles are not downloaded again');
  assert.equal(f.state.installs.length, installs);
  f.state.remote = bundle('2026.12.07.3');
  assert.equal((await f.updater.checkForUpdate()).status, 'updated');
  assert.equal(f.updater.current.version, '2026.12.07.3');
});

test('a process that never becomes ready is stopped and the previous version resumes', { timeout: 10000 }, async t => {
  const f = await setup(t, { readyTimeoutMs: 1500 });
  f.state.remote = bundle('2026.12.07.2', 'hang');
  assert.equal((await f.updater.checkForUpdate()).status, 'rolled-back');
  assert.equal(f.updater.current.version, '2026.12.07.1');
  assert.equal(f.updater.status.state, 'online');
  assert.ok(f.updater.blocked.has(f.state.remote.pointer.sha256));
});

test('bundle hash mismatch leaves the old bot running and never installs corrupt content', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const oldPid = f.updater.record.child.pid;
  f.state.tamperBundle = true;
  const result = await f.updater.checkForUpdate();
  assert.equal(result.status, 'error');
  assert.equal(f.updater.record.child.pid, oldPid);
  assert.ok(alive(oldPid));
  assert.equal(f.state.installs.length, 1);
  assert.equal(f.updater.status.state, 'online');
  assert.ok(f.updater.blocked.has(f.state.remote.pointer.sha256));
});

test('rejects traversal, Windows device paths, duplicate names, and mismatched file hashes', () => {
  for (const filename of ['../escape.cjs', '/absolute.js', 'C:\\evil.cjs', 'nested/../escape.js', 'secrets/token.json', 'node_modules/a.js', 'con.json', 'dir./evil.js', 'INDEX.CJS']) {
    const value = structuredClone(bundle('2026.12.07.1').value);
    value.files.push({ path: filename, content: 'hello', sha256: sha256(Buffer.from('hello')) });
    assert.throws(() => validateBundle(value), { code: 'INVALID_BUNDLE' }, filename);
  }
  const changed = structuredClone(bundle('2026.12.07.1').value);
  changed.files[0].content += '\n// modified';
  assert.throws(() => validateBundle(changed), { code: 'INVALID_BUNDLE' });
  const pointer = bundle('2026.12.07.2').pointer;
  assert.throws(() => validatePointer({ ...pointer, bundlePath: 'https://other.invalid/release.json' }), { code: 'INVALID_POINTER' });
  assert.throws(() => validatePointer({ ...pointer, bundlePath: 'releases/../release.json' }), { code: 'INVALID_POINTER' });
});

test('download requests reject unexpected origins, paths, and redirected responses', async () => {
  let called = 0;
  const updater = new BotUpdater({
    token: TOKEN,
    fetchImpl: async () => {
      called++;
      const response = new Response('{}');
      Object.defineProperty(response, 'url', { value: 'https://example.invalid/release.json' });
      return response;
    },
  });
  await assert.rejects(() => updater.fetchBytes('https://example.invalid/a.json', 100), { code: 'UNSAFE_DOWNLOAD_URL' });
  await assert.rejects(() => updater.fetchBytes(RELEASE_ROOT + 'releases/../evil.json', 100), { code: 'UNSAFE_DOWNLOAD_URL' });
  assert.equal(called, 0);
  await assert.rejects(() => updater.fetchBytes(POINTER_URL, 100), { code: 'UNSAFE_DOWNLOAD_URL' });
});

test('restarts its own crashed child and keeps the selected release and token', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const pid = f.updater.record.child.pid;
  f.updater.record.child.kill('SIGKILL');
  await waitFor(() => f.updater.record?.child.pid !== pid && f.updater.status.state === 'online', 'crashed bot was not recovered');
  assert.equal(f.updater.current.version, '2026.12.07.1');
  assert.equal(await fs.readFile(f.secretPath, 'utf8'), 'pretend-encrypted-windows-data');
});

test('stop file only stops the matching updater PID and releases its lock', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const pid = f.updater.record.child.pid;
  await fs.writeFile(path.join(f.dataDir, 'stop-request.json'), JSON.stringify({ pid: process.pid + 100000 }));
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(f.updater.stopping, false);
  assert.ok(alive(pid));
  await fs.writeFile(path.join(f.dataDir, 'stop-request.json'), JSON.stringify({ pid: process.pid }));
  await waitFor(async () => f.updater.status.state === 'stopped' && !(await fs.stat(path.join(f.dataDir, 'updater.lock')).catch(() => null)), 'stop request did not shut down updater');
  assert.equal(alive(pid), false);
  assert.equal(await fs.stat(path.join(f.dataDir, 'stop-request.json')).catch(() => null), null);
});

test('a second instance cannot take over an active installation lock', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const duplicate = new BotUpdater(f.options);
  await assert.rejects(() => duplicate.start({ watch: false }), { code: 'ALREADY_RUNNING' });
  assert.equal(f.updater.status.state, 'online');
  assert.ok(alive(f.updater.record.child.pid));
});

test('a restart loads the last activated version instead of reverting to the bundled bootstrap', { timeout: 10000 }, async t => {
  const f = await setup(t);
  await f.updater.checkForUpdate();
  await f.updater.stop();
  let installs = 0;
  const second = new BotUpdater({
    ...f.options,
    fetchImpl: async () => { throw new Error('offline'); },
    install: async () => { installs++; },
  });
  f.runners.push(second);
  await second.start({ watch: false });
  assert.equal(second.current.version, '2026.12.07.2');
  assert.equal(second.status.state, 'online');
  assert.equal(installs, 0);
  assert.equal(await fs.readFile(f.secretPath, 'utf8'), 'pretend-encrypted-windows-data');
});

test('post-ready current-pointer failure stops the candidate before starting rollback', { timeout: 10000 }, async t => {
  const { fork } = require('node:child_process');
  const children = [];
  let failedOnce = false;
  let fixture;
  const f = await setup(t, {
    forkImpl: (...args) => {
      const child = fork(...args);
      children.push(child);
      return child;
    },
    writeCurrent: async value => {
      if (value.version === '2026.12.07.2' && !failedOnce) {
        failedOnce = true;
        throw new Error('simulated disk persistence failure');
      }
      // Initial setup needs no custom persistent pointer; bootstrap still starts normally.
      if (fixture) await fs.writeFile(path.join(fixture.dataDir, 'current.json'), JSON.stringify(value));
    },
  });
  fixture = f;
  const result = await f.updater.checkForUpdate();
  assert.equal(result.status, 'rolled-back');
  assert.equal(failedOnce, true);
  assert.equal(f.updater.status.state, 'online');
  assert.equal(f.updater.current.version, '2026.12.07.1');
  assert.equal(children.length, 3);
  assert.equal(children.filter(child => alive(child.pid)).length, 1, 'candidate and rollback must never remain running together');
  assert.equal(alive(children[1].pid), false, 'new candidate must be stopped before rollback is ready');
  const current = JSON.parse(await fs.readFile(path.join(f.dataDir, 'current.json'), 'utf8'));
  assert.equal(current.sha256, f.bootstrap.pointer.sha256);
});

test('updating during pending crash recovery does not disable future recovery', { timeout: 10000 }, async t => {
  const f = await setup(t, { crashBaseMs: 700, crashMaxMs: 700 });
  f.updater.record.child.kill('SIGKILL');
  await waitFor(() => Boolean(f.updater.recoveryTimer), 'first crash did not schedule recovery');
  assert.equal((await f.updater.checkForUpdate()).status, 'updated');
  assert.equal(f.updater.current.version, '2026.12.07.2');
  assert.equal(f.updater.recoveryTimer, null, 'cancelled recovery handle must be cleared');
  const nextPid = f.updater.record.child.pid;
  f.updater.record.child.kill('SIGKILL');
  await waitFor(() => f.updater.record?.child.pid !== nextPid && f.updater.status.state === 'online', 'new release no longer recovered after a crash');
  assert.equal(f.updater.current.version, '2026.12.07.2');
});

test('a recovered child exiting during a slow ready-status write is recovered again', { timeout: 10000 }, async t => {
  const { fork } = require('node:child_process');
  const children = [];
  let delayedWrite = false;
  const f = await setup(t, {
    forkImpl: (...args) => {
      const child = fork(...args);
      children.push(child);
      if (children.length === 2) {
        child.on('message', message => {
          if (message?.type === 'bot-ready') setTimeout(() => child.kill('SIGKILL'), 10);
        });
      }
      return child;
    },
  });
  const originalSetStatus = f.updater.setStatus.bind(f.updater);
  f.updater.setStatus = async update => {
    await originalSetStatus(update);
    if (update.state === 'online' && f.updater.transitioning && children.length === 2) {
      delayedWrite = true;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  };
  f.updater.record.child.kill('SIGKILL');
  await waitFor(() => children.length >= 3 && f.updater.status.state === 'online', 'ready-then-exit recovery race left the bot dead');
  assert.equal(delayedWrite, true);
  assert.equal(children.filter(child => alive(child.pid)).length, 1);
  assert.equal(f.updater.current.version, '2026.12.07.1');
});

test('blocklist persistence failure keeps the running bot and scheduled update checks alive', { timeout: 10000 }, async t => {
  const f = await setup(t, { pollMs: 50 });
  const oldPid = f.updater.record.child.pid;
  let blockAttempts = 0;
  f.state.tamperBundle = true;
  f.updater.blockRelease = async hash => {
    blockAttempts++;
    f.updater.blocked.add(hash);
    throw new Error('simulated blocked-releases disk write failure');
  };
  f.updater.scheduleCheck(0);
  await waitFor(
    () => blockAttempts === 1 && f.state.requests.length >= 3,
    'scheduled checks stopped after blocklist persistence failure',
  );
  assert.equal(f.updater.record.child.pid, oldPid);
  assert.ok(alive(oldPid));
  assert.equal(f.updater.status.state, 'online');
  assert.equal(f.updater.current.version, '2026.12.07.1');
  assert.ok(f.updater.blocked.has(f.state.remote.pointer.sha256));
});

test('an unconfirmed child stop cannot start a second bot or block an untried release', { timeout: 10000 }, async t => {
  const { fork } = require('node:child_process');
  const children = [];
  const f = await setup(t, { forkImpl: (...args) => { const child = fork(...args); children.push(child); return child; } });
  const original = f.updater.record;
  const originalSend = original.child.send;
  const originalKill = original.child.kill;
  original.child.send = (_message, callback) => { callback?.(); return true; };
  original.child.kill = () => false;
  try {
    const result = await f.updater.checkForUpdate();
    assert.equal(children.length, 1, 'Never fork while the previous child has not closed.');
    assert.equal(result.status, 'waiting-for-stop');
    assert.equal(f.updater.record, original);
    assert.equal(f.updater.current.version, '2026.12.07.1');
    assert.equal(f.updater.status.lastError, 'BOT_STOP_UNCONFIRMED');
    assert.equal(f.updater.status.botPid, original.child.pid);
    assert.equal(f.updater.transitioning, false, 'A failed stop must not leave the transition mutex held.');
    assert.equal(f.updater.blocked.has(f.state.remote.pointer.sha256), false, 'The candidate never ran.');
    assert.ok(alive(original.child.pid));
    assert.ok(await fs.stat(path.join(f.dataDir, 'updater.lock')));
  } finally {
    original.child.send = originalSend;
    original.child.kill = originalKill;
    original.child.kill('SIGKILL');
    await original.closed;
  }
  await waitFor(() => f.updater.record !== original && f.updater.status.state === 'online', 'confirmed late child exit did not recover the selected release');
  assert.equal(f.updater.current.version, '2026.12.07.1');
  assert.equal(children.filter(child => alive(child.pid)).length, 1);
  assert.equal((await f.updater.checkForUpdate()).status, 'updated');
  assert.equal(f.updater.current.version, '2026.12.07.2');
  assert.equal(children.filter(child => alive(child.pid)).length, 1);
});

test('shutdown retains the updater lock and honest status until the child actually exits', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const record = f.updater.record;
  const originalSend = record.child.send;
  const originalKill = record.child.kill;
  record.child.send = (_message, callback) => { callback?.(); return true; };
  record.child.kill = () => false;
  let stopped = false;
  const stopping = f.updater.stop().then(() => { stopped = true; });
  try {
    await waitFor(() => stopped || f.updater.status.lastError === 'BOT_STOP_UNCONFIRMED', 'shutdown did not reach a bounded stop outcome');
    assert.equal(stopped, false, 'A still-running child is not a completed stop.');
    assert.equal(f.updater.status.state, 'error');
    assert.equal(f.updater.status.lastError, 'BOT_STOP_UNCONFIRMED');
    assert.equal(f.updater.status.botPid, record.child.pid);
    assert.ok(await fs.stat(path.join(f.dataDir, 'updater.lock')));
    await assert.rejects(new BotUpdater(f.options).acquireLock(), { code: 'ALREADY_RUNNING' });
  } finally {
    record.child.send = originalSend;
    record.child.kill = originalKill;
    record.child.kill('SIGKILL');
    await record.closed;
    await stopping;
  }
  assert.equal(f.updater.status.state, 'stopped');
  assert.equal(f.updater.status.botPid, null);
  assert.equal(f.updater.token, '');
  assert.equal(await fs.stat(path.join(f.dataDir, 'updater.lock')).catch(() => null), null);
  assert.equal(await fs.readFile(f.secretPath, 'utf8'), 'pretend-encrypted-windows-data');
});

test('a failed candidate with an uncertain stop blocks only its bundle and waits before rollback', { timeout: 10000 }, async t => {
  const { fork } = require('node:child_process');
  const children = []; let blockedChild;
  const f = await setup(t, {
    forkImpl: (...args) => {
      const child = fork(...args); children.push(child);
      if (children.length === 2) {
        blockedChild = { child, send: child.send, kill: child.kill };
        child.send = (_message, callback) => { callback?.(); return true; };
        child.kill = () => { throw new Error('private-operating-system-detail'); };
      }
      return child;
    },
  });
  f.state.remote = bundle('2026.12.07.2', 'hang');
  try {
    const result = await f.updater.checkForUpdate();
    assert.equal(result.status, 'waiting-for-stop');
    assert.equal(children.length, 2, 'The rollback must wait for the candidate to close.');
    assert.equal(alive(children[0].pid), false);
    assert.equal(alive(children[1].pid), true);
    assert.equal(f.updater.current.version, '2026.12.07.1');
    assert.equal(f.updater.status.lastError, 'BOT_STOP_UNCONFIRMED');
    assert.equal(f.updater.status.targetVersion, '2026.12.07.2');
    assert.ok(f.updater.blocked.has(f.state.remote.pointer.sha256));
    assert.ok(f.state.logs.every(message => !message.includes('private-operating-system-detail')));
  } finally {
    if (blockedChild) {
      blockedChild.child.send = blockedChild.send;
      blockedChild.child.kill = blockedChild.kill;
      blockedChild.child.kill('SIGKILL');
      await new Promise(resolve => blockedChild.child.once('close', resolve));
    }
  }
  await waitFor(() => children.length === 3 && f.updater.status.state === 'online', 'selected version did not recover after confirmed candidate exit');
  assert.equal(f.updater.current.version, '2026.12.07.1');
  assert.equal((await f.updater.checkForUpdate()).status, 'blocked');
  assert.equal(children.filter(child => alive(child.pid)).length, 1);
});

test('uncertain recovery shutdown preserves the real child and pauses recovery and update checks until close', { timeout: 10000 }, async t => {
  const { fork } = require('node:child_process');
  const children = []; let blockedChild; let hangingPath;
  const f = await setup(t, {
    forkImpl: (...args) => {
      const child = fork(children.length === 1 ? hangingPath : args[0], args[1], args[2]);
      children.push(child);
      if (children.length === 2) {
        blockedChild = { child, send: child.send, kill: child.kill };
        child.send = (_message, callback) => { callback?.(); return true; };
        child.kill = () => false;
      }
      return child;
    },
  });
  hangingPath = path.join(f.root, 'synthetic-recovery-hang.cjs');
  await fs.writeFile(hangingPath, bundle('2026.12.07.1', 'hang').value.files[0].content);
  let rejectFetch; let fetched = 0;
  f.updater.fetchImpl = () => { fetched++; return new Promise((_resolve, reject) => { rejectFetch = reject; }); };
  const pendingCheck = f.updater.checkForUpdate();
  try {
    await waitFor(() => Boolean(rejectFetch), 'the independent update read did not start');
    f.updater.record.child.kill('SIGKILL');
    await waitFor(() => children.length === 2 && ['BOT_STOP_UNCONFIRMED', 'BOT_START_FAILED'].includes(f.updater.status.lastError), 'recovery did not reach its stop outcome');
    assert.equal(f.updater.status.lastError, 'BOT_STOP_UNCONFIRMED');
    assert.equal(f.updater.status.botPid, blockedChild.child.pid);
    assert.equal(f.updater.recoveryTimer, null, 'The late close event owns the next recovery attempt.');

    rejectFetch(new Error('private-network-error'));
    assert.equal((await pendingCheck).status, 'waiting-for-stop');
    assert.equal(f.updater.status.lastError, 'BOT_STOP_UNCONFIRMED', 'An unrelated failed fetch must not replace the live process warning.');
    assert.equal(f.updater.status.botPid, blockedChild.child.pid);
    assert.equal((await f.updater.checkForUpdate()).status, 'waiting-for-stop');
    assert.equal(fetched, 1, 'No additional download can be used until the existing child closes.');
    assert.equal(children.length, 2);
    assert.ok(f.state.logs.every(message => !message.includes('private-network-error')));
  } finally {
    rejectFetch?.(new Error('synthetic-cleanup'));
    await pendingCheck;
    if (blockedChild) {
      blockedChild.child.send = blockedChild.send;
      blockedChild.child.kill = blockedChild.kill;
      blockedChild.child.kill('SIGKILL');
      await new Promise(resolve => blockedChild.child.once('close', resolve));
    }
  }
  await waitFor(() => children.length === 3 && f.updater.status.state === 'online', 'confirmed late recovery-child exit did not resume recovery');
  assert.equal(f.updater.current.version, '2026.12.07.1');
  assert.equal(children.filter(child => alive(child.pid)).length, 1);
});

test('an uncertain stop of a failed rollback keeps its child warning without another recovery timer', { timeout: 10000 }, async t => {
  const { fork } = require('node:child_process');
  const children = []; let blockedChild; let hangingPath;
  const f = await setup(t, {
    forkImpl: (...args) => {
      const child = fork(children.length === 2 ? hangingPath : args[0], args[1], args[2]);
      children.push(child);
      if (children.length === 3) {
        blockedChild = { child, send: child.send, kill: child.kill };
        child.send = (_message, callback) => { callback?.(); return true; };
        child.kill = () => false;
      }
      return child;
    },
  });
  hangingPath = path.join(f.root, 'synthetic-rollback-hang.cjs');
  await fs.writeFile(hangingPath, bundle('2026.12.07.1', 'hang').value.files[0].content);
  f.state.remote = bundle('2026.12.07.2', 'bad');
  try {
    const result = await f.updater.checkForUpdate();
    assert.equal(result.status, 'waiting-for-stop');
    assert.equal(children.length, 3);
    assert.equal(f.updater.status.state, 'error');
    assert.equal(f.updater.status.lastError, 'BOT_STOP_UNCONFIRMED');
    assert.equal(f.updater.status.botPid, blockedChild.child.pid);
    assert.equal(f.updater.recoveryTimer, null);
    assert.ok(f.updater.blocked.has(f.state.remote.pointer.sha256));
  } finally {
    if (blockedChild) {
      blockedChild.child.send = blockedChild.send;
      blockedChild.child.kill = blockedChild.kill;
      blockedChild.child.kill('SIGKILL');
      await new Promise(resolve => blockedChild.child.once('close', resolve));
    }
  }
  await waitFor(() => children.length === 4 && f.updater.status.state === 'online', 'confirmed rollback-child exit did not recover the selected version');
  assert.equal(f.updater.current.version, '2026.12.07.1');
  assert.equal(children.filter(child => alive(child.pid)).length, 1);
});
