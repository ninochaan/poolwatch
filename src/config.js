// PoolWatch configuration.
// Everything here is public information: contract addresses, public RPC
// endpoints, and the default watchlist. Secrets (the agent's private key)
// are read from the environment only, never from this file.

export const RPC = {
  mainnet: process.env.MAINNET_RPC || 'https://ethereum-rpc.publicnode.com',
  sepolia: process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com',
};

// Uniswap v3 deployments. WARNING: addresses differ per chain - the
// Sepolia set below is NOT the mainnet set. Source: official Uniswap docs
// (Ethereum deployments page), each Sepolia address additionally verified
// on-chain during development (code presence + factory()/WETH9() getters
// returning the Sepolia factory / WETH).
export const UNISWAP = {
  factory: {
    mainnet: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
    sepolia: '0x0227628f3F023bb0B980b67D528571c95c6DaC1c',
  },
  positionManager: {
    mainnet: '0xC36442b4a4522E871399CD717aBDD847Ab11FE88',
    sepolia: '0x1238536071E1c677A632429e3655c799b22cDA52',
  },
  quoterV2: {
    mainnet: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
    sepolia: '0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3',
  },
  swapRouter02: {
    mainnet: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
    sepolia: '0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E',
  },
};

export const TOKENS = {
  mainnet: {
    WETH: { address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', symbol: 'WETH', decimals: 18 },
    USDC: { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', decimals: 6 },
    USDT: { address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', symbol: 'USDT', decimals: 6 },
    WBTC: { address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', symbol: 'WBTC', decimals: 8 },
    DAI: { address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', symbol: 'DAI', decimals: 18 },
  },
  sepolia: {
    WETH: { address: '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14', symbol: 'WETH', decimals: 18 },
  },
};

// Default mainnet watchlist: token pair + fee tier. Pool addresses are
// resolved live from the Uniswap v3 Factory (getPool), never hard-coded.
// `pairWatch` lists pairs for which NEW pool creation (any fee tier) is
// also reported.
export const WATCHLIST = [
  { base: 'WETH', quote: 'USDC', fee: 500 },
  { base: 'WETH', quote: 'USDC', fee: 3000 },
  { base: 'WETH', quote: 'USDT', fee: 3000 },
  { base: 'WBTC', quote: 'WETH', fee: 3000 },
  { base: 'WETH', quote: 'DAI', fee: 3000 },
];
export const PAIR_WATCH = [
  { base: 'WETH', quote: 'USDC' },
  { base: 'WETH', quote: 'USDT' },
];

// Detection thresholds (fractions, e.g. 0.005 = 0.5%).
export const THRESHOLDS = {
  priceMovePct: 0.005,
  liquidityChangePct: 0.05,
};

// The agent's ENS identity. The name lives on Sepolia (testnet identity for
// a testnet-acting agent; the module works against mainnet ENS too by
// switching ENS_CHAIN). Leave empty to disable ENS features gracefully.
export const AGENT_ENS_NAME = process.env.AGENT_ENS_NAME || '';
export const ENS_CHAIN = process.env.ENS_CHAIN || 'sepolia';
export const ENS_REGISTRY = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';

// ENSv2 deployment (the live registration path - ENSv1 .eth registrations
// are disabled). Source: official ENS docs deployments page; the Sepolia
// registrar flow was verified end-to-end on a fork during development.
export const ENS_V2 = {
  sepolia: {
    registrar: '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3',
    registry: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4',
    publicResolver: '0xdc4a563d00f5c3012b699794eb9e13a561be386f',
    usdc: '0x240b0316df57887dbbe58b586508b19e633a14aa', // MockUSDC, permissionless mint
  },
};

// Text-record keys the agent uses on its own ENS name.
export const ENS_KEYS = {
  description: 'description',
  url: 'url',
  watchlist: 'poolwatch.watchlist',
  latestBriefHash: 'poolwatch.latest.hash',
  latestBriefUri: 'poolwatch.latest.uri',
  briefCount: 'poolwatch.briefs.count',
  lastActionTx: 'poolwatch.lastaction.tx',
  lastTriggerBrief: 'poolwatch.lastaction.triggerbrief',
};

// The mainnet pair the Sepolia pool's reference price is mirrored from:
// the act leg's target moves with this pair's live price (see act.js).
export const REFERENCE_PAIR = { base: 'WETH', quote: 'USDC', fee: 500 };
