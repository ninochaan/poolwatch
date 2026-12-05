// One-time Sepolia setup for PoolWatch's act leg:
//   1. deploy two test ERC-20s (PTA / PTB) from the agent wallet
//   2. create a Uniswap v3 pool for them (fee 0.3%) and initialize the
//      price at the reference rate 1 PTA = 2 PTB
//   3. seed it with a full-range liquidity position
//   4. write data/sepolia-deployment.json (addresses + reference price)
//
// Usage: AGENT_PRIVATE_KEY=0x... node scripts/setup-sepolia.mjs
// RPC_URL env overrides the Sepolia RPC (e.g. an anvil fork for rehearsal).

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient, createWalletClient, http, parseUnits,
} from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { UNISWAP, FACTORY_ABI_PLACEHOLDER } from './lib-uniswap.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC_URL = process.env.RPC_URL || process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com';
const FEE = 3000;
const REFERENCE_PRICE = 2; // PTB per PTA

function isqrt(n) {
  if (n < 0n) throw new Error('negative');
  if (n < 2n) return n;
  let x = n; let y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + n / x) / 2n; }
  return x;
}

async function loadTestTokenArtifact() {
  // Compile with Foundry: `forge build` (see foundry.toml). The artifact
  // path is out/TestToken.sol/TestToken.json.
  const artifactPath = path.join(ROOT, 'out', 'TestToken.sol', 'TestToken.json');
  if (!existsSync(artifactPath)) {
    throw new Error('TestToken artifact missing - run `forge build` first (Foundry), then re-run this script');
  }
  const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
  return { abi: artifact.abi, bytecode: artifact.bytecode.object };
}

async function main() {
  const key = process.env.AGENT_PRIVATE_KEY;
  if (!key) throw new Error('AGENT_PRIVATE_KEY not set');
  const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
  const pub = createPublicClient({ chain: sepolia, transport: http(RPC_URL) });
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });
  const agent = account.address;
  const balance = await pub.getBalance({ address: agent });
  console.log(`agent ${agent} balance ${balance} wei`);
  if (balance === 0n) throw new Error('agent wallet has no Sepolia ETH for gas');

  const { abi, bytecode } = await loadTestTokenArtifact();
  const supply = parseUnits('1000000', 18);
  const deploy = async (name, symbol) => {
    const hash = await wallet.deployContract({ abi, bytecode, args: [name, symbol, 18, supply] });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`deploy of ${symbol} reverted (tx ${hash})`);
    console.log(`deployed ${symbol} at ${receipt.contractAddress} (tx ${hash})`);
    return receipt.contractAddress;
  };
  const tokenA = await deploy('PoolWatch Test A', 'PTA');
  const tokenB = await deploy('PoolWatch Test B', 'PTB');

  // Create + initialize the pool.
  const createHash = await wallet.writeContract({
    address: UNISWAP.factory, abi: FACTORY_ABI_PLACEHOLDER, functionName: 'createPool',
    args: [tokenA, tokenB, FEE], // no explicit gas cap: live Sepolia needs far more than the fork suggested (eth_estimateGas ~34.9M, 5 Dec) - let viem estimate
  });
  const createReceipt = await pub.waitForTransactionReceipt({ hash: createHash });
  if (createReceipt.status !== 'success') throw new Error(`createPool reverted (tx ${createHash})`);
  const pool = await pub.readContract({
    address: UNISWAP.factory, abi: FACTORY_ABI_PLACEHOLDER, functionName: 'getPool',
    args: [tokenA, tokenB, FEE],
  });
  if (!pool || pool === '0x0000000000000000000000000000000000000000') {
    throw new Error('getPool returned the zero address after createPool - wrong factory address for this chain?');
  }
  console.log(`pool ${pool} (tx ${createHash})`);

  // Price: token1 per token0 = REFERENCE_PRICE if A is token0, else its inverse.
  const aIsToken0 = tokenA.toLowerCase() < tokenB.toLowerCase();
  const priceNum = aIsToken0 ? BigInt(REFERENCE_PRICE) : 1n;
  const priceDen = aIsToken0 ? 1n : BigInt(REFERENCE_PRICE);
  const sqrtPriceX96 = isqrt((priceNum << 192n) / priceDen);
  const initHash = await wallet.writeContract({
    address: pool,
    abi: [{ type: 'function', name: 'initialize', stateMutability: 'nonpayable', inputs: [{ name: 'sqrtPriceX96', type: 'uint160' }], outputs: [] }],
    functionName: 'initialize', args: [sqrtPriceX96], gas: 500000n,
  });
  const initReceipt = await pub.waitForTransactionReceipt({ hash: initHash });
  if (initReceipt.status !== 'success') throw new Error(`initialize reverted (tx ${initHash})`);
  console.log(`initialized at sqrtPriceX96 ${sqrtPriceX96} (tx ${initHash})`);

  // Seed full-range liquidity from the agent wallet.
  const amount = parseUnits('100000', 18);
  for (const token of [tokenA, tokenB]) {
    const h = await wallet.writeContract({
      address: token,
      abi: [{ type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ name: '', type: 'bool' }] }],
      functionName: 'approve', args: [UNISWAP.positionManager, amount],
    });
    const r = await pub.waitForTransactionReceipt({ hash: h });
    if (r.status !== 'success') throw new Error(`approve reverted (tx ${h})`);
  }
  const mintHash = await wallet.writeContract({
    address: UNISWAP.positionManager,
    abi: [{
      type: 'function', name: 'mint', stateMutability: 'payable',
      inputs: [{
        name: 'params', type: 'tuple',
        components: [
          { name: 'token0', type: 'address' }, { name: 'token1', type: 'address' },
          { name: 'fee', type: 'uint24' }, { name: 'tickLower', type: 'int24' },
          { name: 'tickUpper', type: 'int24' }, { name: 'amount0Desired', type: 'uint256' },
          { name: 'amount1Desired', type: 'uint256' }, { name: 'amount0Min', type: 'uint256' },
          { name: 'amount1Min', type: 'uint256' }, { name: 'recipient', type: 'address' },
          { name: 'deadline', type: 'uint256' },
        ],
      }],
      outputs: [
        { name: 'tokenId', type: 'uint256' }, { name: 'liquidity', type: 'uint128' },
        { name: 'amount0', type: 'uint256' }, { name: 'amount1', type: 'uint256' },
      ],
    }],
    functionName: 'mint',
    args: [{
      token0: aIsToken0 ? tokenA : tokenB,
      token1: aIsToken0 ? tokenB : tokenA,
      fee: FEE, tickLower: -887220, tickUpper: 887220,
      amount0Desired: amount, amount1Desired: amount,
      amount0Min: 0n, amount1Min: 0n, recipient: agent,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
    }],
    // No explicit gas cap: the 1.5M fork-based cap ran out of gas on live
    // Sepolia (mint tx 0xfea89207..., 5 Dec) - let viem estimate.
  });
  const mintReceipt = await pub.waitForTransactionReceipt({ hash: mintHash });
  if (mintReceipt.status !== 'success') throw new Error(`liquidity mint reverted (tx ${mintHash})`);
  console.log(`liquidity minted (tx ${mintHash})`);

  // Anchor the pool's reference to the real market: record the mainnet
  // price of the reference pair (WETH/USDC 0.05%) at setup time. The act
  // leg mirrors its target from this pair's live price (see src/act.js).
  let refPairPriceAtSetup = null;
  try {
    const { clients, resolvePool, readPoolState } = await import('../src/chain.js');
    const { REFERENCE_PAIR } = await import('../src/config.js');
    const resolved = await resolvePool(clients.mainnet, REFERENCE_PAIR);
    if (resolved) {
      const refState = await readPoolState(clients.mainnet, resolved);
      refPairPriceAtSetup = refState.price;
      console.log(`reference pair ${REFERENCE_PAIR.base}/${REFERENCE_PAIR.quote} mainnet price at setup: ${refPairPriceAtSetup}`);
    }
  } catch (e) {
    console.log(`could not read the mainnet reference price (${e.message}); act leg will use the static reference`);
  }

  const deployment = {
    chain: 'sepolia',
    tokenA, tokenB, symbolA: 'PTA', symbolB: 'PTB',
    pool, fee: FEE, referencePrice: REFERENCE_PRICE,
    referencePair: 'WETH/USDC', referenceFee: 500, refPairPriceAtSetup,
    agent, createdAt: new Date().toISOString(),
    txs: { createPool: createHash, initialize: initHash, mint: mintHash },
  };
  await mkdir(path.join(ROOT, 'data'), { recursive: true });
  await writeFile(path.join(ROOT, 'data', 'sepolia-deployment.json'), JSON.stringify(deployment, null, 2) + '\n');
  console.log('wrote data/sepolia-deployment.json');
}

await main();
