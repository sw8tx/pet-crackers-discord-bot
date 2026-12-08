'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { BotUpdater, sha256, validateBundle } = require('./updater.cjs');
const EXPECTED_VERSION = '2026.12.08.8';
const EXPECTED_HASH = '67496014108580b6034d0c120cfa9db4e9dce16b4f6926315edc785ca86c6a63';
const fail = code => Object.assign(new Error(), { code });
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
  a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

(async () => {
  if (process.env.PET_CRACKERS_MIGRATION_MODE !== 'pending') throw fail('MIGRATION_CONFIG');
  const updater = new BotUpdater();
  if (updater.dataDir !== '/data' || updater.lockDirectory !== '/run/pet-crackers') throw fail('MIGRATION_CONFIG');
  const root = await fs.lstat(updater.dataDir);
  if (!root.isDirectory() || root.isSymbolicLink() || await fs.realpath(updater.dataDir) !== updater.dataDir) {
    throw fail('MIGRATION_STATE_INVALID');
  }
  const bytes = await fs.readFile('bootstrap.json');
  if (sha256(bytes) !== EXPECTED_HASH || validateBundle(JSON.parse(bytes.toString('utf8'))).version !== EXPECTED_VERSION) {
    throw fail('MIGRATION_RELEASE_MISMATCH');
  }
  const currentPath = path.join(updater.dataDir, 'current.json');
  const currentStat = async () => fs.lstat(currentPath, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const before = await currentStat();
  if (before && (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n)) {
    throw fail('MIGRATION_STATE_INVALID');
  }
  const previous = await updater.loadCurrent();
  const after = await currentStat();
  if (!!before !== !!after || (before && (!previous || !sameFile(before, after))) ||
      (previous && (previous.sha256 !== EXPECTED_HASH || previous.version !== EXPECTED_VERSION))) {
    throw fail('MIGRATION_STATE_INVALID');
  }
  const stop = () => {
    void updater.stop().catch(() => {
      console.error('[Pet Crackers] Migration stop is waiting for process termination.');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await updater.start({ watch: false });
  } finally {
    // A stop can finish while initial lock acquisition is still awaiting I/O.
    // After start has settled, finish any resources it created after that stop.
    // Wait for the original stop first; never overlap cleanup or new children.
    if (updater.stopping) {
      await updater.stop();
      await updater.performStop();
    }
  }
  if (updater.stopping) return;
  console.log(JSON.stringify({
    state: updater.record?.connected ? 'migration-connected' : 'migration-not-connected',
    version: EXPECTED_VERSION,
    sha256: EXPECTED_HASH,
    discordConnected: Boolean(updater.record?.connected),
    communityFeaturesPaused: true,
    updatePolling: false,
  }));
})().catch(error => {
  const allowed = new Set(['MIGRATION_CONFIG', 'MIGRATION_STATE_INVALID', 'MIGRATION_RELEASE_MISMATCH',
    'TOKEN_MISSING', 'TOKEN_REJECTED', 'INVALID_BUNDLE', 'INSTALL_FAILED', 'OPERATION_ABORTED']);
  const code = allowed.has(error.code) ? error.code : 'MIGRATION_START_FAILED';
  console.error('[Pet Crackers] Migration start stopped: ' + code);
  process.exitCode = ['MIGRATION_CONFIG', 'MIGRATION_STATE_INVALID', 'MIGRATION_RELEASE_MISMATCH', 'TOKEN_MISSING', 'TOKEN_REJECTED'].includes(code) ? 78 : 1;
});
