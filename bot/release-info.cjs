'use strict';

const fs = require('node:fs');
const path = require('node:path');

const METADATA_FILE = path.join(__dirname, 'release-info.json');
const MAX_METADATA_BYTES = 1024;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

// The build records its identity inside the immutable version directory. A
// launcher status report can be missing or still describe the previous child.
// Never infer a version from cwd, persistent data, environment variables or npm.
function readReleaseVersion(filename = METADATA_FILE) {
  let descriptor;
  try {
    if (typeof filename !== 'string' || !filename) return null;
    const before = fs.lstatSync(filename, { bigint: true });
    if (!before.isFile() || before.isSymbolicLink() || before.size > BigInt(MAX_METADATA_BYTES)) return null;
    descriptor = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(descriptor, { bigint: true });
    if (!opened.isFile() || !sameFile(before, opened)) return null;
    const bytes = Buffer.alloc(MAX_METADATA_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = fs.readSync(descriptor, bytes, length, bytes.length - length, length);
      if (!read) break;
      length += read;
    }
    if (length > MAX_METADATA_BYTES || BigInt(length) !== opened.size ||
        !sameFile(opened, fs.fstatSync(descriptor, { bigint: true })) ||
        !sameFile(opened, fs.lstatSync(filename, { bigint: true }))) return null;
    const content = bytes.subarray(0, length).toString('utf8');
    if (!Buffer.from(content, 'utf8').equals(bytes.subarray(0, length))) return null;
    const value = JSON.parse(content);
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2 ||
        value.schema !== 1 || typeof value.version !== 'string' || !VERSION.test(value.version)) return null;
    return value.version;
  } catch { return null; }
  finally { if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch { /* Optional metadata stays silent. */ } } }
}

module.exports = { readReleaseVersion };
