export const CHAIN_ID = 1;
export const ENSO_API = "https://api.enso.finance";
export const REFERRAL_CODE = "0123456789ABCDEF";

// Tokens
export const ETH = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" as const;
export const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as const;
export const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const;
export const WETH_DECIMALS = 18;
export const USDC_DECIMALS = 6;

// Morpho Blue on Ethereum
export const MORPHO_PRIMARY =
  "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb" as const;
export const MORPHO_POSITION_ID =
  "0x94b823e6bd8ea533b4e33fbc307faea0b307301bc48763acc4d4aa4def7636cd" as const;
export const LLTV = 0.86;

// Leverage presets
export const LEVERAGE_OPTIONS = [
  { label: "1.5x", value: 1.5 },
  { label: "2x", value: 2 },
  { label: "2.5x", value: 2.5 },
  { label: "3x", value: 3 },
] as const;

// WETH mode: no wrapping needed, deposit WETH directly
export function buildWethFlashloanBundle(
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
        tokenIn: WETH,
        amountIn: amountIn.toString(),
        tokenOut: USDC,
        callback: [
          {
            protocol: "enso",
            action: "route",
            args: {
              tokenIn: USDC,
              amountIn: flashloanAmount.toString(),
              tokenOut: WETH,
              slippage: 300,
            },
          },
          {
            protocol: "enso",
            action: "balance",
            args: {
              token: WETH,
            },
          },
          {
            protocol: "morpho-markets-v1",
            action: "deposit",
            args: {
              primaryAddress: MORPHO_PRIMARY,
              positionId: MORPHO_POSITION_ID,
              tokenIn: WETH,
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
              collateral: WETH,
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

// ETH mode: wrap first, then leverage
export function buildFlashloanBundle(
  userAddress: string,
  amountIn: bigint,
  flashloanAmount: bigint,
) {
  return [
    // Step 0: Wrap ETH → WETH
    {
      protocol: "wrapped-native",
      action: "deposit",
      args: {
        primaryAddress: WETH,
        tokenIn: ETH,
        amountIn: amountIn.toString(),
        tokenOut: WETH,
      },
    },
    // Step 1: Flashloan USDC from Morpho
    {
      protocol: "morpho-markets-v1",
      action: "flashloan",
      args: {
        flashloanToken: USDC,
        flashloanAmount: flashloanAmount.toString(),
        tokenIn: WETH,
        amountIn: { useOutputOfCallAt: 0 },
        tokenOut: USDC,
        callback: [
          // Callback 0: Swap flashloaned USDC → WETH
          {
            protocol: "enso",
            action: "route",
            args: {
              tokenIn: USDC,
              amountIn: flashloanAmount.toString(),
              tokenOut: WETH,
              slippage: 300,
            },
          },
          // Callback 1: Get total WETH balance (user's wrapped + swapped)
          {
            protocol: "enso",
            action: "balance",
            args: {
              token: WETH,
            },
          },
          // Callback 2: Deposit all WETH as collateral in Morpho
          {
            protocol: "morpho-markets-v1",
            action: "deposit",
            args: {
              primaryAddress: MORPHO_PRIMARY,
              positionId: MORPHO_POSITION_ID,
              tokenIn: WETH,
              amountIn: { useOutputOfCallAt: 1 },
              onBehalfOf: userAddress,
            },
          },
          // Callback 3: Borrow USDC to repay flashloan
          {
            protocol: "morpho-markets-v1",
            action: "borrow",
            args: {
              primaryAddress: MORPHO_PRIMARY,
              positionId: MORPHO_POSITION_ID,
              collateral: WETH,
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
