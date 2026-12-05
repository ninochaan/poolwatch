// Chain reads for PoolWatch: Uniswap v3 pool state via public RPC (viem).
// All numbers in briefs come from these reads and the deterministic math
// below - nothing is estimated or invented.

import { createPublicClient, http, parseAbiItem } from 'viem';
import { mainnet, sepolia } from 'viem/chains';
import { RPC, UNISWAP, TOKENS } from './config.js';

export const clients = {
  mainnet: createPublicClient({ chain: mainnet, transport: http(RPC.mainnet) }),
  sepolia: createPublicClient({ chain: sepolia, transport: http(RPC.sepolia) }),
};

export const FACTORY_ABI = [
  {
    type: 'function', name: 'getPool', stateMutability: 'view',
    inputs: [
      { name: 'tokenA', type: 'address' },
      { name: 'tokenB', type: 'address' },
      { name: 'fee', type: 'uint24' },
    ],
    outputs: [{ name: 'pool', type: 'address' }],
  },
];

export const POOL_ABI = [
  {
    type: 'function', name: 'slot0', stateMutability: 'view', inputs: [],
    outputs: [
      { name: 'sqrtPriceX96', type: 'uint160' },
      { name: 'tick', type: 'int24' },
      { name: 'observationIndex', type: 'uint16' },
      { name: 'observationCardinality', type: 'uint16' },
      { name: 'observationCardinalityNext', type: 'uint16' },
      { name: 'feeProtocol', type: 'uint8' },
      { name: 'unlocked', type: 'bool' },
    ],
  },
  { type: 'function', name: 'liquidity', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint128' }] },
  { type: 'function', name: 'token0', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'token1', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'fee', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint24' }] },
];

export const ERC20_ABI = [
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'string' }] },
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint8' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  {
    type: 'function', name: 'approve', stateMutability: 'nonpayable',
    inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function', name: 'allowance', stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
];

const ZERO = '0x0000000000000000000000000000000000000000';

/** Human price of token0 expressed in token1, from sqrtPriceX96. */
export function priceFromSqrt(sqrtPriceX96, decimals0, decimals1) {
  // price_raw = (sqrtPriceX96 / 2^96)^2  (token1 base units per token0 base unit)
  // human price = price_raw * 10^(decimals0 - decimals1)
  const numerator = sqrtPriceX96 * sqrtPriceX96 * 10n ** BigInt(Math.max(decimals0 - decimals1, 0));
  const denominator = (1n << 192n) * 10n ** BigInt(Math.max(decimals1 - decimals0, 0));
  // Keep 10 significant decimal places through the division.
  const scaled = (numerator * 10n ** 18n) / denominator;
  return Number(scaled) / 1e18;
}

/** Resolve a watchlist entry to its live pool address via the Factory. */
export async function resolvePool(client, entry, chainName = 'mainnet') {
  const tokens = TOKENS[chainName];
  const a = tokens[entry.base];
  const b = tokens[entry.quote];
  if (!a || !b) throw new Error(`unknown token in watchlist entry ${JSON.stringify(entry)}`);
  const pool = await client.readContract({
    address: UNISWAP.factory[chainName], abi: FACTORY_ABI, functionName: 'getPool',
    args: [a.address, b.address, entry.fee],
  });
  if (pool === ZERO) return null;
  return { pool, base: entry.base, quote: entry.quote, fee: entry.fee };
}

/** Read the full state of one pool and orient the price as quote-per-base. */
export async function readPoolState(client, resolved, chainName = 'mainnet') {
  const tokens = TOKENS[chainName];
  const [slot0, liquidity, token0] = await Promise.all([
    client.readContract({ address: resolved.pool, abi: POOL_ABI, functionName: 'slot0' }),
    client.readContract({ address: resolved.pool, abi: POOL_ABI, functionName: 'liquidity' }),
    client.readContract({ address: resolved.pool, abi: POOL_ABI, functionName: 'token0' }),
  ]);
  const baseToken = tokens[resolved.base];
  const quoteToken = tokens[resolved.quote];
  const baseIsToken0 = token0.toLowerCase() === baseToken.address.toLowerCase();
  const rawPrice = baseIsToken0
    ? priceFromSqrt(slot0.sqrtPriceX96 ?? slot0[0], baseToken.decimals, quoteToken.decimals)
    : 1 / priceFromSqrt(slot0.sqrtPriceX96 ?? slot0[0], quoteToken.decimals, baseToken.decimals);
  return {
    pool: resolved.pool,
    pair: `${resolved.base}/${resolved.quote}`,
    base: resolved.base,
    quote: resolved.quote,
    fee: resolved.fee,
    price: rawPrice,
    tick: Number(slot0.tick ?? slot0[1]),
    liquidity: liquidity.toString(),
  };
}

export const POOL_CREATED_EVENT = parseAbiItem(
  'event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)'
);

/** Scan Factory PoolCreated logs for watched pairs between two blocks. */
export async function scanNewPools(client, fromBlock, toBlock, chainName = 'mainnet') {
  const tokens = TOKENS[chainName];
  const logs = await client.getLogs({
    address: UNISWAP.factory[chainName], event: POOL_CREATED_EVENT, fromBlock, toBlock,
  });
  return logs.map((log) => {
    const byAddress = {};
    for (const [sym, t] of Object.entries(tokens)) byAddress[t.address.toLowerCase()] = sym;
    return {
      token0: byAddress[log.args.token0.toLowerCase()] || log.args.token0,
      token1: byAddress[log.args.token1.toLowerCase()] || log.args.token1,
      fee: Number(log.args.fee),
      pool: log.args.pool,
      blockNumber: log.blockNumber.toString(),
      txHash: log.transactionHash,
    };
  });
}
