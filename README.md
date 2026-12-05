# PoolWatch — an autonomous Uniswap watcher agent with an ENS identity

PoolWatch is an autonomous agent that watches Uniswap v3 pools around the clock and **acts** on what it sees.

- **Watch.** It polls a watchlist of Uniswap v3 pools on Ethereum mainnet (price, in-range liquidity, tick) and scans the Uniswap Factory for newly created pools for the pairs it follows.
- **Brief.** When a price moves beyond a threshold, liquidity shifts, or a new pool appears, the agent writes a short plain-language brief. Every number in every brief is computed by the code from raw chain data — nothing is estimated. Each brief is hashed (keccak256) and appended to a public, tamper-evident ledger.
- **Act.** On Sepolia, the agent runs its own Uniswap v3 pool (seeded with two worthless test tokens). Its target price is mirrored from the real market: the reference recorded at setup is scaled by how much the watched mainnet WETH/USDC pool has moved since setup, so a genuine market move is what the agent trades against. When the pool's price drifts from that mirrored target, the agent quotes the corrective swap on QuoterV2, simulates it with `eth_call`, executes it on SwapRouter02, and briefs the action with its transaction hash and the watch brief that carried the signal.
- **Prove it under its own name.** The agent has an ENS name. Its watchlist configuration lives in the name's text records; after every brief and every action it publishes the latest brief hash, a resolvable brief URI, the cumulative brief count, and the last action transaction into those records. Anyone can resolve the name and check the agent's claims against this public ledger — the dashboard does exactly that, live in the browser.

Built for **ETHGlobal Agentic Markets** (December 2026), Start from Scratch track, solo.

## Partner integrations

- **Uniswap** — the agent is built on the Uniswap v3 stack end to end: Factory `getPool`/`PoolCreated`, pool `slot0`/`liquidity` reads, QuoterV2 quotes, SwapRouter02 execution, NonfungiblePositionManager liquidity seeding.
- **ENS** — the agent's identity and public bulletin board: configuration read from text records, live resolution of the agent's address and records, and publication of brief hashes / URIs / action receipts to its own name. The dashboard verifies ENS records against the ledger client-side. Registration runs through the **ENSv2** registrar: ENSv1 .eth registration is disabled on Sepolia (verified on-chain), and the shared ENSv2 PublicResolver cannot authorize record writes for v2-native names, so the agent deploys its own minimal resolver (`contracts/AgentResolver.sol`).

## Quick start

Requirements: Node.js ≥ 20. No API keys are needed for the watch leg (public RPC).

```bash
npm install
npm test                  # unit tests: price math, detectors, brief hashing
node src/agent.js cycle   # one mainnet watch cycle -> writes site/data/*
```

Serve the dashboard locally:

```bash
npx serve site            # or any static server; open the printed URL
```

### Sepolia act leg (one-time setup)

The act leg trades only worthless test tokens in the agent's own pool, from the agent's own wallet, on Sepolia testnet.

```bash
# 1. Fund a burner wallet with a little Sepolia ETH (testnet faucet).
# 2. Compile the test token (Foundry), then deploy tokens, create + seed
#    the pool (writes data/sepolia-deployment.json):
forge build
AGENT_PRIVATE_KEY=0x... node scripts/setup-sepolia.mjs
# 3. Register the agent's ENS name on Sepolia + set initial records:
AGENT_PRIVATE_KEY=0x... AGENT_ENS_NAME=poolwatch-agent.eth node scripts/register-ens.mjs
# 4. Run act cycles (quote -> simulate -> execute -> brief -> publish to ENS):
AGENT_PRIVATE_KEY=0x... AGENT_ENS_NAME=poolwatch-agent.eth node src/agent.js act
node src/agent.js ens-status   # with AGENT_ENS_NAME set: print the identity card
```

All scripts accept `RPC_URL` to point at a local fork (e.g. anvil) for rehearsal, and verify contract addresses by probing them before sending any transaction.

## How it runs in public

`.github/workflows/watch.yml` runs a watch cycle every 30 minutes. Generated output is committed to the **`data` branch** (the dashboard + `data/*.json` + brief files); `main` keeps a clean human commit history. GitHub Pages serves the dashboard from the `data` branch.

## Layout

```
src/
  config.js   watchlist, thresholds, contract addresses, ENS keys
  chain.js    Uniswap v3 reads + price math (viem, public RPC)
  detect.js   event detectors (pure functions)
  brief.js    plain-language brief generation + keccak256 ledger hashing
  ens.js      ENS identity: resolve, read records, publish records
  act.js      Sepolia act leg: quote -> simulate -> execute
  agent.js    CLI: cycle | act | ens-status
scripts/
  setup-sepolia.mjs    deploy test tokens, create + seed the pool
  register-ens.mjs     register the agent's ENS name (verified probes first)
  lib-uniswap.js       shared addresses/ABIs for scripts
contracts/TestToken.sol  minimal test ERC-20 (Sepolia only, public mint)
site/         the dashboard (static, no build step) + generated data
test/         node:test unit tests
```

## Safety

- The watch leg is read-only. The act leg runs only on Sepolia, only in the agent's own pool, only with test tokens, only from the agent's own burner wallet. No mainnet funds, no third-party assets, ever.
- The agent's mandate is narrow and auditable: trade its pool back toward its market-mirrored reference price, with a 1% slippage guard, after a successful simulation.

## License

MIT
