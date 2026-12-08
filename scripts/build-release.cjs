'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { validateBundle, validatePointer, cleanEnvironment } = require('../updater.cjs');

const root = path.resolve(__dirname, '..');
const botDir = path.join(root, 'bot');
const version = process.argv[2];
if (!version || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(version)) {
  throw new Error('Usage: node scripts/build-release.cjs <unique-release-version>');
}
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const env = cleanEnvironment();
const metadataName = 'release-info.json';
const metadata = JSON.stringify({ schema: 1, version }, null, 2) + '\n';
const files = [];
function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === 'node_modules') continue;
    if (entry.isSymbolicLink()) throw new Error('Release files cannot be symlinks.');
    if (entry.name.startsWith('.') || /token|secret|credential|\.log$/i.test(entry.name)) {
      throw new Error(`Not a publishable source file: ${entry.name}`);
    }
    const absolute = path.join(dir, entry.name);
    const relative = path.relative(botDir, absolute).split(path.sep).join('/');
    if (relative === metadataName) {
      if (!entry.isFile()) throw new Error('Release metadata must be a regular file.');
      // Prepare the next identity in memory. An invalid source or an immutable
      // release-ID conflict must leave the previous source metadata untouched.
      continue;
    }
    if (entry.isDirectory()) { collect(absolute); continue; }
    if (!/\.(?:cjs|mjs|js|json)$/.test(relative)) throw new Error(`Unexpected release file type: ${relative}`);
    const bytes = fs.readFileSync(absolute);
    if (bytes.length > 1024 * 1024) throw new Error(`Release source too large: ${relative}`);
    const content = bytes.toString('utf8');
    if (!Buffer.from(content, 'utf8').equals(bytes)) throw new Error(`Source is not UTF-8: ${relative}`);
    if (/(?:mfa\.[A-Za-z0-9_-]{30,}|[A-Za-z0-9_-]{23,30}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{25,})/.test(content)) {
      throw new Error(`Possible Discord credential in source: ${relative}`);
    }
    if (/\.(?:cjs|mjs|js)$/.test(relative)) execFileSync(process.execPath, ['--check', absolute], { env, stdio: 'pipe' });
    files.push({ path: relative, sha256: sha256(bytes), content });
  }
}
collect(botDir);
files.push({ path: metadataName, sha256: sha256(metadata), content: metadata });
for (const required of ['index.cjs', 'package.json', 'package-lock.json']) {
  if (!files.some(file => file.path === required)) throw new Error(`Missing ${required}`);
}
const pkg = JSON.parse(fs.readFileSync(path.join(botDir, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(botDir, 'package-lock.json'), 'utf8'));
if (lock.lockfileVersion < 2 || JSON.stringify(pkg.dependencies) !== JSON.stringify(lock.packages[''].dependencies)) {
  throw new Error('package-lock.json does not match package.json');
}
const bundle = JSON.stringify(validateBundle({ schema: 1, version, entryPoint: 'index.cjs', files }), null, 2) + '\n';
if (Buffer.byteLength(bundle) > 2 * 1024 * 1024) throw new Error('Release bundle too large');
const bundlePath = `releases/${version}.json`;
const pointer = validatePointer({ schema: 1, version, bundlePath, sha256: sha256(bundle), bytes: Buffer.byteLength(bundle) });
const destination = path.join(root, bundlePath);
if (fs.existsSync(destination) && fs.readFileSync(destination, 'utf8') !== bundle) {
  throw new Error('A published release ID is immutable. Choose a new version.');
}
fs.mkdirSync(path.dirname(destination), { recursive: true });
try { fs.writeFileSync(destination, bundle, { flag: 'wx' }); }
catch (error) {
  // A concurrent builder may have won the create. Identical bytes are safe;
  // different bytes may never replace that release or alter source metadata.
  if (error.code !== 'EEXIST') throw error;
  if (fs.readFileSync(destination, 'utf8') !== bundle) throw new Error('A published release ID is immutable. Choose a new version.');
}
fs.writeFileSync(path.join(botDir, metadataName), metadata);
fs.writeFileSync(path.join(root, 'bootstrap.json'), bundle);
fs.writeFileSync(path.join(root, 'latest.json'), JSON.stringify(pointer, null, 2) + '\n');
console.log(JSON.stringify({ version, bundlePath, bytes: pointer.bytes, sha256: pointer.sha256, files: files.length }));
