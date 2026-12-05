// The act leg (Sepolia): when a trigger fires, the agent does not just
// report - it trades. Pipeline: read pool -> compare with the reference
// price -> quote on QuoterV2 -> simulate the swap with eth_call ->
// execute on SwapRouter02 -> report with the transaction hash.
//
// The agent's mandate is narrow and on-chain verifiable: keep its own
// seeded Sepolia pool near the reference price recorded when the pool was
// created. It only ever trades the two test tokens in that one pool, with
// its own wallet, on testnet.

import { parseUnits, formatUnits } from 'viem';
import { clients, POOL_ABI, ERC20_ABI, priceFromSqrt } from './chain.js';
import { UNISWAP } from './config.js';

export const QUOTER_ABI = [
  {
    type: 'function', name: 'quoteExactInputSingle', stateMutability: 'nonpayable',
    inputs: [{
      name: 'params', type: 'tuple',
      components: [
        { name: 'tokenIn', type: 'address' },
        { name: 'tokenOut', type: 'address' },
        { name: 'amountIn', type: 'uint256' },
        { name: 'fee', type: 'uint24' },
        { name: 'sqrtPriceLimitX96', type: 'uint160' },
      ],
    }],
    outputs: [
      { name: 'amountOut', type: 'uint256' },
      { name: 'sqrtPriceX96After', type: 'uint160' },
      { name: 'initializedTicksCrossed', type: 'uint32' },
      { name: 'gasEstimate', type: 'uint256' },
    ],
  },
];

export const ROUTER_ABI = [
  {
    type: 'function', name: 'exactInputSingle', stateMutability: 'payable',
    inputs: [{
      name: 'params', type: 'tuple',
      components: [
        { name: 'tokenIn', type: 'address' },
        { name: 'tokenOut', type: 'address' },
        { name: 'fee', type: 'uint24' },
        { name: 'recipient', type: 'address' },
        { name: 'amountIn', type: 'uint256' },
        { name: 'amountOutMinimum', type: 'uint256' },
        { name: 'sqrtPriceLimitX96', type: 'uint160' },
      ],
    }],
    outputs: [{ name: 'amountOut', type: 'uint256' }],
  },
];

/** Read a pool whose tokens are not in the static config (our test tokens). */
export async function readCustomPoolState(client, poolAddress) {
  const [slot0, liquidity, token0Addr, token1Addr] = await Promise.all([
    client.readContract({ address: poolAddress, abi: POOL_ABI, functionName: 'slot0' }),
    client.readContract({ address: poolAddress, abi: POOL_ABI, functionName: 'liquidity' }),
    client.readContract({ address: poolAddress, abi: POOL_ABI, functionName: 'token0' }),
    client.readContract({ address: poolAddress, abi: POOL_ABI, functionName: 'token1' }),
  ]);
  const meta = async (addr) => {
    const [symbol, decimals] = await Promise.all([
      client.readContract({ address: addr, abi: ERC20_ABI, functionName: 'symbol' }),
      client.readContract({ address: addr, abi: ERC20_ABI, functionName: 'decimals' }),
    ]);
    return { address: addr, symbol, decimals };
  };
  const token0 = await meta(token0Addr);
  const token1 = await meta(token1Addr);
  const price = priceFromSqrt(slot0.sqrtPriceX96 ?? slot0[0], token0.decimals, token1.decimals);
  return {
    pool: poolAddress, token0, token1,
    price, // token1 per token0, human units
    tick: Number(slot0.tick ?? slot0[1]),
    liquidity: liquidity.toString(),
  };
}

export async function quoteSwap(client, { tokenIn, tokenOut, fee, amountIn }) {
  const result = await client.readContract({
    address: UNISWAP.quoterV2.sepolia, abi: QUOTER_ABI, functionName: 'quoteExactInputSingle',
    args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }],
  });
  return { amountOut: result[0], sqrtPriceX96After: result[1], gasEstimate: result[3] };
}

/**
 * The act leg's reference price is mirrored from a real mainnet market:
 * the static reference recorded at setup is scaled by how much the
 * reference pair (WETH/USDC) has moved since setup. A mainnet move
 * therefore moves the Sepolia pool's target - the watch leg's market
 * signal is what the act leg trades against. Falls back to the static
 * reference when no complete signal is available.
 */
export function dynamicReference(referencePrice, priceAtSetup, priceNow) {
  if (!priceAtSetup || !priceNow || priceAtSetup <= 0 || priceNow <= 0) return referencePrice;
  return referencePrice * (priceNow / priceAtSetup);
}

/**
 * Run one act cycle against the seeded Sepolia pool.
 * deployment: { pool, fee, tokenA, tokenB, referencePrice } where
 * referencePrice is tokenB-per-tokenA recorded at setup time.
 * marketSignal (optional): { refPair, refPairPriceAtSetup,
 * refPairPriceNow, triggerBriefId, triggerBriefHash } - the live mainnet
 * reference-pair price plus the watch brief that carries the signal.
 * Returns an 'agent-action' event, or { skipped: reason }.
 */
export async function runActCycle({ walletClient, deployment, agentAddress, tradeSize = '10', marketSignal = null }) {
  const client = clients.sepolia;
  const state = await readCustomPoolState(client, deployment.pool);
  const { token0, token1 } = state;
  // Orient: price is token1 per token0. Map deployment A/B onto token0/token1.
  const aIsToken0 = deployment.tokenA.toLowerCase() === token0.address.toLowerCase();
  const priceA = aIsToken0 ? state.price : 1 / state.price; // tokenB per tokenA
  const ref = marketSignal
    ? dynamicReference(deployment.referencePrice, marketSignal.refPairPriceAtSetup, marketSignal.refPairPriceNow)
    : deployment.referencePrice;
  const mirrored = marketSignal && ref !== deployment.referencePrice;
  const refContext = mirrored
    ? `the market-mirrored reference ${ref.toFixed(6)} (static ${deployment.referencePrice}, moved by ${marketSignal.refPair} ${marketSignal.refPairPriceAtSetup.toFixed(2)} -> ${marketSignal.refPairPriceNow.toFixed(2)} since setup)`
    : `the reference ${ref}`;
  const deviation = (priceA - ref) / ref;
  const band = 0.001; // 0.1% dead-band around the reference price

  let tokenIn; let tokenOut; let trigger;
  if (deviation < -band) {
    // A is cheap vs reference: buy A with B (pushes price up).
    tokenIn = aIsToken0 ? token1 : token0;
    tokenOut = aIsToken0 ? token0 : token1;
    trigger = `Pool price ${priceA.toFixed(6)} B per A is ${(Math.abs(deviation) * 100).toFixed(2)}% below ${refContext}; buying A to push it back`;
  } else if (deviation > band) {
    tokenIn = aIsToken0 ? token0 : token1;
    tokenOut = aIsToken0 ? token1 : token0;
    trigger = `Pool price ${priceA.toFixed(6)} B per A is ${(deviation * 100).toFixed(2)}% above ${refContext}; selling A to push it back`;
  } else {
    return { skipped: `price ${priceA.toFixed(6)} within the 0.1% band of ${refContext}; no action`, state };
  }

  const amountIn = parseUnits(tradeSize, tokenIn.decimals);

  // Approve BEFORE simulating: the simulation runs the real swap call,
  // which pulls tokenIn via transferFrom and would revert without it.
  const allowance = await client.readContract({
    address: tokenIn.address, abi: ERC20_ABI, functionName: 'allowance',
    args: [agentAddress, UNISWAP.swapRouter02.sepolia],
  });
  if (allowance < amountIn) {
    const approveHash = await walletClient.writeContract({
      address: tokenIn.address, abi: ERC20_ABI, functionName: 'approve',
      args: [UNISWAP.swapRouter02.sepolia, amountIn],
    });
    const approveReceipt = await client.waitForTransactionReceipt({ hash: approveHash });
    if (approveReceipt.status !== 'success') throw new Error(`approve reverted (tx ${approveHash})`);
  }

  const quote = await quoteSwap(client, {
    tokenIn: tokenIn.address, tokenOut: tokenOut.address, fee: deployment.fee, amountIn,
  });

  // Simulate: the exact call the agent is about to send.
  const swapParams = {
    tokenIn: tokenIn.address, tokenOut: tokenOut.address, fee: deployment.fee,
    recipient: agentAddress, amountIn,
    amountOutMinimum: (quote.amountOut * 99n) / 100n, // 1% slippage guard
    sqrtPriceLimitX96: 0n,
  };
  await client.simulateContract({
    address: UNISWAP.swapRouter02.sepolia, abi: ROUTER_ABI, functionName: 'exactInputSingle',
    args: [swapParams], account: agentAddress,
  });
  const balanceBefore = await client.readContract({
    address: tokenOut.address, abi: ERC20_ABI, functionName: 'balanceOf', args: [agentAddress],
  });
  const txHash = await walletClient.writeContract({
    address: UNISWAP.swapRouter02.sepolia, abi: ROUTER_ABI, functionName: 'exactInputSingle',
    args: [swapParams],
  });
  const swapReceipt = await client.waitForTransactionReceipt({ hash: txHash });
  if (swapReceipt.status !== 'success') throw new Error(`swap reverted (tx ${txHash})`);
  const balanceAfter = await client.readContract({
    address: tokenOut.address, abi: ERC20_ABI, functionName: 'balanceOf', args: [agentAddress],
  });
  const received = balanceAfter - balanceBefore;

  return {
    kind: 'agent-action',
    pool: deployment.pool,
    pair: `${deployment.symbolA}/${deployment.symbolB}`,
    fee: deployment.fee,
    direction: 'action',
    facts: {
      trigger,
      ...(marketSignal ? {
        refPair: marketSignal.refPair,
        refPairPriceAtSetup: marketSignal.refPairPriceAtSetup,
        refPairPriceNow: marketSignal.refPairPriceNow,
        referenceStatic: deployment.referencePrice,
        referenceDynamic: ref,
        triggerBriefId: marketSignal.triggerBriefId || null,
        triggerBriefHash: marketSignal.triggerBriefHash || null,
      } : {}),
      tokenIn: tokenIn.symbol, tokenOut: tokenOut.symbol,
      amountIn: `${tradeSize}`,
      amountOut: `${formatUnits(received, tokenOut.decimals)}`,
      quotedOut: `${formatUnits(quote.amountOut, tokenOut.decimals)}`,
      txHash,
      chain: 'sepolia',
    },
    state,
  };
}
