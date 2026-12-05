// Shared Uniswap v3 SEPOLIA addresses + factory ABI for the setup scripts.
// Source: official Uniswap docs (Ethereum deployments page); every address
// verified on-chain (code presence + factory() getter) during development.
// Sepolia addresses are NOT the mainnet ones.
export const UNISWAP = {
  factory: '0x0227628f3F023bb0B980b67D528571c95c6DaC1c',
  positionManager: '0x1238536071E1c677A632429e3655c799b22cDA52',
  swapRouter02: '0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E',
  quoterV2: '0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3',
};

export const FACTORY_ABI_PLACEHOLDER = [
  {
    type: 'function', name: 'getPool', stateMutability: 'view',
    inputs: [
      { name: 'tokenA', type: 'address' },
      { name: 'tokenB', type: 'address' },
      { name: 'fee', type: 'uint24' },
    ],
    outputs: [{ name: 'pool', type: 'address' }],
  },
  {
    type: 'function', name: 'createPool', stateMutability: 'nonpayable',
    inputs: [
      { name: 'tokenA', type: 'address' },
      { name: 'tokenB', type: 'address' },
      { name: 'fee', type: 'uint24' },
    ],
    outputs: [{ name: 'pool', type: 'address' }],
  },
];
