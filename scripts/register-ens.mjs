// Register the agent's ENS name on Sepolia through the ENSv2 registrar
// and set its initial records.
//
// Why ENSv2: new .eth registrations through the legacy ENSv1 controller
// are disabled (the v1 controller is no longer authorized on the base
// registrar - verified on-chain during development). ENSv2 is the live
// registration path: payment is in a payment token (MockUSDC on Sepolia,
// which has a permissionless mint), and the name lives in the ENSv2
// ETHRegistry with a PublicResolverV2 resolver.
//
// The script VERIFIES before sending anything: the registrar must have
// code, the name must be available, and the price must be readable.
//
// Usage:
//   AGENT_PRIVATE_KEY=0x... AGENT_ENS_NAME=poolwatch-agent.eth \
//     node scripts/register-ens.mjs
// RPC_URL overrides the RPC (anvil fork for rehearsal).

import { setTimeout as sleep } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, toHex } from 'viem';
import { namehash } from 'viem/ens';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { publishRecords } from '../src/ens.js';
import { ENS_KEYS, WATCHLIST, ENS_V2 } from '../src/config.js';

const RPC_URL = process.env.RPC_URL || process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com';
const DURATION = 31_536_000n; // 1 year, seconds
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const ZERO_BYTES32 = '0x0000000000000000000000000000000000000000000000000000000000000000';

const REGISTRAR_ABI = [
  { type: 'function', name: 'isAvailable', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ name: '', type: 'bool' }] },
  {
    type: 'function', name: 'getRegisterPrice', stateMutability: 'view',
    inputs: [{ name: 'label', type: 'string' }, { name: 'duration', type: 'uint64' }, { name: 'paymentToken', type: 'address' }],
    outputs: [{ name: 'base', type: 'uint256' }, { name: 'premium', type: 'uint256' }],
  },
  {
    type: 'function', name: 'makeCommitment', stateMutability: 'pure',
    inputs: [
      { name: 'label', type: 'string' }, { name: 'owner', type: 'address' },
      { name: 'secret', type: 'bytes32' }, { name: 'subregistry', type: 'address' },
      { name: 'resolver', type: 'address' }, { name: 'duration', type: 'uint64' },
      { name: 'referrer', type: 'bytes32' },
    ],
    outputs: [{ name: '', type: 'bytes32' }],
  },
  { type: 'function', name: 'commit', stateMutability: 'nonpayable', inputs: [{ name: 'commitment', type: 'bytes32' }], outputs: [] },
  {
    type: 'function', name: 'register', stateMutability: 'payable',
    inputs: [
      { name: 'label', type: 'string' }, { name: 'owner', type: 'address' },
      { name: 'secret', type: 'bytes32' }, { name: 'subregistry', type: 'address' },
      { name: 'resolver', type: 'address' }, { name: 'duration', type: 'uint64' },
      { name: 'paymentToken', type: 'address' }, { name: 'referrer', type: 'bytes32' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
];

const ERC20_ABI = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 's', type: 'address' }, { name: 'v', type: 'uint256' }], outputs: [{ name: '', type: 'bool' }] },
  { type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [] },
];

const RESOLVER_ABI = [
  {
    type: 'function', name: 'setAddr', stateMutability: 'nonpayable',
    inputs: [{ name: 'node', type: 'bytes32' }, { name: 'addr', type: 'address' }],
    outputs: [],
  },
];

async function expectSuccess(pub, hash, what) {
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${what} reverted (tx ${hash})`);
  return r;
}

async function main() {
  const fullName = process.env.AGENT_ENS_NAME;
  if (!fullName || !fullName.endsWith('.eth')) throw new Error('AGENT_ENS_NAME must be a .eth name');
  const label = fullName.slice(0, -4);
  const key = process.env.AGENT_PRIVATE_KEY;
  if (!key) throw new Error('AGENT_PRIVATE_KEY not set');
  const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
  const pub = createPublicClient({ chain: sepolia, transport: http(RPC_URL) });
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });
  const owner = account.address;
  const { registrar, registry, usdc } = ENS_V2.sepolia;

  // --- verification probes (read-only) ---
  const code = await pub.getCode({ address: registrar });
  if (!code || code === '0x') throw new Error(`no code at ENSv2 registrar ${registrar}`);
  const isAvailable = await pub.readContract({ address: registrar, abi: REGISTRAR_ABI, functionName: 'isAvailable', args: [label] });
  if (!isAvailable) throw new Error(`name ${fullName} is not available`);
  const price = await pub.readContract({ address: registrar, abi: REGISTRAR_ABI, functionName: 'getRegisterPrice', args: [label, DURATION, usdc] });
  const total = price.base ?? price[0];
  const premium = price.premium ?? price[1];
  const totalPrice = total + premium;
  console.log(`ENSv2 registrar verified: "${label}" available, price ${totalPrice} USDC-base-units (base ${total}, premium ${premium})`);

  // --- fund the payment: MockUSDC has a permissionless mint on Sepolia ---
  const balance = await pub.readContract({ address: usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [owner] });
  if (balance < totalPrice) {
    const mintHash = await wallet.writeContract({ address: usdc, abi: ERC20_ABI, functionName: 'mint', args: [owner, totalPrice * 2n] });
    await expectSuccess(pub, mintHash, 'USDC mint');
    console.log(`minted ${totalPrice * 2n} MockUSDC (tx ${mintHash})`);
  }
  const approveHash = await wallet.writeContract({ address: usdc, abi: ERC20_ABI, functionName: 'approve', args: [registrar, totalPrice] });
  await expectSuccess(pub, approveHash, 'USDC approve');

  // --- deploy the agent's own resolver ---
  // The shared ENSv2 PublicResolver authorizes record writes through the
  // legacy ENSv1 NameWrapper, which v2-native names never populate - a
  // v2-native name cannot write records to it (verified on-chain). The
  // agent therefore deploys its own minimal resolver (contracts/
  // AgentResolver.sol, `forge build` first) and registers with it.
  const artifact = JSON.parse(readFileSync(new URL('../out/AgentResolver.sol/AgentResolver.json', import.meta.url), 'utf8'));
  const deployHash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [owner] });
  const deployReceipt = await expectSuccess(pub, deployHash, 'AgentResolver deploy');
  const resolver = deployReceipt.contractAddress;
  console.log(`AgentResolver deployed at ${resolver} (tx ${deployHash})`);

  // --- commit / reveal ---
  const secret = toHex(randomBytes(32));
  const commitment = await pub.readContract({
    address: registrar, abi: REGISTRAR_ABI, functionName: 'makeCommitment',
    args: [label, owner, secret, ZERO_ADDR, resolver, DURATION, ZERO_BYTES32],
  });
  const commitHash = await wallet.writeContract({ address: registrar, abi: REGISTRAR_ABI, functionName: 'commit', args: [commitment] });
  await expectSuccess(pub, commitHash, 'commit');
  console.log(`commitment committed (tx ${commitHash}); waiting 65s...`);
  await sleep(65_000);

  const registerHash = await wallet.writeContract({
    address: registrar, abi: REGISTRAR_ABI, functionName: 'register',
    args: [label, owner, secret, ZERO_ADDR, resolver, DURATION, usdc, ZERO_BYTES32],
  });
  const receipt = await expectSuccess(pub, registerHash, 'register');
  console.log(`registered ${fullName} (tx ${registerHash}, block ${receipt.blockNumber})`);

  // --- point the name at the agent + set initial records ---
  const node = namehash(fullName);
  const setAddrHash = await wallet.writeContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'setAddr', args: [node, owner] });
  await expectSuccess(pub, setAddrHash, 'setAddr');
  const records = {
    [ENS_KEYS.description]: 'PoolWatch - an autonomous Uniswap watcher agent. It watches pools, briefs in plain language, and trades its own Sepolia pool back to its reference price.',
    [ENS_KEYS.url]: process.env.DASHBOARD_URL || '',
    [ENS_KEYS.watchlist]: JSON.stringify(WATCHLIST),
    [ENS_KEYS.briefCount]: '0',
  };
  const txs = await publishRecords(wallet, pub, fullName, records);
  console.log('initial records set:', txs.map((t) => `${t.key} (${t.hash})`).join(', '));
  console.log(`registry (v2): ${registry} · resolver: ${resolver} · node ${node}`);
}

await main();
