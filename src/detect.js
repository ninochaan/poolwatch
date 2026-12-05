// Event detectors: pure functions over two pool-state snapshots.
// Deterministic by design - the same inputs always produce the same events.

import { THRESHOLDS } from './config.js';

function pctChange(prev, next) {
  if (prev === 0) return next === 0 ? 0 : Infinity;
  return (next - prev) / prev;
}

/**
 * Compare the previous state of a pool with the current one.
 * Returns a list of events: { kind, pool, pair, fee, facts, direction }.
 */
export function detectPoolEvents(prev, next) {
  const events = [];
  if (!prev) return events; // first sighting establishes the baseline

  const priceDelta = pctChange(prev.price, next.price);
  if (Math.abs(priceDelta) >= THRESHOLDS.priceMovePct) {
    events.push({
      kind: 'price-move',
      pool: next.pool, pair: next.pair, fee: next.fee,
      direction: priceDelta > 0 ? 'up' : 'down',
      facts: {
        priceBefore: prev.price, priceAfter: next.price,
        changePct: priceDelta * 100,
        tickBefore: prev.tick, tickAfter: next.tick,
      },
    });
  }

  const prevLiq = BigInt(prev.liquidity);
  const nextLiq = BigInt(next.liquidity);
  if (prevLiq > 0n) {
    const liqDelta = Number((nextLiq - prevLiq) * 100000n / prevLiq) / 100000;
    if (Math.abs(liqDelta) >= THRESHOLDS.liquidityChangePct) {
      events.push({
        kind: 'liquidity-change',
        pool: next.pool, pair: next.pair, fee: next.fee,
        direction: liqDelta > 0 ? 'up' : 'down',
        facts: {
          liquidityBefore: prev.liquidity, liquidityAfter: next.liquidity,
          changePct: liqDelta * 100,
        },
      });
    }
  }
  return events;
}

/** Turn a PoolCreated log into an event if it matches a watched pair. */
export function detectNewPoolEvent(created, pairWatch, tokensBySymbol) {
  const syms = new Set([created.token0, created.token1]);
  for (const pair of pairWatch) {
    if (syms.has(pair.base) && syms.has(pair.quote)) {
      return {
        kind: 'new-pool',
        pool: created.pool,
        pair: `${pair.base}/${pair.quote}`,
        fee: created.fee,
        direction: 'new',
        facts: {
          token0: created.token0, token1: created.token1,
          blockNumber: created.blockNumber, txHash: created.txHash,
        },
      };
    }
  }
  return null;
}
