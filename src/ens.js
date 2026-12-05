// ENS identity module: the agent's name is its identity, configuration
// source, and public bulletin board.
//
// Read path (works for anyone, no keys):
//   - resolve the agent's address from its name
//   - read its text records (description, url, watchlist config)
//   - read the latest brief hash / URI / counter it published
// Write path (agent wallet only):
//   - publish the latest brief hash + URI + cumulative brief count, and the
//     last action tx, into the name's text records via its resolver.
// Anyone can then verify the agent's claims: resolve the name, compare the
// records against the public brief ledger.

import { namehash } from 'viem/ens';
import { ENS_REGISTRY, ENS_KEYS, ENS_V2, ENS_CHAIN } from './config.js';

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

// ENSv2 ETHRegistry: a 2LD's resolver is looked up by label.
const V2_REGISTRY_ABI = [
  {
    type: 'function', name: 'getResolver', stateMutability: 'view',
    inputs: [{ name: 'label', type: 'string' }],
    outputs: [{ name: '', type: 'address' }],
  },
];

const REGISTRY_ABI = [
  {
    type: 'function', name: 'resolver', stateMutability: 'view',
    inputs: [{ name: 'node', type: 'bytes32' }],
    outputs: [{ name: '', type: 'address' }],
  },
];

const RESOLVER_ABI = [
  {
    type: 'function', name: 'addr', stateMutability: 'view',
    inputs: [{ name: 'node', type: 'bytes32' }],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function', name: 'text', stateMutability: 'view',
    inputs: [{ name: 'node', type: 'bytes32' }, { name: 'key', type: 'string' }],
    outputs: [{ name: '', type: 'string' }],
  },
  {
    type: 'function', name: 'setText', stateMutability: 'nonpayable',
    inputs: [
      { name: 'node', type: 'bytes32' },
      { name: 'key', type: 'string' },
      { name: 'value', type: 'string' },
    ],
    outputs: [],
  },
];

export async function getResolver(client, name) {
  const node = namehash(name);
  // ENSv1 path: the legacy registry maps node -> resolver.
  const resolver = await client.readContract({
    address: ENS_REGISTRY, abi: REGISTRY_ABI, functionName: 'resolver', args: [node],
  }).catch(() => null);
  if (resolver && resolver !== ZERO_ADDR) return { node, resolver };
  // ENSv2 path: 2LD names (<label>.eth) live in the v2 ETHRegistry, which
  // maps label -> resolver. The resolver itself speaks the same
  // node-based text/addr ABI.
  const parts = name.split('.');
  const v2 = ENS_V2[ENS_CHAIN];
  if (v2 && parts.length === 2 && parts[1] === 'eth') {
    const r2 = await client.readContract({
      address: v2.registry, abi: V2_REGISTRY_ABI, functionName: 'getResolver', args: [parts[0]],
    }).catch(() => null);
    if (r2 && r2 !== ZERO_ADDR) return { node, resolver: r2 };
  }
  return null;
}

/** Resolve the agent's full public identity card from ENS. Null if the name has no resolver. */
export async function readAgentIdentity(client, name) {
  const found = await getResolver(client, name);
  if (!found) return null;
  const { node, resolver } = found;
  const read = (fn, args) => client.readContract({ address: resolver, abi: RESOLVER_ABI, functionName: fn, args }).catch(() => null);
  const [address, description, url, watchlistRaw, latestHash, latestUri, briefCount, lastActionTx] = await Promise.all([
    read('addr', [node]),
    read('text', [node, ENS_KEYS.description]),
    read('text', [node, ENS_KEYS.url]),
    read('text', [node, ENS_KEYS.watchlist]),
    read('text', [node, ENS_KEYS.latestBriefHash]),
    read('text', [node, ENS_KEYS.latestBriefUri]),
    read('text', [node, ENS_KEYS.briefCount]),
    read('text', [node, ENS_KEYS.lastActionTx]),
  ]);
  let watchlist = null;
  if (watchlistRaw) { try { watchlist = JSON.parse(watchlistRaw); } catch { watchlist = null; } }
  return {
    name, address, description, url, watchlist,
    latestBriefHash: latestHash, latestBriefUri: latestUri,
    briefCount: briefCount ? Number(briefCount) : 0,
    lastActionTx,
    resolver,
  };
}

/** Publish key/value text records to the agent's own name (agent wallet required). */
export async function publishRecords(walletClient, publicClient, name, records) {
  const found = await getResolver(publicClient, name);
  if (!found) throw new Error(`ENS name ${name} has no resolver set`);
  const { node, resolver } = found;
  const txs = [];
  for (const [key, value] of Object.entries(records)) {
    const hash = await walletClient.writeContract({
      address: resolver, abi: RESOLVER_ABI, functionName: 'setText',
      args: [node, key, String(value)],
    });
    await publicClient.waitForTransactionReceipt({ hash });
    txs.push({ key, hash });
  }
  return txs;
}
