'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, fork } = require('node:child_process');

const POINTER_URL = 'https://api.github.com/repos/sw8tx/pet-crackers-discord-bot/contents/latest.json?ref=main';
const RELEASE_ROOT = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/';
const MAX_BUNDLE_BYTES = 2 * 1024 * 1024;
const MAX_POINTER_BYTES = 16 * 1024;
const HASH_RE = /^[a-f0-9]{64}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_PART_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const MAX_CACHE_ENTRIES = 10000;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

function retentionCount(value) {
  if (value === undefined || value === '' || value === 0 || value === '0') return 0;
  if (!['string', 'number'].includes(typeof value)) return null;
  return /^(?:[2-9]|10)$/.test(String(value)) ? Number(value) : null;
}
function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.nlink === b.nlink &&
    a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
function sameDirectory(a, b) {
  return a.isDirectory() && b.isDirectory() && !b.isSymbolicLink() &&
    a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}
async function cacheFile(filename, limit) {
  const before = await fs.lstat(filename, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size > BigInt(limit)) throw failure('CACHE_UNVERIFIED');
  const handle = await fs.open(filename, fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW || 0));
  try {
    if (!sameFile(before, await handle.stat({ bigint: true }))) throw failure('CACHE_UNVERIFIED');
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== Number(before.size) || length > limit || !sameFile(before, await handle.stat({ bigint: true })) ||
        !sameFile(before, await fs.lstat(filename, { bigint: true }))) throw failure('CACHE_UNVERIFIED');
    return { bytes: buffer.subarray(0, length), stat: before };
  } finally { await handle.close(); }
}
// Only code, its exact release and npm's reproducible dependency tree belong to
// a version cache. A digest made before the first bot launch detects later data
// or manual additions, including additions inside node_modules. Legacy installs
// have no such ownership evidence and are deliberately never pruned.
async function cacheTree(directory, bundle, guard = () => true, budget = { bytes: 0, entries: 0 }) {
  const allowedFiles = new Map(bundle.files.map(file => [file.path, file.sha256]));
  allowedFiles.set('release.json', null);
  const allowedDirectories = new Set(['node_modules']);
  for (const filename of allowedFiles.keys()) {
    const parts = filename.split('/');
    for (let i = 1; i < parts.length; i++) allowedDirectories.add(parts.slice(0, i).join('/'));
  }
  const digest = crypto.createHash('sha256');
  const entries = [];
  const seen = new Set();
  let bytes = 0;
  async function visit(relative, depth) {
    if (!guard() || entries.length >= MAX_CACHE_ENTRIES || budget.entries++ >= 40000 || depth > 30) throw failure('CACHE_UNVERIFIED');
    const filename = path.join(directory, relative);
    const stat = await fs.lstat(filename, { bigint: true });
    if (stat.isSymbolicLink()) throw failure('CACHE_UNVERIFIED');
    const dependency = relative === 'node_modules' || relative.startsWith('node_modules/');
    if (stat.isDirectory()) {
      if (relative && !dependency && !allowedDirectories.has(relative)) throw failure('CACHE_UNVERIFIED');
      entries.push({ relative, stat });
      digest.update(JSON.stringify([relative, 'directory']) + '\n');
      const names = [];
      for await (const item of await fs.opendir(filename)) {
        if (names.length >= MAX_CACHE_ENTRIES) throw failure('CACHE_UNVERIFIED');
        if (relative || item.name !== 'installed.json') names.push(item.name);
      }
      for (const name of names.sort()) await visit(relative ? relative + '/' + name : name, depth + 1);
      if (!sameFile(stat, await fs.lstat(filename, { bigint: true }))) throw failure('CACHE_UNVERIFIED');
    } else {
      if (!dependency && !allowedFiles.has(relative)) throw failure('CACHE_UNVERIFIED');
      const file = await cacheFile(filename, Math.min(MAX_CACHE_BYTES - bytes, 256 * 1024 * 1024 - budget.bytes));
      if (!sameFile(stat, file.stat)) throw failure('CACHE_UNVERIFIED');
      bytes += file.bytes.length;
      budget.bytes += file.bytes.length;
      const hash = sha256(file.bytes);
      if (allowedFiles.get(relative) && allowedFiles.get(relative) !== hash) throw failure('CACHE_UNVERIFIED');
      seen.add(relative);
      entries.push({ relative, stat });
      digest.update(JSON.stringify([relative, 'file', file.bytes.length, hash]) + '\n');
    }
  }
  await visit('', 0);
  if ([...allowedFiles.keys()].some(filename => !seen.has(filename))) throw failure('CACHE_UNVERIFIED');
  return { digest: digest.digest('hex'), entries, bytes };
}

function failure(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}
function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function parseJson(bytes, code) {
  try { return JSON.parse(Buffer.isBuffer(bytes) ? bytes.toString('utf8') : bytes); }
  catch { throw failure(code); }
}
function validatePointer(value) {
  if (!value || value.schema !== 1 || typeof value.version !== 'string' ||
      !VERSION_RE.test(value.version) || !HASH_RE.test(value.sha256 || '') ||
      value.bundlePath !== 'releases/' + value.version + '.json' ||
      !Number.isSafeInteger(value.bytes) || value.bytes < 1 || value.bytes > MAX_BUNDLE_BYTES) {
    throw failure('INVALID_POINTER');
  }
  return value;
}
function validateBundle(value) {
  if (!value || value.schema !== 1 || typeof value.version !== 'string' ||
      !VERSION_RE.test(value.version) || value.entryPoint !== 'index.cjs' ||
      !Array.isArray(value.files) || value.files.length < 3 || value.files.length > 100) {
    throw failure('INVALID_BUNDLE');
  }
  const seen = new Set();
  let total = 0;
  for (const file of value.files) {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string' ||
        !HASH_RE.test(file.sha256 || '') || file.path.length > 240) throw failure('INVALID_BUNDLE');
    const parts = file.path.split('/');
    if (parts.some(part => !SAFE_PART_RE.test(part) || part === '.' || part === '..' || part.endsWith('.') ||
        /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part) ||
        ['node_modules', 'secrets', 'versions'].includes(part.toLowerCase())) ||
        file.path.includes('\\') || !/\.(cjs|mjs|js|json|txt|md)$/i.test(file.path) ||
        ['release.json', 'installed.json', 'current.json', 'runner-status.json'].includes(file.path.toLowerCase()) ||
        seen.has(file.path.toLowerCase())) throw failure('INVALID_BUNDLE');
    seen.add(file.path.toLowerCase());
    const bytes = Buffer.from(file.content, 'utf8');
    total += bytes.length;
    if (bytes.length > MAX_BUNDLE_BYTES || total > MAX_BUNDLE_BYTES ||
        sha256(bytes) !== file.sha256) throw failure('INVALID_BUNDLE');
  }
  for (const name of ['index.cjs', 'package.json', 'package-lock.json']) {
    if (!value.files.some(file => file.path === name)) throw failure('INVALID_BUNDLE');
  }
  const packageJson = parseJson(value.files.find(file => file.path === 'package.json').content, 'INVALID_BUNDLE');
  const lock = parseJson(value.files.find(file => file.path === 'package-lock.json').content, 'INVALID_BUNDLE');
  if (!packageJson || typeof packageJson !== 'object' || !lock || typeof lock !== 'object' ||
      ![1, 2, 3].includes(lock.lockfileVersion)) throw failure('INVALID_BUNDLE');
  return value;
}
function cleanEnvironment(source = process.env) {
  const result = {};
  for (const [key, value] of Object.entries(source)) {
    if (key.toUpperCase() !== 'DISCORD_BOT_TOKEN' && value !== undefined) result[key] = value;
  }
  return result;
}
async function atomicJson(filename, value) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = filename + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, filename); break; }
      catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 25 * 2 ** attempt));
      }
    }
  } finally { await fs.unlink(temporary).catch(() => {}); }
}
async function readJsonFile(filename, maxBytes = 32768) {
  const stat = await fs.stat(filename);
  if (!stat.isFile() || stat.size > maxBytes) throw failure('INVALID_LOCAL_STATE');
  return parseJson(await fs.readFile(filename), 'INVALID_LOCAL_STATE');
}
function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}
async function readBounded(response, maxBytes) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw failure('DOWNLOAD_TOO_LARGE');
  if (!response.body?.getReader) {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxBytes) throw failure('DOWNLOAD_TOO_LARGE');
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) throw failure('DOWNLOAD_TOO_LARGE');
      chunks.push(Buffer.from(part.value));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}
function command(commandPath, args, options = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(commandPath, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: 'ignore',
      shell: false,
    });
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve();
    };
    const abort = () => { child.kill('SIGTERM'); finish(failure('OPERATION_ABORTED')); };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(failure(options.errorCode || 'COMMAND_FAILED'));
    }, options.timeoutMs || 120000);
    child.once('error', () => finish(failure(options.errorCode || 'COMMAND_FAILED')));
    child.once('close', code => finish(code === 0 ? null : failure(options.errorCode || 'COMMAND_FAILED')));
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
  });
}
async function defaultInstall(directory, options) {
  const args = ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
  if (process.platform === 'win32') {
    const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (!fsSync.existsSync(npmCli)) throw failure('NPM_NOT_FOUND');
    return command(process.execPath, [npmCli, ...args], { ...options, cwd: directory, errorCode: 'INSTALL_FAILED' });
  }
  return command('npm', args, { ...options, cwd: directory, errorCode: 'INSTALL_FAILED' });
}
function defaultDataDir() {
  const parent = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return process.env.PET_CRACKERS_DATA_DIR || path.join(parent, 'PetCrackersBot');
}

class BotUpdater {
  constructor(options = {}) {
    this.dataDir = path.resolve(options.dataDir || defaultDataDir());
    const configuredLockDirectory = options.lockDirectory === undefined ? process.env.PET_CRACKERS_LOCK_DIR : options.lockDirectory;
    this.hasExplicitLockDirectory = configuredLockDirectory !== undefined;
    if (this.hasExplicitLockDirectory && (typeof configuredLockDirectory !== 'string' ||
        !configuredLockDirectory || configuredLockDirectory.trim() !== configuredLockDirectory ||
        configuredLockDirectory.includes('\0') || !path.isAbsolute(configuredLockDirectory))) {
      throw failure('LOCK_DIRECTORY_INVALID');
    }
    this.lockDirectory = this.hasExplicitLockDirectory ? path.resolve(configuredLockDirectory) : this.dataDir;
    if (this.hasExplicitLockDirectory && this.lockDirectory === path.parse(this.lockDirectory).root) {
      throw failure('LOCK_DIRECTORY_INVALID');
    }
    this.lockPath = path.join(this.lockDirectory, 'updater.lock');
    this.bootstrapPath = path.resolve(options.bootstrapPath || path.join(__dirname, 'bootstrap.json'));
    this.token = options.token === undefined ? (process.env.DISCORD_BOT_TOKEN || '').trim() : options.token;
    this.baseEnvironment = cleanEnvironment(options.environment || process.env);
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.install = options.install || defaultInstall;
    this.writeCurrent = options.writeCurrent || (value => atomicJson(path.join(this.dataDir, 'current.json'), value));
    this.forkImpl = options.forkImpl || fork;
    this.logger = options.logger || (message => console.log('[Pet Crackers] ' + message));
    const configuredRetention = options.retainVersions === undefined ? process.env.PET_CRACKERS_RETAIN_VERSIONS : options.retainVersions;
    this.retainVersions = retentionCount(configuredRetention);
    if (this.retainVersions === null) {
      this.retainVersions = 0;
      this.log('Ungueltige Cache-Aufbewahrung; vorhandene Versionen bleiben erhalten.');
    }
    this.previousHash = undefined;
    this.retentionStateValid = true;
    this.pollMs = options.pollMs || 180000;
    this.readyTimeoutMs = options.readyTimeoutMs || 60000;
    this.stopTimeoutMs = options.stopTimeoutMs || 7000;
    this.crashBaseMs = options.crashBaseMs || 5000;
    this.crashMaxMs = options.crashMaxMs || 60000;
    this.stopPollMs = options.stopPollMs || 1000;
    this.startedAt = new Date().toISOString();
    this.abortController = new AbortController();
    this.current = null;
    this.record = null;
    this.blocked = new Set();
    this.stopping = false;
    this.transitioning = false;
    this.crashCount = 0;
    this.checkFailures = 0;
    this.statusWrites = Promise.resolve();
    this.status = {
      schema: 1, state: 'starting', pid: process.pid, botPid: null, version: null,
      targetVersion: null, discordConnected: false, updatedAt: this.startedAt,
      lastCheckAt: null, nextCheckAt: null, lastError: null,
    };
  }
  log(message) {
    // All callers pass fixed lifecycle messages; bot stdout/stderr is not forwarded.
    this.logger(message);
  }
  setStatus(update) {
    Object.assign(this.status, update, { updatedAt: new Date().toISOString() });
    const snapshot = { ...this.status };
    this.statusWrites = this.statusWrites
      .catch(() => {})
      .then(() => atomicJson(path.join(this.dataDir, 'runner-status.json'), snapshot))
      .catch(() => { this.log('Statusdatei konnte nicht geschrieben werden.'); });
    return this.statusWrites;
  }
  settledState() {
    return this.record && !this.record.exited && this.record.connected ? 'online' : 'offline';
  }
  async acquireLock() {
    await fs.mkdir(path.join(this.dataDir, 'versions'), { recursive: true });
    // Container hosts may explicitly put only this process lock on an ephemeral
    // filesystem. Durable feature data stays in dataDir. Cross-container
    // exclusion still requires a single volume writer at the hosting layer.
    if (this.hasExplicitLockDirectory) {
      let directory;
      try {
        await fs.mkdir(this.lockDirectory, { recursive: true, mode: 0o700 });
        directory = await fs.lstat(this.lockDirectory);
      } catch { throw failure('LOCK_DIRECTORY_UNAVAILABLE'); }
      if (!directory.isDirectory() || directory.isSymbolicLink()) throw failure('LOCK_DIRECTORY_INVALID');
    }
    this.lockNonce = crypto.randomBytes(16).toString('hex');
    const filename = this.lockPath;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle = await fs.open(filename, 'wx', 0o600);
        await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: this.startedAt, nonce: this.lockNonce }));
        await handle.close();
        this.hasLock = true;
        return;
      } catch (error) {
        if (error.code !== 'EEXIST') throw failure('LOCK_FAILED');
        let previous;
        try { previous = await readJsonFile(filename, 4096); }
        catch { throw failure('LOCK_INVALID'); }
        if (isProcessAlive(previous.pid)) throw failure('ALREADY_RUNNING');
        await fs.unlink(filename).catch(() => {});
      }
    }
    throw failure('LOCK_FAILED');
  }
  async releaseLock() {
    if (!this.hasLock) return;
    const filename = this.lockPath;
    try {
      const lock = await readJsonFile(filename, 4096);
      if (lock.pid === process.pid && lock.nonce === this.lockNonce) await fs.unlink(filename);
    } catch {}
    this.hasLock = false;
  }
  async loadBlocked() {
    try {
      const value = await readJsonFile(path.join(this.dataDir, 'blocked-releases.json'));
      if (Array.isArray(value.sha256)) this.blocked = new Set(value.sha256.filter(hash => HASH_RE.test(hash)).slice(-20));
    } catch {}
  }
  async blockRelease(hash) {
    if (!HASH_RE.test(hash)) return;
    this.blocked.add(hash);
    this.blocked = new Set([...this.blocked].slice(-20));
    await atomicJson(path.join(this.dataDir, 'blocked-releases.json'), { schema: 1, sha256: [...this.blocked] });
  }
  async fetchBytes(url, maxBytes) {
    const releasePath = url.startsWith(RELEASE_ROOT) ? url.slice(RELEASE_ROOT.length) : '';
    if (url !== POINTER_URL && !/^releases\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.json$/.test(releasePath)) throw failure('UNSAFE_DOWNLOAD_URL');
    const response = await this.fetchImpl(url, {
      method: 'GET', redirect: 'error',
      headers: { Accept: 'application/vnd.github.raw+json', 'User-Agent': 'PetCrackersBot-Updater/1' },
      signal: AbortSignal.any([this.abortController.signal, AbortSignal.timeout(20000)]),
    });
    if (response.url && response.url !== url) throw failure('UNSAFE_DOWNLOAD_URL');
    if (!response.ok) throw failure(response.status === 403 || response.status === 429 ? 'UPDATE_RATE_LIMITED' : 'UPDATE_UNAVAILABLE');
    return readBounded(response, maxBytes);
  }
  async verifyInstalled(hash) {
    if (!HASH_RE.test(hash)) throw failure('INVALID_LOCAL_STATE');
    const directory = path.join(this.dataDir, 'versions', hash);
    const bytes = await fs.readFile(path.join(directory, 'release.json'));
    if (bytes.length > MAX_BUNDLE_BYTES || sha256(bytes) !== hash) throw failure('INVALID_LOCAL_STATE');
    const bundle = validateBundle(parseJson(bytes, 'INVALID_BUNDLE'));
    const installed = await readJsonFile(path.join(directory, 'installed.json'), 4096);
    if (installed.sha256 !== hash) throw failure('INVALID_LOCAL_STATE');
    for (const file of bundle.files) {
      const filename = path.join(directory, ...file.path.split('/'));
      const stat = await fs.lstat(filename);
      if (!stat.isFile() || stat.isSymbolicLink() || sha256(await fs.readFile(filename)) !== file.sha256) {
        throw failure('INVALID_LOCAL_STATE');
      }
    }
    const dependencies = parseJson(bundle.files.find(file => file.path === 'package.json').content, 'INVALID_BUNDLE').dependencies;
    if (dependencies && Object.keys(dependencies).length && !(await fs.stat(path.join(directory, 'node_modules')).catch(() => null))?.isDirectory()) {
      throw failure('INVALID_LOCAL_STATE');
    }
    return { version: bundle.version, sha256: hash, directory, entryPoint: bundle.entryPoint };
  }
  async pruneInstalledCaches(record, previousRecord) {
    // Called only inside the successful activation, with its transition lock
    // still held. Startup, rollback and crash recovery never prune caches.
    const currentHash = this.current?.sha256;
    const previousHash = this.previousHash;
    const versions = path.join(this.dataDir, 'versions');
    const currentPath = path.join(this.dataDir, 'current.json');
    const eligible = () => this.retainVersions >= 2 && this.retentionStateValid && this.hasLock &&
      this.transitioning && !this.stopping && this.record === record && record &&
      !record.exited && !record.expectedStop && !record.stopUnconfirmed && record.connected &&
      previousRecord?.exited && this.current?.sha256 === currentHash &&
      record.release.sha256 === currentHash && this.previousHash === previousHash &&
      HASH_RE.test(previousHash || '') && previousHash !== currentHash;
    if (!eligible()) return;
    const root = await fs.lstat(versions, { bigint: true });
    if (!root.isDirectory() || root.isSymbolicLink() ||
        await fs.realpath(versions) !== path.join(await fs.realpath(this.dataDir), 'versions')) return;
    const currentFile = await cacheFile(currentPath, 4096);
    const saved = parseJson(currentFile.bytes, 'CACHE_UNVERIFIED');
    if (saved.schema !== 1 || saved.sha256 !== currentHash || saved.version !== this.current.version ||
        saved.previousSha256 !== previousHash) return;
    const stillCurrent = () => eligible() &&
      sameDirectory(root, fsSync.lstatSync(versions, { bigint: true })) &&
      sameFile(currentFile.stat, fsSync.lstatSync(currentPath, { bigint: true }));
    const protectedHashes = new Set([currentHash, previousHash, record.release.sha256, previousRecord.release.sha256]);
    const names = [];
    for await (const item of await fs.opendir(versions)) {
      if (names.length >= 64) return;
      names.push(item.name);
    }
    const candidates = [];
    const budget = { bytes: 0, entries: 0 };
    for (const hash of names) {
      if (!stillCurrent()) return;
      if (!HASH_RE.test(hash) || protectedHashes.has(hash)) continue;
      const directory = path.join(versions, hash);
      try {
        const stat = await fs.lstat(directory, { bigint: true });
        if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
        const marker = await cacheFile(path.join(directory, 'installed.json'), 4096);
        const installed = parseJson(marker.bytes, 'CACHE_UNVERIFIED');
        if (!installed || installed.schema !== 1 || installed.sha256 !== hash || !HASH_RE.test(installed.cacheSha256 || '') ||
            Object.keys(installed).some(key => !['schema', 'sha256', 'installedAt', 'cacheSha256'].includes(key)) ||
            typeof installed.installedAt !== 'string' || !Number.isFinite(Date.parse(installed.installedAt)) ||
            new Date(installed.installedAt).toISOString() !== installed.installedAt) continue;
        const release = await cacheFile(path.join(directory, 'release.json'), MAX_BUNDLE_BYTES);
        if (sha256(release.bytes) !== hash) continue;
        const bundle = validateBundle(parseJson(release.bytes, 'CACHE_UNVERIFIED'));
        const tree = await cacheTree(directory, bundle, eligible, budget);
        if (tree.digest !== installed.cacheSha256 || !sameFile(stat, tree.entries[0].stat)) continue;
        tree.entries.push({ relative: 'installed.json', stat: marker.stat });
        candidates.push({ hash, directory, tree, installedAt: installed.installedAt });
      } catch { /* Unknown, changed, foreign or inaccessible content is retained. */ }
      if (budget.bytes >= 256 * 1024 * 1024 || budget.entries >= 40000) return;
    }
    candidates.sort((a, b) => b.installedAt.localeCompare(a.installedAt) || a.hash.localeCompare(b.hash));
    for (const candidate of candidates.slice(Math.max(0, this.retainVersions - protectedHashes.size))) {
      if (!stillCurrent()) return;
      const { directory, tree } = candidate;
      // Recheck the whole snapshot before the first unlink. There is no recursive
      // rm: an unrecognized new entry is never swept up by directory removal.
      if (tree.entries.some(entry => !sameFile(entry.stat, fsSync.lstatSync(path.join(directory, entry.relative), { bigint: true })))) continue;
      const directories = new Map(tree.entries.filter(entry => entry.stat.isDirectory()).map(entry => [entry.relative, entry.stat]));
      const files = tree.entries.filter(entry => entry.stat.isFile()).sort((a, b) =>
        Number(['installed.json', 'release.json'].includes(a.relative)) - Number(['installed.json', 'release.json'].includes(b.relative)));
      for (const entry of [...files, ...tree.entries.filter(entry => entry.stat.isDirectory()).reverse()]) {
        if (!stillCurrent()) return;
        for (let parent = entry.stat.isDirectory() ? entry.relative : path.posix.dirname(entry.relative); ; parent = path.posix.dirname(parent)) {
          const relative = parent === '.' ? '' : parent;
          if (!sameDirectory(directories.get(relative), fsSync.lstatSync(path.join(directory, relative), { bigint: true }))) throw failure('CACHE_UNVERIFIED');
          if (!relative) break;
        }
        const filename = path.join(directory, entry.relative);
        if (entry.stat.isFile()) {
          if (!sameFile(entry.stat, fsSync.lstatSync(filename, { bigint: true }))) throw failure('CACHE_UNVERIFIED');
          await fs.unlink(filename);
        } else await fs.rmdir(filename);
      }
    }
  }
  async stageBundle(bytes, pointer = null) {
    if (bytes.length > MAX_BUNDLE_BYTES) throw failure('INVALID_BUNDLE');
    const hash = sha256(bytes);
    if (pointer && (hash !== pointer.sha256 || bytes.length !== pointer.bytes)) throw failure('INVALID_BUNDLE');
    const bundle = validateBundle(parseJson(bytes, 'INVALID_BUNDLE'));
    if (pointer && bundle.version !== pointer.version) throw failure('INVALID_BUNDLE');
    try { return await this.verifyInstalled(hash); } catch {}
    const directory = path.join(this.dataDir, 'versions', hash);
    const stage = path.join(this.dataDir, 'versions', 'staging-' + crypto.randomBytes(10).toString('hex'));
    await fs.mkdir(stage, { recursive: true });
    try {
      for (const file of bundle.files) {
        const filename = path.join(stage, ...file.path.split('/'));
        await fs.mkdir(path.dirname(filename), { recursive: true });
        await fs.writeFile(filename, file.content, { encoding: 'utf8', mode: 0o600 });
      }
      for (const file of bundle.files.filter(file => /\.(cjs|mjs|js)$/i.test(file.path))) {
        await command(process.execPath, ['--check', path.join(stage, ...file.path.split('/'))], {
          cwd: stage, env: this.baseEnvironment, signal: this.abortController.signal,
          timeoutMs: 20000, errorCode: 'INVALID_BUNDLE',
        });
      }
      if (this.stopping) throw failure('OPERATION_ABORTED');
      await this.install(stage, { env: { ...this.baseEnvironment }, signal: this.abortController.signal });
      if (this.stopping) throw failure('OPERATION_ABORTED');
      await fs.writeFile(path.join(stage, 'release.json'), bytes, { mode: 0o600 });
      let cacheSha256;
      if (this.retainVersions) {
        try { cacheSha256 = (await cacheTree(stage, bundle, () => !this.stopping)).digest; }
        catch { this.log('Cache konnte nicht eindeutig geprueft werden; diese Version bleibt von der Aufbewahrung ausgenommen.'); }
      }
      await atomicJson(path.join(stage, 'installed.json'), {
        schema: 1, sha256: hash, installedAt: new Date().toISOString(), ...(cacheSha256 ? { cacheSha256 } : {}),
      });
      if (this.stopping) throw failure('OPERATION_ABORTED');
      // Only a directory derived from this validated hash is replaced. Never touch secrets.
      await fs.rm(directory, { recursive: true, force: true });
      await fs.rename(stage, directory);
      return { version: bundle.version, sha256: hash, directory, entryPoint: bundle.entryPoint };
    } finally { await fs.rm(stage, { recursive: true, force: true }).catch(() => {}); }
  }
  async loadCurrent() {
    try {
      const saved = await readJsonFile(path.join(this.dataDir, 'current.json'), 4096);
      if (saved.schema !== 1) return null;
      const release = await this.verifyInstalled(saved.sha256);
      if (release.version !== saved.version) return null;
      this.previousHash = saved.previousSha256;
      if (saved.previousSha256 !== undefined && (typeof saved.previousSha256 !== 'string' ||
          !HASH_RE.test(saved.previousSha256) || saved.previousSha256 === saved.sha256)) this.retentionStateValid = false;
      return release;
    } catch { return null; }
  }
  async launch(release) {
    if (this.stopping) throw failure('OPERATION_ABORTED');
    // A kill request is not proof of process termination. This is the last
    // invariant before every fork, including rollback and crash recovery.
    if (this.record && !this.record.exited) throw failure('BOT_STOP_UNCONFIRMED');
    const child = this.forkImpl(path.join(release.directory, release.entryPoint), [], {
      cwd: release.directory,
      env: { ...this.baseEnvironment, DISCORD_BOT_TOKEN: this.token },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    const record = {
      child, release, expectedStop: false, exited: false, connected: false,
      beganAt: Date.now(), exitCode: null,
    };
    this.record = record;
    void this.setStatus({ state: 'starting', botPid: child.pid || null, targetVersion: release.version, discordConnected: false });
    // Drain output without logging it: a future release cannot accidentally print its token into updater logs.
    child.stdout?.resume();
    child.stderr?.resume();
    record.closed = new Promise(resolve => { record.resolveClosed = resolve; });
    const ready = new Promise((resolve, reject) => {
      record.readyResolve = resolve;
      record.readyReject = reject;
      record.readyTimer = setTimeout(() => reject(failure('BOT_READY_TIMEOUT')), this.readyTimeoutMs);
    });
    child.on('message', message => {
      if (record.exited || record.expectedStop || this.stopping || this.record !== record) return;
      if (message?.type === 'bot-ready') {
        record.connected = true;
        clearTimeout(record.readyTimer);
        record.readyResolve();
        if (!this.transitioning) this.setStatus({ state: 'online', discordConnected: true, botPid: child.pid || null, lastError: null });
      } else if (message?.type === 'bot-offline') {
        record.connected = false;
        this.setStatus({ state: 'offline', discordConnected: false });
      }
    });
    child.once('error', () => record.readyReject(failure('BOT_START_FAILED')));
    child.once('close', code => {
      clearTimeout(record.readyTimer);
      record.exited = true;
      record.connected = false;
      record.exitCode = code;
      record.readyReject(failure(code === 78 ? 'TOKEN_REJECTED' : 'BOT_EXITED'));
      record.resolveClosed();
      if (this.record === record && (!record.expectedStop || record.stopUnconfirmed) && !this.stopping) {
        this.setStatus({ state: 'offline', botPid: null, discordConnected: false, lastError: code === 78 ? 'TOKEN_REJECTED' : 'BOT_EXITED' });
        if (!this.transitioning && code !== 78) this.scheduleRecovery(record);
      }
    });
    try {
      await ready;
      if (record.exited || this.stopping) throw failure('BOT_EXITED');
      return record;
    } catch (error) {
      await this.stopRecord(record);
      throw error;
    }
  }
  async stopRecord(record) {
    if (!record || record.exited) return;
    if (record.stopUnconfirmed) throw failure('BOT_STOP_UNCONFIRMED');
    if (record.stopPromise) return record.stopPromise;
    record.stopPromise = this.performRecordStop(record);
    try { await record.stopPromise; }
    finally { record.stopPromise = null; }
  }
  async performRecordStop(record) {
    record.expectedStop = true;
    clearTimeout(record.readyTimer);
    record.readyReject?.(failure('OPERATION_ABORTED'));
    try {
      if (record.child.connected) record.child.send({ type: 'bot-stop' }, () => {});
      else record.child.kill('SIGTERM');
    } catch {
      try { record.child.kill('SIGTERM'); } catch { /* Await authoritative close. */ }
    }
    let timer;
    await Promise.race([
      record.closed,
      new Promise(resolve => { timer = setTimeout(resolve, this.stopTimeoutMs); }),
    ]);
    clearTimeout(timer);
    if (!record.exited) {
      try { record.child.kill('SIGKILL'); } catch { /* Await authoritative close. */ }
      let forcedTimer;
      await Promise.race([
        record.closed,
        new Promise(resolve => { forcedTimer = setTimeout(resolve, 1000); }),
      ]);
      clearTimeout(forcedTimer);
    }
    if (!record.exited) {
      record.stopUnconfirmed = true;
      throw failure('BOT_STOP_UNCONFIRMED');
    }
  }
  async reportUnconfirmedStop(record) {
    await this.setStatus({
      state: 'error', version: this.current?.version || null,
      targetVersion: record?.release.version !== this.current?.version ? record?.release.version || null : null,
      botPid: record && !record.exited ? record.child.pid || null : null,
      discordConnected: Boolean(record && !record.exited && record.connected), lastError: 'BOT_STOP_UNCONFIRMED',
    });
    this.log('Das Ende des bisherigen Bot-Prozesses ist noch nicht bestaetigt. Es wird kein zweiter Bot gestartet.');
  }
  async activate(release, { update = true } = {}) {
    while (this.transitioning && !this.stopping) await new Promise(resolve => setTimeout(resolve, 25));
    if (this.stopping) return false;
    const previous = this.current;
    const previousRecord = this.record;
    const previousHash = this.previousHash;
    this.transitioning = true;
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    let attemptedCandidate = false;
    try {
      await this.setStatus({ state: 'restarting', targetVersion: release.version, lastError: null });
      await this.stopRecord(this.record);
      attemptedCandidate = true;
      const record = await this.launch(release);
      if (this.stopping || record.exited) throw failure('BOT_EXITED');
      await this.writeCurrent({
        schema: 1, version: release.version, sha256: release.sha256, activatedAt: new Date().toISOString(),
        ...(this.retainVersions && (previous?.sha256 !== release.sha256 || previousHash !== undefined)
          ? { previousSha256: previous?.sha256 !== release.sha256 ? previous?.sha256 : previousHash } : {}),
      });
      if (this.stopping) return false;
      if (record.exited) throw failure('BOT_EXITED');
      this.current = release;
      if (previous?.sha256 !== release.sha256) this.previousHash = previous?.sha256;
      await this.setStatus({
        state: record.connected ? 'online' : 'offline', version: release.version,
        targetVersion: null, botPid: record.child.pid || null,
        discordConnected: record.connected, lastError: null,
      });
      this.log('Bot-Version ' + release.version + ' verbunden.');
      if (update && previous?.sha256 !== release.sha256) {
        // Optional housekeeping must never enter the activation rollback path.
        try { await this.pruneInstalledCaches(record, previousRecord); }
        catch { try { this.log('Cache-Aufbewahrung konnte nicht abgeschlossen werden; der Bot bleibt gestartet.'); } catch {} }
      }
      return true;
    } catch (error) {
      if (this.stopping) return false;
      let confirmedStop = true;
      try { await this.stopRecord(this.record); }
      catch { confirmedStop = false; }
      if (update && attemptedCandidate) await this.blockRelease(release.sha256).catch(() => this.log('Fehlgeschlagene Version konnte nicht dauerhaft markiert werden.'));
      this.current = previous;
      this.previousHash = previousHash;
      if (!confirmedStop || !attemptedCandidate) {
        // Keep the selected version and process lock. A late close event can
        // recover that version; a still-running child must never be replaced.
        await this.reportUnconfirmedStop(this.record);
        return false;
      }
      await this.setStatus({
        state: previous && update ? 'rollback' : 'error', targetVersion: null,
        version: previous?.version || null, botPid: null, discordConnected: false,
        lastError: error.code === 'TOKEN_REJECTED' ? 'TOKEN_REJECTED' : 'BOT_START_FAILED',
      });
      if (previous && update) {
        let rollbackStateSaved = true;
        await this.writeCurrent({
          schema: 1, version: previous.version, sha256: previous.sha256, activatedAt: new Date().toISOString(),
          ...(this.retainVersions && previousHash !== undefined ? { previousSha256: previousHash } : {}),
        }).catch(() => { rollbackStateSaved = false; });
        this.log('Neue Version konnte nicht starten. Vorherige Version wird wiederhergestellt.');
        try {
          const restored = await this.launch(previous);
          await this.setStatus({
            state: restored.connected ? 'online' : 'offline', version: previous.version,
            targetVersion: null, botPid: restored.child.pid || null,
            discordConnected: restored.connected, lastError: rollbackStateSaved ? 'UPDATE_ROLLED_BACK' : 'STATE_WRITE_FAILED',
          });
        } catch { this.scheduleRecovery(null); }
      } else if (error.code !== 'TOKEN_REJECTED') {
        this.current = previous || release;
        this.scheduleRecovery(null);
      }
      return false;
    } finally {
      this.transitioning = false;
      if (!this.stopping && this.current && this.record?.exited &&
          !this.recoveryTimer && this.record.exitCode !== 78) this.scheduleRecovery(this.record);
    }
  }
  scheduleRecovery(record) {
    if (this.stopping || this.recoveryTimer || !this.current) return;
    if (this.record?.stopUnconfirmed && !this.record.exited) {
      void this.reportUnconfirmedStop(this.record);
      return;
    }
    if (record && Date.now() - record.beganAt > 60000) this.crashCount = 0;
    const delay = Math.min(this.crashBaseMs * 2 ** Math.min(this.crashCount++, 8), this.crashMaxMs);
    this.setStatus({ state: 'recovering', discordConnected: false, botPid: null });
    this.recoveryTimer = setTimeout(async () => {
      this.recoveryTimer = null;
      if (this.stopping) return;
      if (this.record?.stopUnconfirmed && !this.record.exited) {
        await this.reportUnconfirmedStop(this.record);
        return;
      }
      if (this.transitioning) { this.scheduleRecovery(null); return; }
      this.transitioning = true;
      try {
        const ready = await this.launch(this.current);
        await this.setStatus({
          state: 'online', version: this.current.version, targetVersion: null,
          botPid: ready.child.pid || null, discordConnected: true, lastError: null,
        });
      } catch (error) {
        if (error.code === 'BOT_STOP_UNCONFIRMED' && this.record && !this.record.exited) {
          await this.reportUnconfirmedStop(this.record);
          return;
        }
        await this.setStatus({ state: 'error', targetVersion: null, botPid: null, discordConnected: false, lastError: error.code === 'TOKEN_REJECTED' ? 'TOKEN_REJECTED' : 'BOT_START_FAILED' });
        if (error.code !== 'TOKEN_REJECTED') this.scheduleRecovery(null);
      } finally {
        this.transitioning = false;
        if (!this.stopping && this.current && this.record?.exited &&
            !this.recoveryTimer && this.record.exitCode !== 78) this.scheduleRecovery(this.record);
      }
    }, delay);
  }
  async checkForUpdate() {
    if (this.stopping) return { status: 'stopped' };
    if (this.checkPromise) return this.checkPromise;
    this.checkPromise = this.performUpdateCheck();
    try { return await this.checkPromise; }
    finally { this.checkPromise = null; }
  }
  async performUpdateCheck() {
    let pointer;
    if (this.record?.stopUnconfirmed && !this.record.exited) {
      await this.reportUnconfirmedStop(this.record);
      return { status: 'waiting-for-stop', version: this.current?.version || null };
    }
    await this.setStatus({ lastCheckAt: new Date().toISOString() });
    try {
      pointer = validatePointer(parseJson(await this.fetchBytes(POINTER_URL, MAX_POINTER_BYTES), 'INVALID_POINTER'));
      this.checkFailures = 0;
      if (this.stopping) return { status: 'stopped' };
      if (this.record?.stopUnconfirmed && !this.record.exited) {
        await this.reportUnconfirmedStop(this.record);
        return { status: 'waiting-for-stop', version: this.current?.version || null };
      }
      if (pointer.sha256 === this.current?.sha256) return { status: 'unchanged', version: this.current.version };
      if (this.blocked.has(pointer.sha256)) return { status: 'blocked', version: this.current?.version || null };
      await this.setStatus({ state: 'preparing', targetVersion: pointer.version, lastError: null });
      const bytes = await this.fetchBytes(RELEASE_ROOT + pointer.bundlePath, pointer.bytes);
      const release = await this.stageBundle(bytes, pointer);
      if (this.stopping) return { status: 'stopped' };
      const activated = await this.activate(release, { update: true });
      return { status: activated ? 'updated' : this.status.lastError === 'BOT_STOP_UNCONFIRMED' ? 'waiting-for-stop' : 'rolled-back', version: this.current?.version || null };
    } catch (error) {
      if (this.stopping) return { status: 'stopped' };
      if (this.record?.stopUnconfirmed && !this.record.exited) {
        await this.reportUnconfirmedStop(this.record);
        return { status: 'waiting-for-stop', version: this.current?.version || null };
      }
      this.checkFailures++;
      if (pointer && error.code === 'INVALID_BUNDLE') {
        await this.blockRelease(pointer.sha256).catch(() => this.log('Fehlgeschlagene Version konnte nicht dauerhaft markiert werden.'));
      }
      await this.setStatus({
        state: this.settledState(), targetVersion: null,
        lastError: ['INVALID_BUNDLE', 'INVALID_POINTER', 'UPDATE_RATE_LIMITED'].includes(error.code) ? error.code : 'UPDATE_CHECK_FAILED',
      });
      this.log('Update derzeit nicht verfuegbar. Vorhandene Version bleibt erhalten.');
      return { status: 'error', version: this.current?.version || null };
    }
  }
  scheduleCheck(delay) {
    if (this.stopping) return;
    clearTimeout(this.pollTimer);
    this.setStatus({ nextCheckAt: new Date(Date.now() + delay).toISOString() });
    this.pollTimer = setTimeout(async () => {
      await this.checkForUpdate();
      const next = Math.min(this.pollMs * 2 ** Math.min(this.checkFailures, 4), 30 * 60 * 1000);
      this.scheduleCheck(next);
    }, delay);
  }
  async checkStopRequest() {
    if (this.stopping) return;
    const filename = path.join(this.dataDir, 'stop-request.json');
    try {
      const request = await readJsonFile(filename, 4096);
      if (request.pid !== process.pid) return;
      await fs.unlink(filename).catch(() => {});
      await this.stop();
    } catch {}
  }
  async start({ watch = true } = {}) {
    if (typeof this.token !== 'string' || !this.token.trim() || /\s/.test(this.token)) throw failure('TOKEN_MISSING');
    await this.acquireLock();
    await this.setStatus({ state: 'starting' });
    this.stopPollTimer = setInterval(() => { void this.checkStopRequest(); }, this.stopPollMs);
    try {
      await this.loadBlocked();
      let release = await this.loadCurrent();
      if (!release) {
        const bootstrap = await fs.readFile(this.bootstrapPath);
        release = await this.stageBundle(bootstrap);
      }
      this.current = release;
      await this.activate(release, { update: false });
      if (watch && !this.stopping) this.scheduleCheck(0);
      return this;
    } catch (error) {
      await this.setStatus({ state: 'error', lastError: error.code || 'START_FAILED' });
      await this.stop();
      throw failure(error.code || 'START_FAILED');
    }
  }
  async stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.performStop();
    return this.stopPromise;
  }
  async performStop() {
    this.stopping = true;
    clearTimeout(this.pollTimer);
    clearTimeout(this.recoveryTimer);
    clearInterval(this.stopPollTimer);
    this.abortController.abort();
    await this.setStatus({ state: 'stopping', nextCheckAt: null });
    const record = this.record;
    try { await this.stopRecord(record); }
    catch {
      await this.reportUnconfirmedStop(record);
      // Releasing the installation lock here would let a second launcher
      // start while this child is still alive. Keep ownership until close.
      await record.closed;
    }
    await this.setStatus({ state: 'stopped', botPid: null, discordConnected: false, targetVersion: null });
    await this.releaseLock();
    this.token = '';
  }
}

async function main() {
  try {
    const updater = new BotUpdater();
    process.on('SIGINT', () => { void updater.stop(); });
    process.on('SIGTERM', () => { void updater.stop(); });
    await updater.start();
  }
  catch (error) {
    const code = error.code || 'START_FAILED';
    console.error('[Pet Crackers] Start fehlgeschlagen: ' + code);
    process.exitCode = code === 'TOKEN_MISSING' || code === 'TOKEN_REJECTED' ? 78 : 1;
  }
}
module.exports = {
  BotUpdater, validateBundle, validatePointer, sha256, cleanEnvironment,
  POINTER_URL, RELEASE_ROOT, MAX_BUNDLE_BYTES,
};
if (require.main === module) void main();
