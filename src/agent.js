// PoolWatch agent CLI.
//
//   node src/agent.js cycle       one mainnet watch cycle (detect + brief)
//   node src/agent.js act         one Sepolia act cycle (quote/simulate/swap + brief)
//   node src/agent.js ens-status  print the agent's ENS identity card
//
// Environment:
//   AGENT_PRIVATE_KEY  agent wallet key (act + ENS publishing only)
//   AGENT_ENS_NAME     the agent's ENS name, e.g. poolwatch-agent.eth
//   MAINNET_RPC / SEPOLIA_RPC  optional RPC overrides

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWalletClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';

import { clients, resolvePool, readPoolState, scanNewPools } from './chain.js';
import { detectPoolEvents, detectNewPoolEvent } from './detect.js';
import { buildBrief, briefToMarkdown } from './brief.js';
import { readAgentIdentity, publishRecords } from './ens.js';
import { runActCycle } from './act.js';
import { WATCHLIST, PAIR_WATCH, AGENT_ENS_NAME, ENS_KEYS, RPC } from './config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE_DATA = path.join(ROOT, 'site', 'data');
const SITE_BRIEFS = path.join(ROOT, 'site', 'briefs');
const STATE_FILE = path.join(SITE_DATA, 'state.json');
const BRIEFS_FILE = path.join(SITE_DATA, 'briefs.json');
const DEPLOYMENT_FILE = path.join(ROOT, 'data', 'sepolia-deployment.json');

async function loadJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(await readFile(file, 'utf8'));
}

async function saveJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2) + '\n');
}

async function appendBriefs(newBriefs) {
  const briefs = await loadJson(BRIEFS_FILE, []);
  for (const brief of newBriefs) {
    briefs.push(brief);
    await mkdir(SITE_BRIEFS, { recursive: true });
    await writeFile(path.join(SITE_BRIEFS, `${brief.id}.md`), briefToMarkdown(brief));
  }
  await saveJson(BRIEFS_FILE, briefs);
  return briefs;
}

function agentWallet() {
  const key = process.env.AGENT_PRIVATE_KEY;
  if (!key) return null;
  const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
  const walletClient = createWalletClient({ account, chain: sepolia, transport: http(RPC.sepolia) });
  return { account, walletClient };
}

async function publishLatestToEns(briefs, extra = {}) {
  if (!AGENT_ENS_NAME) return { published: false, reason: 'AGENT_ENS_NAME not set' };
  const wallet = agentWallet();
  if (!wallet) return { published: false, reason: 'AGENT_PRIVATE_KEY not set' };
  const latest = briefs[briefs.length - 1];
  const records = {
    [ENS_KEYS.latestBriefHash]: latest.hash,
    [ENS_KEYS.latestBriefUri]: `briefs/${latest.id}.md`,
    [ENS_KEYS.briefCount]: String(briefs.length),
    ...extra,
  };
  const txs = await publishRecords(wallet.walletClient, clients.sepolia, AGENT_ENS_NAME, records);
  return { published: true, txs };
}

async function cycle() {
  const client = clients.mainnet;
  const state = await loadJson(STATE_FILE, { pools: {}, lastBlock: null });
  const blockNumber = await client.getBlockNumber();
  const events = [];
  const currentPools = {};

  for (const entry of WATCHLIST) {
    const resolved = await resolvePool(client, entry);
    if (!resolved) continue;
    const now = await readPoolState(client, resolved);
    currentPools[resolved.pool] = now;
    events.push(...detectPoolEvents(state.pools[resolved.pool], now));
  }

  if (state.lastBlock) {
    const created = await scanNewPools(client, BigInt(state.lastBlock) + 1n, blockNumber);
    for (const c of created) {
      const ev = detectNewPoolEvent(c, PAIR_WATCH);
      if (ev) events.push(ev);
    }
  }

  const briefsBefore = await loadJson(BRIEFS_FILE, []);
  const newBriefs = events.map((ev, i) => buildBrief(ev, briefsBefore.length + i + 1));
  const briefs = newBriefs.length ? await appendBriefs(newBriefs) : briefsBefore;

  await saveJson(STATE_FILE, {
    pools: currentPools,
    lastBlock: blockNumber.toString(),
    updatedAt: new Date().toISOString(),
    briefCount: briefs.length,
    latestBriefHash: briefs.length ? briefs[briefs.length - 1].hash : null,
    ensName: AGENT_ENS_NAME || null,
  });

  let ens = { published: false, reason: 'no new briefs' };
  if (newBriefs.length) ens = await publishLatestToEns(briefs).catch((e) => ({ published: false, reason: e.message }));
  console.log(JSON.stringify({ cycle: 'ok', block: blockNumber.toString(), pools: Object.keys(currentPools).length, events: events.length, briefs: newBriefs.map((b) => b.id), ens }, null, 2));
}

async function act() {
  const deployment = await loadJson(DEPLOYMENT_FILE, null);
  if (!deployment) throw new Error('data/sepolia-deployment.json missing - run scripts/setup-sepolia.mjs first');
  const wallet = agentWallet();
  if (!wallet) throw new Error('AGENT_PRIVATE_KEY not set');

  // Build the market signal from the watch leg's own outputs: the latest
  // mainnet state for the reference pair + the newest watch brief for it.
  // This is what links the two legs - the act target moves with the real
  // market the watch leg observes.
  let marketSignal = null;
  if (deployment.refPairPriceAtSetup) {
    const state = await loadJson(STATE_FILE, { pools: {} });
    const refEntry = Object.values(state.pools || {}).find(
      (p) => p.pair === deployment.referencePair && p.fee === deployment.referenceFee,
    );
    const briefsSoFar = await loadJson(BRIEFS_FILE, []);
    const triggerBrief = [...briefsSoFar].reverse().find(
      (b) => b.kind === 'price-move' && b.pair === deployment.referencePair,
    ) || briefsSoFar[briefsSoFar.length - 1];
    if (refEntry) {
      marketSignal = {
        refPair: deployment.referencePair,
        refPairPriceAtSetup: deployment.refPairPriceAtSetup,
        refPairPriceNow: refEntry.price,
        triggerBriefId: triggerBrief ? triggerBrief.id : null,
        triggerBriefHash: triggerBrief ? triggerBrief.hash : null,
      };
    }
  }

  const result = await runActCycle({
    walletClient: wallet.walletClient, deployment, agentAddress: wallet.account.address, marketSignal,
  });
  if (result.skipped) {
    console.log(JSON.stringify({ act: 'skipped', reason: result.skipped }, null, 2));
    return;
  }
  const briefsBefore = await loadJson(BRIEFS_FILE, []);
  const brief = buildBrief(result, briefsBefore.length + 1);
  const briefs = await appendBriefs([brief]);
  const extras = { [ENS_KEYS.lastActionTx]: result.facts.txHash };
  if (result.facts.triggerBriefId) extras[ENS_KEYS.lastTriggerBrief] = result.facts.triggerBriefId;
  const ens = await publishLatestToEns(briefs, extras)
    .catch((e) => ({ published: false, reason: e.message }));
  console.log(JSON.stringify({ act: 'executed', brief: brief.id, txHash: result.facts.txHash, ens }, null, 2));
}

async function ensStatus() {
  if (!AGENT_ENS_NAME) throw new Error('AGENT_ENS_NAME not set');
  const identity = await readAgentIdentity(clients.sepolia, AGENT_ENS_NAME);
  console.log(JSON.stringify(identity, null, 2));
}

const cmd = process.argv[2];
if (cmd === 'cycle') await cycle();
else if (cmd === 'act') await act();
else if (cmd === 'ens-status') await ensStatus();
else {
  console.error('usage: node src/agent.js <cycle|act|ens-status>');
  process.exit(1);
}
