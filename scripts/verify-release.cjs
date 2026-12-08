'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { validatePointer, validateBundle, sha256, MAX_BUNDLE_BYTES } = require('../updater.cjs');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const MAX_POINTER_BYTES = 16 * 1024;
const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_SOURCE_FILES = 100;
const MAX_SOURCE_ENTRIES = 1000;
const MAX_SOURCE_DEPTH = 32;
const CODES = new Set(['INVALID_POINTER', 'INVALID_BUNDLE', 'RELEASE_ROOT_INVALID', 'RELEASE_READ_FAILED',
  'RELEASE_SYMLINK', 'RELEASE_FILE_INVALID', 'RELEASE_TOO_LARGE', 'RELEASE_CHANGED_DURING_CHECK',
  'RELEASE_SIZE_MISMATCH', 'RELEASE_HASH_MISMATCH', 'RELEASE_VERSION_MISMATCH', 'RELEASE_BOOTSTRAP_MISMATCH',
  'RELEASE_SOURCE_SET_MISMATCH', 'RELEASE_SOURCE_MISMATCH', 'RELEASE_SOURCE_INVALID',
  'RELEASE_DEPENDENCIES_MISMATCH', 'RELEASE_METADATA_INVALID', 'RELEASE_METADATA_MISMATCH', 'RELEASE_USAGE_INVALID']);
function failure(code) { return Object.assign(new Error(code), { code }); }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}
function noLink(stat) { if (stat.isSymbolicLink()) throw failure('RELEASE_SYMLINK'); }
async function directory(filename, snapshots, root = false) {
  const stat = await fs.lstat(filename, { bigint: true });
  noLink(stat);
  if (!stat.isDirectory()) throw failure(root ? 'RELEASE_ROOT_INVALID' : 'RELEASE_FILE_INVALID');
  snapshots.set(filename, stat);
}
async function readBounded(filename, maxBytes, snapshots) {
  const before = await fs.lstat(filename, { bigint: true });
  noLink(before);
  if (!before.isFile()) throw failure('RELEASE_FILE_INVALID');
  if (before.size > BigInt(maxBytes)) throw failure('RELEASE_TOO_LARGE');
  let handle;
  try { handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); }
  catch (error) { throw failure(error?.code === 'ELOOP' ? 'RELEASE_SYMLINK' : 'RELEASE_READ_FAILED'); }
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || !sameFile(before, opened)) throw failure('RELEASE_CHANGED_DURING_CHECK');
    // Read at most the checked size plus one byte. A file that grows during
    // verification cannot make readFile allocate an unbounded buffer.
    const bytes = Buffer.alloc(Number(opened.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = await handle.read(bytes, length, bytes.length - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length > maxBytes) throw failure('RELEASE_TOO_LARGE');
    if (length !== Number(opened.size) || !sameFile(opened, await handle.stat({ bigint: true }))) {
      throw failure('RELEASE_CHANGED_DURING_CHECK');
    }
    const after = await fs.lstat(filename, { bigint: true });
    noLink(after);
    if (!sameFile(opened, after)) throw failure('RELEASE_CHANGED_DURING_CHECK');
    snapshots.set(filename, after);
    return bytes.subarray(0, length);
  } finally { await handle.close(); }
}
function json(bytes, code) {
  const content = bytes.toString('utf8');
  if (!Buffer.from(content, 'utf8').equals(bytes)) throw failure(code);
  try { return JSON.parse(content); } catch { throw failure(code); }
}
async function sourceFiles(botDir, snapshots) {
  const files = new Map();
  let entries = 0;
  async function visit(dir, relative = '', depth = 0) {
    if (depth > MAX_SOURCE_DEPTH) throw failure('RELEASE_TOO_LARGE');
    await directory(dir, snapshots);
    const listing = await fs.opendir(dir, { bufferSize: 64 });
    try {
      for (let entry; (entry = await listing.read()) !== null;) {
        if (++entries > MAX_SOURCE_ENTRIES) throw failure('RELEASE_TOO_LARGE');
        const absolute = path.join(dir, entry.name);
        const stat = await fs.lstat(absolute, { bigint: true });
        noLink(stat);
        // Installed dependencies are outside the versioned source bundle.
        // Do not traverse them, execute them, or read their metadata.
        if (entry.name === 'node_modules' && stat.isDirectory()) continue;
        if (entry.name.startsWith('.') || /token|secret|credential|\.log$/i.test(entry.name)) throw failure('RELEASE_SOURCE_INVALID');
        const name = relative ? relative + '/' + entry.name : entry.name;
        if (stat.isDirectory()) { await visit(absolute, name, depth + 1); continue; }
        if (!stat.isFile() || !/\.(?:cjs|mjs|js|json)$/.test(name)) throw failure('RELEASE_SOURCE_INVALID');
        if (files.size >= MAX_SOURCE_FILES) throw failure('RELEASE_TOO_LARGE');
        files.set(name, absolute);
      }
    } finally { await listing.close(); }
  }
  await visit(botDir);
  return files;
}
function dependencyMap(value) {
  if (value === undefined) return [];
  if (!object(value)) throw failure('RELEASE_DEPENDENCIES_MISMATCH');
  const entries = Object.entries(value);
  if (entries.length > 1000 || entries.some(([name, spec]) => !name || typeof spec !== 'string' || !spec)) {
    throw failure('RELEASE_DEPENDENCIES_MISMATCH');
  }
  return entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
}
function dependencyConsistency(bundle) {
  const pkg = json(Buffer.from(bundle.files.find(file => file.path === 'package.json').content), 'RELEASE_DEPENDENCIES_MISMATCH');
  const lock = json(Buffer.from(bundle.files.find(file => file.path === 'package-lock.json').content), 'RELEASE_DEPENDENCIES_MISMATCH');
  const root = lock?.packages?.[''];
  if (!object(pkg) || !object(lock) || ![2, 3].includes(lock.lockfileVersion) || !object(lock.packages) || !object(root) ||
      typeof pkg.name !== 'string' || !pkg.name || typeof pkg.version !== 'string' || !pkg.version ||
      lock.name !== pkg.name || root.name !== pkg.name || lock.version !== pkg.version || root.version !== pkg.version) {
    throw failure('RELEASE_DEPENDENCIES_MISMATCH');
  }
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    if (JSON.stringify(dependencyMap(pkg[field])) !== JSON.stringify(dependencyMap(root[field]))) {
      throw failure('RELEASE_DEPENDENCIES_MISMATCH');
    }
  }
  // npm ci remains responsible for complete dependency-tree resolution. Check
  // that required direct entries exist and that this project's exact pins do
  // not disagree with the recorded direct package version.
  for (const [name, spec] of [...dependencyMap(pkg.dependencies), ...dependencyMap(pkg.devDependencies)]) {
    if (Object.hasOwn(pkg.optionalDependencies || {}, name)) continue;
    const locked = lock.packages['node_modules/' + name];
    if (!object(locked) || (/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(spec) && locked.version !== spec)) {
      throw failure('RELEASE_DEPENDENCIES_MISMATCH');
    }
  }
}
function metadataConsistency(bundle) {
  const file = bundle.files.find(item => item.path === 'release-info.json');
  // Historical packages predate both the loader and metadata. Once the loader
  // is present, removing its identity from source and bundle is not compatible.
  if (!file) {
    if (bundle.files.some(item => item.path === 'release-info.cjs')) throw failure('RELEASE_METADATA_INVALID');
    return;
  }
  if (Buffer.byteLength(file.content, 'utf8') > 1024) throw failure('RELEASE_METADATA_INVALID');
  const value = json(Buffer.from(file.content, 'utf8'), 'RELEASE_METADATA_INVALID');
  if (!object(value) || Object.keys(value).length !== 2 || value.schema !== 1 ||
      typeof value.version !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value.version)) {
    throw failure('RELEASE_METADATA_INVALID');
  }
  if (value.version !== bundle.version) throw failure('RELEASE_METADATA_MISMATCH');
}
async function verifyRelease(root = DEFAULT_ROOT) {
  try {
    if (typeof root !== 'string' || !root) throw failure('RELEASE_ROOT_INVALID');
    root = path.resolve(root);
    const snapshots = new Map();
    await directory(root, snapshots, true);
    const pointer = validatePointer(json(await readBounded(path.join(root, 'latest.json'), MAX_POINTER_BYTES, snapshots), 'INVALID_POINTER'));
    await directory(path.join(root, 'releases'), snapshots);
    const bytes = await readBounded(path.join(root, pointer.bundlePath), MAX_BUNDLE_BYTES, snapshots);
    if (bytes.length !== pointer.bytes) throw failure('RELEASE_SIZE_MISMATCH');
    if (sha256(bytes) !== pointer.sha256) throw failure('RELEASE_HASH_MISMATCH');
    const bundle = validateBundle(json(bytes, 'INVALID_BUNDLE'));
    if (bundle.version !== pointer.version) throw failure('RELEASE_VERSION_MISMATCH');
    metadataConsistency(bundle);
    const bootstrap = await readBounded(path.join(root, 'bootstrap.json'), MAX_BUNDLE_BYTES, snapshots);
    if (!bootstrap.equals(bytes)) throw failure('RELEASE_BOOTSTRAP_MISMATCH');
    const sources = await sourceFiles(path.join(root, 'bot'), snapshots);
    if (sources.size !== bundle.files.length || bundle.files.some(file => !sources.has(file.path))) {
      throw failure('RELEASE_SOURCE_SET_MISMATCH');
    }
    let sourceBytes = 0;
    for (const file of bundle.files) {
      const source = await readBounded(sources.get(file.path), MAX_SOURCE_BYTES, snapshots);
      sourceBytes += source.length;
      if (sourceBytes > MAX_BUNDLE_BYTES) throw failure('RELEASE_TOO_LARGE');
      if (!source.equals(Buffer.from(file.content, 'utf8'))) throw failure('RELEASE_SOURCE_MISMATCH');
    }
    dependencyConsistency(bundle);
    // Detect ordinary concurrent edits, replacements, deletions and new source
    // entries. Verification assumes the same stable checkout used by CI.
    for (const [filename, before] of snapshots) {
      const after = await fs.lstat(filename, { bigint: true });
      noLink(after);
      if (!sameFile(before, after)) throw failure('RELEASE_CHANGED_DURING_CHECK');
    }
    return { version: pointer.version, sha256: pointer.sha256, files: bundle.files.length };
  } catch (error) {
    throw failure(CODES.has(error?.code) ? error.code : 'RELEASE_READ_FAILED');
  }
}

if (require.main === module) {
  const run = process.argv.length > 3 ? Promise.reject(failure('RELEASE_USAGE_INVALID')) : verifyRelease(process.argv[2] || DEFAULT_ROOT);
  run.then(result => { process.stdout.write(JSON.stringify(result) + '\n'); }, error => {
    process.stderr.write(JSON.stringify({ error: CODES.has(error?.code) ? error.code : 'RELEASE_READ_FAILED' }) + '\n');
    process.exitCode = 1;
  });
}

module.exports = { verifyRelease };
