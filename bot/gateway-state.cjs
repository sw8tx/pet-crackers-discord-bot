'use strict';

const { Status } = require('discord.js');

// In the pinned SDK, Client.isReady() describes the manager's initialized
// state. Its Ready status can survive a shard reconnect. Inspect the public
// per-shard status as well before calling a live connection ready.
function isGatewayReady(client) {
  try {
    if (client?.isReady?.() !== true) return false;
    const shards = client.ws?.shards;
    if (!shards || !Number.isSafeInteger(shards.size) || shards.size < 1 ||
        typeof shards.entries !== 'function') return false;
    for (const [id, shard] of shards.entries()) {
      if (!Number.isSafeInteger(id) || id < 0 || shard?.id !== id || shard.status !== Status.Ready) return false;
    }
    return true;
  } catch { return false; }
}

module.exports = { isGatewayReady };
