export const CHAIN_ID = 143;
export const ENSO_API = "https://api.enso.finance";
export const REFERRAL_CODE = "0123456789ABCDEF";

// Tokens (6 decimals each)
export const AHYPER = "0x7Cd231120a60F500887444a9bAF5e1BD753A5e59" as const;
export const USDC = "0x754704Bc059F8C67012fEd69BC8A327a5aafb603" as const;
export const TOKEN_DECIMALS = 6;

// Morpho
export const MORPHO_PRIMARY =
  "0xD5D960E8C380B724a48AC59E2DfF1b2CB4a1eAee" as const;
export const MORPHO_POSITION_ID =
  "0x9e8441e7af65860feac831ebc117473e3033321abf528ebc8fbde1eeaaa3a626" as const;
export const LLTV = 0.77;

// Leverage presets
export const LEVERAGE_OPTIONS = [
  { label: "1.5x", value: 1.5 },
  { label: "2x", value: 2 },
  { label: "2.5x", value: 2.5 },
  { label: "3x", value: 3 },
] as const;

export function buildUsdcFlashloanBundle(
  userAddress: string,
  amountIn: bigint,
  flashloanAmount: bigint,
) {
  return [
    {
      protocol: "hyperithm-ahyper",
      action: "deposit",
      args: {
        primaryAddress: AHYPER,
        tokenIn: USDC,
        amountIn: amountIn.toString(),
        tokenOut: AHYPER,
      },
    },
    {
      protocol: "morpho-markets-v1",
      action: "flashloan",
      args: {
        flashloanToken: USDC,
        flashloanAmount: flashloanAmount.toString(),
        tokenIn: AHYPER,
        amountIn: { useOutputOfCallAt: 0 },
        tokenOut: USDC,
        callback: [
          {
            protocol: "hyperithm-ahyper",
            action: "deposit",
            args: {
              primaryAddress: AHYPER,
              tokenIn: USDC,
              amountIn: flashloanAmount.toString(),
              tokenOut: AHYPER,
            },
          },
          {
            protocol: "enso",
            action: "balance",
            args: {
              token: AHYPER,
            },
          },
          {
            protocol: "morpho-markets-v1",
            action: "deposit",
            args: {
              primaryAddress: MORPHO_PRIMARY,
              positionId: MORPHO_POSITION_ID,
              tokenIn: AHYPER,
              amountIn: { useOutputOfCallAt: 1 },
              onBehalfOf: userAddress,
            },
          },
          {
            protocol: "morpho-markets-v1",
            action: "borrow",
            args: {
              primaryAddress: MORPHO_PRIMARY,
              positionId: MORPHO_POSITION_ID,
              collateral: AHYPER,
              tokenOut: USDC,
              amountOut: flashloanAmount.toString(),
              onBehalfOf: userAddress,
            },
          },
        ],
      },
    },
  ];
}

export function buildFlashloanBundle(
  userAddress: string,
  amountIn: bigint,
  flashloanAmount: bigint,
) {
  return [
    {
      protocol: "morpho-markets-v1",
      action: "flashloan",
      args: {
        flashloanToken: USDC,
        flashloanAmount: flashloanAmount.toString(),
        tokenIn: AHYPER,
        amountIn: amountIn.toString(),
        tokenOut: USDC,
        callback: [
          {
            protocol: "hyperithm-ahyper",
            action: "deposit",
            args: {
              primaryAddress: AHYPER,
              tokenIn: USDC,
              amountIn: flashloanAmount.toString(),
              tokenOut: AHYPER,
            },
          },
          {
            protocol: "enso",
            action: "balance",
            args: {
              token: AHYPER,
            },
          },
          {
            protocol: "morpho-markets-v1",
            action: "deposit",
            args: {
              primaryAddress: MORPHO_PRIMARY,
              positionId: MORPHO_POSITION_ID,
              tokenIn: AHYPER,
              amountIn: { useOutputOfCallAt: 1 },
              onBehalfOf: userAddress,
            },
          },
          {
            protocol: "morpho-markets-v1",
            action: "borrow",
            args: {
              primaryAddress: MORPHO_PRIMARY,
              positionId: MORPHO_POSITION_ID,
              collateral: AHYPER,
              tokenOut: USDC,
              amountOut: flashloanAmount.toString(),
              onBehalfOf: userAddress,
            },
          },
        ],
      },
    },
  ];
}
