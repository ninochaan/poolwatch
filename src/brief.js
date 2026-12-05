// Brief generation: every detected event becomes a short plain-language
// brief. All figures come from the event facts (computed on-chain data);
// the wording is template-based and deterministic - no model writes numbers.

import { keccak256, toHex } from 'viem';

function fmtPrice(x) {
  if (x >= 100) return x.toFixed(2);
  if (x >= 1) return x.toFixed(4);
  return x.toPrecision(4);
}

function fmtPct(x) {
  const sign = x > 0 ? '+' : '';
  return `${sign}${x.toFixed(2)}%`;
}

// Magnitude for headlines, where the direction is already in the wording
// ("fell 0.96%") - a signed value there produced "fell +0.96%".
function fmtAbsPct(x) {
  return `${Math.abs(x).toFixed(2)}%`;
}

export function briefText(event) {
  const feePct = (event.fee / 10000).toFixed(2);
  switch (event.kind) {
    case 'price-move': {
      const f = event.facts;
      const arrow = event.direction === 'up' ? 'rose' : 'fell';
      return {
        headline: `${event.pair} ${arrow} ${fmtAbsPct(f.changePct)} to ${fmtPrice(f.priceAfter)}`,
        body:
          `The ${event.pair} pool (fee tier ${feePct}%) ${arrow} from ${fmtPrice(f.priceBefore)} ` +
          `to ${fmtPrice(f.priceAfter)} ${event.pair.split('/')[1]} per ${event.pair.split('/')[0]} ` +
          `(${fmtPct(f.changePct)}). Tick moved ${f.tickBefore} -> ${f.tickAfter}. ` +
          `Pool: ${event.pool}.`,
      };
    }
    case 'liquidity-change': {
      const f = event.facts;
      const verb = event.direction === 'up' ? 'grew' : 'shrank';
      return {
        headline: `${event.pair} liquidity ${verb} ${fmtAbsPct(f.changePct)}`,
        body:
          `Active liquidity in the ${event.pair} pool (fee tier ${feePct}%) ${verb} ` +
          `${fmtPct(f.changePct)}, from ${f.liquidityBefore} to ${f.liquidityAfter} (raw in-range units). ` +
          `Pool: ${event.pool}.`,
      };
    }
    case 'new-pool': {
      const f = event.facts;
      return {
        headline: `New ${event.pair} pool created (fee tier ${feePct}%)`,
        body:
          `A new Uniswap v3 pool for ${event.pair} was created at ${event.pool} ` +
          `with a ${(event.fee / 10000).toFixed(2)}% fee tier, in block ${f.blockNumber} ` +
          `(tx ${f.txHash}). New fee tiers usually mean traders or LPs wanted a different price of risk for this pair.`,
      };
    }
    case 'agent-action': {
      const f = event.facts;
      const market = f.refPair
        ? ` Market signal: the pool's reference is mirrored from ${f.refPair} on mainnet ` +
          `(${Number(f.refPairPriceAtSetup).toFixed(2)} at setup -> ${Number(f.refPairPriceNow).toFixed(2)} now, ` +
          `target ${Number(f.referenceDynamic).toFixed(6)} vs static ${f.referenceStatic})` +
          (f.triggerBriefId ? `, carried by watch brief ${f.triggerBriefId} (${f.triggerBriefHash}).` : '.')
        : '';
      return {
        headline: `Agent acted on ${event.pair}: swapped ${f.amountIn} ${f.tokenIn} -> ${f.amountOut} ${f.tokenOut}`,
        body:
          `Trigger: ${f.trigger}. The agent quoted the swap on Uniswap v3 (Sepolia), simulated it, ` +
          `then executed it. Amount in: ${f.amountIn} ${f.tokenIn}. Amount out: ${f.amountOut} ${f.tokenOut}. ` +
          `Quoted out before execution: ${f.quotedOut} ${f.tokenOut}. Transaction: ${f.txHash} ` +
          `(Sepolia, pool ${event.pool}).${market}`,
      };
    }
    default:
      return { headline: `${event.kind} on ${event.pair}`, body: JSON.stringify(event.facts) };
  }
}

/** Build a full brief record with a content hash (tamper-evident ledger). */
export function buildBrief(event, seq, now = new Date()) {
  const { headline, body } = briefText(event);
  const brief = {
    id: `brief-${String(seq).padStart(4, '0')}`,
    seq,
    ts: now.toISOString(),
    kind: event.kind,
    pair: event.pair,
    pool: event.pool,
    headline,
    body,
    facts: event.facts,
  };
  brief.hash = keccak256(toHex(JSON.stringify({ ...brief, hash: undefined })));
  return brief;
}

export function briefToMarkdown(brief) {
  return `# ${brief.headline}\n\n${brief.body}\n\n- Brief: ${brief.id}\n- Time (UTC): ${brief.ts}\n- Kind: ${brief.kind}\n- Content hash (keccak256): ${brief.hash}\n`;
}
