'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { verifyRelease } = require('../scripts/verify-release.cjs');
const { sha256, MAX_BUNDLE_BYTES } = require('../updater.cjs');

const execute = promisify(execFile);
const SCRIPT = path.resolve(__dirname, '../scripts/verify-release.cjs');
const BUILD_SCRIPT = path.resolve(__dirname, '../scripts/build-release.cjs');
const VERSION = '2026.12.07.fixture';
const clone = value => JSON.parse(JSON.stringify(value));
const sourcePath = (env, name) => path.join(env.root, 'bot', ...name.split('/'));
const releasePath = env => path.join(env.root, env.pointer.bundlePath);
async function writeRelease(env, value = env.bundle, pointerVersion = value.version) {
  env.bundle = value;
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  env.pointer = { schema: 1, version: pointerVersion, bundlePath: 'releases/' + pointerVersion + '.json',
    sha256: sha256(bytes), bytes: bytes.length };
  await fs.mkdir(path.join(env.root, 'releases'), { recursive: true });
  await fs.writeFile(releasePath(env), bytes);
  await fs.writeFile(path.join(env.root, 'bootstrap.json'), bytes);
  await fs.writeFile(path.join(env.root, 'latest.json'), JSON.stringify(env.pointer));
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-release-check-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pkg = { name: 'pet-crackers-release-fixture', version: '1.0.0', private: true,
    dependencies: { beta: '2.0.0', alpha: '1.0.0' } };
  const lock = { name: pkg.name, version: pkg.version, lockfileVersion: 3, packages: {
    '': { name: pkg.name, version: pkg.version, dependencies: { alpha: '1.0.0', beta: '2.0.0' } },
    'node_modules/alpha': { version: '1.0.0' }, 'node_modules/beta': { version: '2.0.0' },
  } };
  const files = [
    { path: 'index.cjs', content: "throw new Error('SOURCE_MUST_NOT_EXECUTE');\n" },
    { path: 'package.json', content: JSON.stringify(pkg, null, 2) + '\n' },
    { path: 'package-lock.json', content: JSON.stringify(lock, null, 2) + '\n' },
    { path: 'nested/helper.cjs', content: "module.exports = '🐾 ready';\n" },
  ].map(file => ({ ...file, sha256: sha256(Buffer.from(file.content)) }));
  const env = { root, bundle: { schema: 1, version: VERSION, entryPoint: 'index.cjs', files } };
  for (const file of files) {
    await fs.mkdir(path.dirname(sourcePath(env, file.path)), { recursive: true });
    await fs.writeFile(sourcePath(env, file.path), file.content);
  }
  await writeRelease(env);
  return env;
}
async function replacePackagedJson(env, filename, mutate) {
  const file = env.bundle.files.find(item => item.path === filename);
  const data = JSON.parse(file.content);
  mutate(data);
  file.content = JSON.stringify(data, null, 2) + '\n';
  file.sha256 = sha256(Buffer.from(file.content));
  await fs.writeFile(sourcePath(env, filename), file.content);
  await writeRelease(env);
}
async function rejectsCode(root, code) {
  await assert.rejects(verifyRelease(root), error => {
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    assert.equal(error.cause, undefined);
    return true;
  });
}
async function prepareBuilder(env) {
  await fs.mkdir(path.join(env.root, 'scripts'), { recursive: true });
  await fs.copyFile(BUILD_SCRIPT, path.join(env.root, 'scripts/build-release.cjs'));
  await fs.copyFile(path.resolve(__dirname, '../updater.cjs'), path.join(env.root, 'updater.cjs'));
  // The existing builder checks the dependency object's original ordering.
  // Keep this synthetic build fixture compatible with that pre-existing rule.
  await replacePackagedJson(env, 'package-lock.json', lock => {
    lock.packages[''].dependencies = { beta: '2.0.0', alpha: '1.0.0' };
  });
  return version => execute(process.execPath, [path.join(env.root, 'scripts/build-release.cjs'), version],
    { cwd: os.tmpdir(), maxBuffer: 32768, windowsHide: true });
}
async function addMetadata(env, content) {
  const file = { path: 'release-info.json', content, sha256: sha256(Buffer.from(content)) };
  env.bundle.files.push(file);
  await fs.writeFile(sourcePath(env, file.path), content);
  await writeRelease(env);
}

test('release verification matches exact source bytes without executing code and ignores installed dependency contents', async t => {
  const env = await fixture(t);
  await fs.mkdir(sourcePath(env, 'node_modules'), { recursive: true });
  await fs.writeFile(sourcePath(env, 'node_modules/private-secret.log'), 'UNREAD_INSTALLED_PRIVATE_VALUE');
  const originalOpen = fs.open;
  const opened = [];
  fs.open = async (...args) => { opened.push(String(args[0])); return originalOpen(...args); };
  let result;
  try { result = await verifyRelease(env.root); }
  finally { fs.open = originalOpen; }
  assert.deepEqual(result, { version: VERSION, sha256: env.pointer.sha256, files: 4 });
  assert.equal(opened.some(filename => filename.includes('node_modules')), false);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(env.root, 'latest.json'), 'utf8')), env.pointer);
  assert.equal(await fs.readFile(sourcePath(env, 'index.cjs'), 'utf8'), env.bundle.files[0].content);
});

test('pointer and immutable bundle size or hash drift is rejected with fixed codes', async t => {
  for (const [kind, code] of [['pointer-hash', 'RELEASE_HASH_MISMATCH'], ['pointer-bytes', 'RELEASE_SIZE_MISMATCH'],
    ['bundle-content', 'RELEASE_HASH_MISMATCH']]) {
    const env = await fixture(t);
    if (kind === 'pointer-hash') env.pointer.sha256 = '0'.repeat(64);
    if (kind === 'pointer-bytes') env.pointer.bytes++;
    if (kind === 'bundle-content') {
      const bytes = await fs.readFile(releasePath(env));
      bytes[bytes.indexOf(Buffer.from('ready'))] = 'R'.charCodeAt(0);
      await fs.writeFile(releasePath(env), bytes);
    }
    await fs.writeFile(path.join(env.root, 'latest.json'), JSON.stringify(env.pointer));
    await rejectsCode(env.root, code);
  }
});

test('updater pointer and bundle validators reject traversal, invalid file hashes and version substitution', async t => {
  const badPointer = await fixture(t);
  await fs.writeFile(path.join(badPointer.root, 'latest.json'), JSON.stringify({ ...badPointer.pointer, bundlePath: '../private.json' }));
  await rejectsCode(badPointer.root, 'INVALID_POINTER');
  const badBundle = await fixture(t);
  badBundle.bundle.files[0].content += '// changed\n';
  await writeRelease(badBundle);
  await rejectsCode(badBundle.root, 'INVALID_BUNDLE');
  const wrongVersion = await fixture(t);
  await writeRelease(wrongVersion, wrongVersion.bundle, '2026.12.07.different');
  await rejectsCode(wrongVersion.root, 'RELEASE_VERSION_MISMATCH');
});

test('bootstrap must match the immutable bundle byte for byte', async t => {
  const env = await fixture(t);
  await fs.appendFile(path.join(env.root, 'bootstrap.json'), ' ');
  await rejectsCode(env.root, 'RELEASE_BOOTSTRAP_MISMATCH');
});

test('Windows-style Git checkouts preserve package hashes and exact source through repository attributes', async t => {
  const attributes = await fs.readFile(path.resolve(__dirname, '../.gitattributes'));
  for (const withAttributes of [false, true]) {
    const env = await fixture(t);
    const git = (...args) => execute('git', ['-c', 'core.autocrlf=true', '-c', 'core.eol=crlf',
      '-c', 'core.safecrlf=false', ...args], { cwd: env.root, windowsHide: true });
    await git('init', '--quiet');
    if (withAttributes) await fs.writeFile(path.join(env.root, '.gitattributes'), attributes);
    await git('add', '--all');
    for (const name of ['bot', 'releases', 'bootstrap.json', 'latest.json']) {
      await fs.rm(path.join(env.root, name), { recursive: true, force: true });
    }
    await git('checkout-index', '--all', '--force');
    if (withAttributes) {
      assert.deepEqual(await verifyRelease(env.root), { version: VERSION, sha256: env.pointer.sha256, files: 4 });
    } else {
      await rejectsCode(env.root, 'RELEASE_SIZE_MISMATCH');
    }
  }
});

test('a source edit after packaging cannot pass even when the pointer and bundle are valid', async t => {
  const env = await fixture(t);
  await fs.appendFile(sourcePath(env, 'nested/helper.cjs'), '// source moved ahead of release\n');
  await rejectsCode(env.root, 'RELEASE_SOURCE_MISMATCH');
});

test('omitted package source, newly added source and removed source all fail exact file-set verification', async t => {
  for (const kind of ['omitted', 'extra', 'removed']) {
    const env = await fixture(t);
    if (kind === 'omitted') {
      env.bundle.files = env.bundle.files.filter(file => file.path !== 'nested/helper.cjs');
      await writeRelease(env);
    }
    if (kind === 'extra') await fs.writeFile(sourcePath(env, 'new-system.cjs'), 'module.exports = {};\n');
    if (kind === 'removed') await fs.unlink(sourcePath(env, 'nested/helper.cjs'));
    await rejectsCode(env.root, 'RELEASE_SOURCE_SET_MISMATCH');
  }
});

test('dependency lock metadata and direct exact versions must match the packaged manifest, independent of property order', async t => {
  for (const mutate of [
    lock => { lock.packages[''].dependencies.alpha = '1.0.1'; },
    lock => { lock.packages['node_modules/alpha'].version = '9.0.0'; },
    lock => { delete lock.packages['node_modules/beta']; },
    lock => { lock.name = 'different-project'; },
    lock => { lock.packages[''].version = '2.0.0'; },
    lock => { lock.packages[''].devDependencies = { test: '^1.0.0' }; },
    lock => { lock.lockfileVersion = 1; },
  ]) {
    const env = await fixture(t);
    await replacePackagedJson(env, 'package-lock.json', mutate);
    await rejectsCode(env.root, 'RELEASE_DEPENDENCIES_MISMATCH');
  }
});

test('pointer, bundle, bootstrap and source reads remain bounded before parsing their contents', async t => {
  for (const [kind, size] of [['pointer', 16 * 1024 + 1], ['bundle', MAX_BUNDLE_BYTES + 1],
    ['bootstrap', MAX_BUNDLE_BYTES + 1], ['source', 1024 * 1024 + 1]]) {
    const env = await fixture(t);
    const filename = kind === 'pointer' ? path.join(env.root, 'latest.json') : kind === 'bundle' ? releasePath(env)
      : kind === 'bootstrap' ? path.join(env.root, 'bootstrap.json') : sourcePath(env, 'nested/helper.cjs');
    await fs.writeFile(filename, Buffer.alloc(size, 32));
    await rejectsCode(env.root, 'RELEASE_TOO_LARGE');
  }
});

test('source traversal has bounded file count and depth', async t => {
  const wide = await fixture(t);
  for (let index = 0; index < 101; index++) await fs.writeFile(sourcePath(wide, 'extra-' + index + '.cjs'), '');
  await rejectsCode(wide.root, 'RELEASE_TOO_LARGE');
  const deep = await fixture(t);
  await fs.mkdir(sourcePath(deep, Array(34).fill('folder').join('/')), { recursive: true });
  await rejectsCode(deep.root, 'RELEASE_TOO_LARGE');
});

test('symlinked source files, source directories and release inputs are rejected without following their contents', async t => {
  for (const kind of ['file', 'directory', 'bot', 'pointer', 'bootstrap', 'bundle', 'releases']) {
    await t.test(kind, async subtest => {
      const env = await fixture(subtest);
      const source = kind === 'file' ? sourcePath(env, 'nested/helper.cjs') : kind === 'directory' ? sourcePath(env, 'nested')
        : kind === 'bot' ? path.join(env.root, 'bot') : kind === 'pointer' ? path.join(env.root, 'latest.json')
          : kind === 'bootstrap' ? path.join(env.root, 'bootstrap.json') : kind === 'bundle' ? releasePath(env) : path.join(env.root, 'releases');
      const target = path.join(env.root, 'outside-' + kind);
      const directory = (await fs.lstat(source)).isDirectory();
      await fs.rename(source, target);
      try { await fs.symlink(target, source, directory && process.platform === 'win32' ? 'junction' : directory ? 'dir' : 'file'); }
      catch (error) {
        if (process.platform === 'win32' && ['EPERM', 'ENOTSUP'].includes(error.code)) { subtest.skip('File symlinks are unavailable on this Windows runner.'); return; }
        throw error;
      }
      await rejectsCode(env.root, 'RELEASE_SYMLINK');
    });
  }
});

test('an edit to an already read release input during verification invalidates the snapshot', async t => {
  const env = await fixture(t);
  const originalOpen = fs.open;
  let changed = false;
  fs.open = async (...args) => {
    if (!changed && args[0] === sourcePath(env, 'nested/helper.cjs')) {
      changed = true;
      await fs.appendFile(path.join(env.root, 'latest.json'), ' ');
    }
    return originalOpen(...args);
  };
  try { await rejectsCode(env.root, 'RELEASE_CHANGED_DURING_CHECK'); }
  finally { fs.open = originalOpen; }
  assert.equal(changed, true);
});

test('CLI defaults to its project root and prints only version, hash and file count', async t => {
  const env = await fixture(t);
  await fs.mkdir(path.join(env.root, 'scripts'));
  await fs.copyFile(SCRIPT, path.join(env.root, 'scripts/verify-release.cjs'));
  await fs.copyFile(path.resolve(__dirname, '../updater.cjs'), path.join(env.root, 'updater.cjs'));
  const result = await execute(process.execPath, [path.join(env.root, 'scripts/verify-release.cjs')], { cwd: os.tmpdir(), maxBuffer: 8192 });
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { version: VERSION, sha256: env.pointer.sha256, files: 4 });
});

test('CLI failures expose a fixed code without paths, file contents, dependency values or credentials', async t => {
  const env = await fixture(t);
  await fs.writeFile(sourcePath(env, 'private-secret.json'), 'SECRET_PRIVATE_SOURCE_VALUE');
  await assert.rejects(execute(process.execPath, [SCRIPT, env.root], {
    env: { ...process.env, DISCORD_BOT_TOKEN: 'SECRET_SYNTHETIC_TOKEN' }, maxBuffer: 8192,
  }), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.deepEqual(JSON.parse(error.stderr), { error: 'RELEASE_SOURCE_INVALID' });
    assert.doesNotMatch(error.stderr, /SECRET|private-secret|pc-release-check|stack|Error:/);
    return true;
  });
});

test('the real builder embeds its explicit release ID and preserves older immutable packages', async t => {
  const env = await fixture(t);
  const build = await prepareBuilder(env);
  const previous = await fs.readFile(releasePath(env));
  const version = '2026.12.08.build-fixture';
  const result = await build(version);
  assert.equal(result.stderr, '');
  const pointer = JSON.parse(await fs.readFile(path.join(env.root, 'latest.json'), 'utf8'));
  const bytes = await fs.readFile(path.join(env.root, pointer.bundlePath));
  const bundle = JSON.parse(bytes);
  const metadata = bundle.files.find(file => file.path === 'release-info.json');
  assert.equal(pointer.version, version);
  assert.equal(bundle.version, version);
  assert.deepEqual(JSON.parse(metadata.content), { schema: 1, version });
  assert.equal(metadata.sha256, sha256(Buffer.from(metadata.content)));
  assert.equal(await fs.readFile(sourcePath(env, metadata.path), 'utf8'), metadata.content);
  assert.deepEqual(await fs.readFile(path.join(env.root, 'bootstrap.json')), bytes);
  assert.deepEqual(await fs.readFile(releasePath(env)), previous);
  assert.deepEqual(await verifyRelease(env.root), { version, sha256: pointer.sha256, files: 5 });
  await build(version);
  assert.deepEqual(await fs.readFile(path.join(env.root, pointer.bundlePath)), bytes);
  assert.deepEqual(await verifyRelease(env.root), { version, sha256: pointer.sha256, files: 5 });
});

test('failed build validation and immutable-ID conflicts never leave a new source identity behind', async t => {
  for (const existing of [false, true]) for (const kind of ['syntax', 'dependencies', 'immutable']) {
    const env = await fixture(t);
    const build = await prepareBuilder(env);
    const oldMetadata = JSON.stringify({ schema: 1, version: '2026.12.07.previous-build' }) + '\n';
    if (existing) await fs.writeFile(sourcePath(env, 'release-info.json'), oldMetadata);
    if (kind === 'syntax') await fs.writeFile(sourcePath(env, 'index.cjs'), 'function broken( {');
    if (kind === 'dependencies') {
      const pkg = JSON.parse(await fs.readFile(sourcePath(env, 'package.json'), 'utf8'));
      pkg.dependencies.alpha = '9.0.0';
      await fs.writeFile(sourcePath(env, 'package.json'), JSON.stringify(pkg));
    }
    const before = await Promise.all(['latest.json', 'bootstrap.json', env.pointer.bundlePath].map(name => fs.readFile(path.join(env.root, name))));
    await assert.rejects(build(kind === 'immutable' ? VERSION : '2026.12.08.failed-build'), error => {
      assert.equal(error.code, 1);
      if (kind === 'immutable') assert.match(error.stderr, /release ID is immutable/);
      return true;
    });
    const after = await Promise.all(['latest.json', 'bootstrap.json', env.pointer.bundlePath].map(name => fs.readFile(path.join(env.root, name))));
    assert.deepEqual(after, before, kind);
    if (existing) assert.equal(await fs.readFile(sourcePath(env, 'release-info.json'), 'utf8'), oldMetadata, kind);
    else await assert.rejects(fs.readFile(sourcePath(env, 'release-info.json')), { code: 'ENOENT' });
    await assert.rejects(fs.readFile(path.join(env.root, 'releases/2026.12.08.failed-build.json')), { code: 'ENOENT' });
  }
});

test('present release metadata must be valid and bound to the package even when every hash matches', async t => {
  for (const [content, code] of [
    ['{PRIVATE_BROKEN_METADATA', 'RELEASE_METADATA_INVALID'],
    [JSON.stringify({ schema: 2, version: VERSION }), 'RELEASE_METADATA_INVALID'],
    [JSON.stringify({ schema: 1, version: VERSION, secret: 'PRIVATE_VALUE' }), 'RELEASE_METADATA_INVALID'],
    [JSON.stringify({ schema: 1, version: '../PRIVATE_VERSION' }), 'RELEASE_METADATA_INVALID'],
    [JSON.stringify({ schema: 1, version: VERSION }) + ' '.repeat(1025), 'RELEASE_METADATA_INVALID'],
    [JSON.stringify({ schema: 1, version: '2026.12.08.different' }), 'RELEASE_METADATA_MISMATCH'],
  ]) {
    const env = await fixture(t);
    await addMetadata(env, content);
    await rejectsCode(env.root, code);
  }
  const valid = await fixture(t);
  await addMetadata(valid, JSON.stringify({ schema: 1, version: VERSION }));
  assert.deepEqual(await verifyRelease(valid.root), { version: VERSION, sha256: valid.pointer.sha256, files: 5 });
});

test('a package containing the release loader cannot silently drop its embedded identity from source and bundle', async t => {
  const env = await fixture(t);
  const loader = { path: 'release-info.cjs', content: "throw new Error('VERIFIER_MUST_NOT_EXECUTE_THE_LOADER');\n" };
  loader.sha256 = sha256(Buffer.from(loader.content));
  env.bundle.files.push(loader);
  await fs.writeFile(sourcePath(env, loader.path), loader.content);
  await addMetadata(env, JSON.stringify({ schema: 1, version: VERSION }));
  assert.deepEqual(await verifyRelease(env.root), { version: VERSION, sha256: env.pointer.sha256, files: 6 });
  env.bundle.files = env.bundle.files.filter(file => file.path !== 'release-info.json');
  await fs.unlink(sourcePath(env, 'release-info.json'));
  await writeRelease(env);
  await rejectsCode(env.root, 'RELEASE_METADATA_INVALID');
});
