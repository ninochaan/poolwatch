// Push the Sepolia pool price away from its reference price, so the
// agent's next act cycle has a real deviation to correct. Used for
// rehearsals and to set up the demo. Trades only the pool's test tokens.
//
// Usage: AGENT_PRIVATE_KEY=0x... node scripts/disturb.mjs [amount] [A|B]
//   amount: human units of the input token (default 500)
//   A|B:    which token to sell (default A)

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http, parseUnits, formatUnits } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { ROUTER_ABI, readCustomPoolState } from '../src/act.js';
import { ERC20_ABI } from '../src/chain.js';
import { UNISWAP } from './lib-uniswap.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC_URL = process.env.RPC_URL || process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com';

const amount = process.argv[2] || '500';
const sell = (process.argv[3] || 'A').toUpperCase();

const deployment = JSON.parse(await readFile(path.join(ROOT, 'data', 'sepolia-deployment.json'), 'utf8'));
const key = process.env.AGENT_PRIVATE_KEY;
if (!key) throw new Error('AGENT_PRIVATE_KEY not set');
const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
const pub = createPublicClient({ chain: sepolia, transport: http(RPC_URL) });
const wallet = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });

const before = await readCustomPoolState(pub, deployment.pool);
const tokenIn = sell === 'A' ? deployment.tokenA : deployment.tokenB;
const tokenOut = sell === 'A' ? deployment.tokenB : deployment.tokenA;
const amountIn = parseUnits(amount, 18);

const allowance = await pub.readContract({
  address: tokenIn, abi: ERC20_ABI, functionName: 'allowance', args: [account.address, UNISWAP.swapRouter02],
});
if (allowance < amountIn) {
  const h = await wallet.writeContract({ address: tokenIn, abi: ERC20_ABI, functionName: 'approve', args: [UNISWAP.swapRouter02, amountIn] });
  await pub.waitForTransactionReceipt({ hash: h });
}
const hash = await wallet.writeContract({
  address: UNISWAP.swapRouter02, abi: ROUTER_ABI, functionName: 'exactInputSingle',
  args: [{ tokenIn, tokenOut, fee: deployment.fee, recipient: account.address, amountIn, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
});
await pub.waitForTransactionReceipt({ hash });
const after = await readCustomPoolState(pub, deployment.pool);
const priceA = (s) => (deployment.tokenA.toLowerCase() === s.token0.address.toLowerCase() ? s.price : 1 / s.price);
console.log(`sold ${amount} ${sell} (tx ${hash})`);
console.log(`price (B per A): ${priceA(before).toFixed(6)} -> ${priceA(after).toFixed(6)} (reference ${deployment.referencePrice})`);
