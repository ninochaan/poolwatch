// Unit tests for PoolWatch's deterministic core: price math, detectors,
// brief hashing. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceFromSqrt } from '../src/chain.js';
import { detectPoolEvents } from '../src/detect.js';
import { buildBrief } from '../src/brief.js';

test('priceFromSqrt: sqrtPrice for price 1.0 returns 1', () => {
  const sqrtOne = 1n << 96n; // sqrt(1) * 2^96
  assert.equal(priceFromSqrt(sqrtOne, 18, 18), 1);
});

test('priceFromSqrt: known WETH/USDC-like value', () => {
  // sqrtPriceX96 ~= sqrt(3000 * 10^(6-18)) * 2^96 -> price 3000 USDC per WETH
  // price_raw (USDC base units per WETH base unit) = 3000e6 / 1e18 = 3e-9
  const target = 3e-9;
  const sqrtPrice = BigInt(Math.floor(Math.sqrt(target) * 2 ** 96));
  const price = priceFromSqrt(sqrtPrice, 18, 6);
  assert.ok(Math.abs(price - 3000) / 3000 < 0.001, `got ${price}`);
});

test('priceFromSqrt: decimals adjustment', () => {
  const sqrtOne = 1n << 96n;
  // raw price 1.0 with token0 at 18 decimals and token1 at 6:
  // 1 whole token0 buys 10^18 base units of token0 worth of token1
  // = 10^(18-6) whole token1.
  const p = priceFromSqrt(sqrtOne, 18, 6);
  assert.ok(Math.abs(p - 1e12) / 1e12 < 1e-9, `got ${p}`);
});

const baseState = {
  pool: '0xpool', pair: 'WETH/USDC', fee: 500, price: 3000, tick: -200000,
  liquidity: '1000000000000',
};

test('detector: no event below thresholds', () => {
  const next = { ...baseState, price: 3001, liquidity: '1001000000000' };
  assert.equal(detectPoolEvents(baseState, next).length, 0);
});

test('detector: price move above 0.5% fires', () => {
  const next = { ...baseState, price: 3020 };
  const events = detectPoolEvents(baseState, next);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'price-move');
  assert.equal(events[0].direction, 'up');
});

test('detector: liquidity drop fires', () => {
  const next = { ...baseState, liquidity: '900000000000' };
  const events = detectPoolEvents(baseState, next);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'liquidity-change');
  assert.equal(events[0].direction, 'down');
});

test('detector: first sighting is a baseline, not an event', () => {
  assert.equal(detectPoolEvents(null, baseState).length, 0);
});

test('brief: hash is deterministic and content-bound', () => {
  const event = {
    kind: 'price-move', pool: '0xpool', pair: 'WETH/USDC', fee: 500, direction: 'up',
    facts: { priceBefore: 3000, priceAfter: 3020, changePct: 0.6667, tickBefore: -200000, tickAfter: -199900 },
  };
  const now = new Date('2026-12-05T00:00:00Z');
  const a = buildBrief(event, 1, now);
  const b = buildBrief(event, 1, now);
  assert.equal(a.hash, b.hash);
  assert.match(a.hash, /^0x[0-9a-f]{64}$/);
  const c = buildBrief({ ...event, facts: { ...event.facts, priceAfter: 3021 } }, 1, now);
  assert.notEqual(a.hash, c.hash);
});

test('brief headline: a downward price move reads "fell X%" with no plus sign', () => {
  const brief = buildBrief({
    kind: 'price-move', pair: 'WETH/USDC', pool: '0xpool', fee: 500, direction: 'down',
    facts: { priceBefore: 1400, priceAfter: 1386.5, changePct: -0.96, tickBefore: 10, tickAfter: 9 },
  }, 1, new Date('2026-12-05T00:00:00Z'));
  assert.match(brief.headline, /fell 0\.96%/);
  assert.ok(!brief.headline.includes('+'), brief.headline);
  assert.match(brief.body, /\(-0\.96%\)/);
});

test('brief headline: agent action prints each amount once, with its symbol', () => {
  const brief = buildBrief({
    kind: 'agent-action', pair: 'PTA/PTB', pool: '0xpool', fee: 3000,
    facts: {
      trigger: 'test', tokenIn: 'PTB', tokenOut: 'PTA',
      amountIn: '10', amountOut: '12.5', quotedOut: '12.5', txHash: '0xtx', chain: 'sepolia',
    },
  }, 2, new Date('2026-12-05T00:00:00Z'));
  assert.equal(brief.headline, 'Agent acted on PTA/PTB: swapped 10 PTB -> 12.5 PTA');
});

test('dynamicReference: mirrors the static reference by the market move', async () => {
  const { dynamicReference } = await import('../src/act.js');
  // Market fell 1% since setup -> target falls 1%: 2 * (1382.67/1396.08)
  const dyn = dynamicReference(2, 1396.08, 1382.67);
  assert.ok(Math.abs(dyn - 1.98079) < 0.0001, `got ${dyn}`);
  // No signal / bad inputs -> static reference unchanged
  assert.equal(dynamicReference(2, null, 100), 2);
  assert.equal(dynamicReference(2, 100, 0), 2);
  assert.equal(dynamicReference(2, 100, 100), 2);
});
