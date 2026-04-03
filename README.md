# ETH/WETH Leverage on Morpho

A single-page DeFi app for leveraged ETH positions on the Morpho WETH/USDC market (Ethereum mainnet), powered by [Enso Finance](https://enso.finance) bundle API and Morpho flashloans.

## How It Works

Users deposit **ETH** or **WETH** and select a leverage multiplier (1.5x - 3x). The app builds an atomic bundle that:

1. **Wrap** ETH → WETH (skipped in WETH mode)
2. **Flashloan** USDC from Morpho
3. **Swap** flashloaned USDC → WETH via Enso route
4. **Deposit** all WETH (user's + swapped) as collateral into Morpho
5. **Borrow** USDC from Morpho to repay the flashloan

All steps execute in a single transaction via the Enso bundle API.

### WETH Mode

When depositing WETH, the wrapping step is skipped. An ERC-20 approval for WETH is checked instead.

### Health Factor

Since `totalCollateral = leverage * deposit` and `debt = (leverage - 1) * deposit`, the deposit amount cancels out:

```
HF = (leverage * LLTV) / (leverage - 1)
```

HF depends only on the leverage multiplier and LLTV (0.86), not on the deposit size:

| Leverage | Health Factor |
|----------|--------------|
| 1.5x    | 2.58         |
| 2x      | 1.72         |
| 2.5x    | 1.43         |
| 3x      | 1.29         |

Positions with HF <= 1.0 are liquidatable.

### Constraints

- The bundle response includes an approval transaction that the EOA must execute to call `setAuthorization` on the Morpho contract, granting the `ensowallet-v2` contract permission to act on behalf of the user. This is a one-time operation per wallet.

## Transaction Flow

On "Execute Leverage", the app checks which transactions are needed and batches them via EIP-5792 (`wallet_sendCalls`). Wallets without 5792 support (e.g. Rabby) receive sequential `eth_sendTransaction` calls as fallback.

```
User clicks "Execute Leverage"
            |
            v
   Build bundle via Enso API
   (returns: tx, approvals[])
            |
            v
+--[ Check Morpho setAuthorization ]--+
|   isAuthorized(user, ensowallet)?   |
|                                     |
|   YES --> skip          NO --> add  |
+-------------------------------------+
            |
            v
+--[ Check WETH allowance (WETH mode only) ]+
|   allowance(user, spender) >= amountIn?   |
|                                           |
|   YES --> skip              NO --> add    |
|   ETH mode --> skip                       |
+-------------------------------------------+
            |
            v
   Always add main leverage tx
            |
            v
+--[ Batch via EIP-5792 ]------------+
|                                     |
|   5792 supported?                   |
|   YES --> single batch prompt       |
|   NO  --> sequential fallback       |
+-------------------------------------+
```

### UX Cases

```
Case 1: ETH mode, first-time user (2 txs)
  [setAuthorization] -> [leverage tx]

Case 2: ETH mode, authorized (1 tx)
  [leverage tx]

Case 3: WETH mode, first-time user (3 txs)
  [setAuthorization] -> [approve WETH] -> [leverage tx]

Case 4: WETH mode, authorized + sufficient allowance (1 tx)
  [leverage tx]

Case 5: Insufficient balance
  Button greyed out, "Insufficient {token} balance" shown

Case 6: Health factor <= 1
  Button greyed out
```

## Enso APIs Used

| Endpoint | Purpose |
|----------|---------|
| `POST /api/v1/shortcuts/bundle` | Build and simulate the flashloan bundle |
| `GET /api/v1/wallet/approve` | Check/build ERC-20 approval for the Enso router |
| `GET /api/v1/wallet/balances` | Fetch wallet token balances |
| `GET /api/v1/prices/{chainId}/{token}` | ETH USD pricing |

## Contracts

| Contract | Address |
|----------|---------|
| WETH | `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` |
| USDC | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` |
| Morpho Blue | `0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb` |

Market: [WETH/USDC](https://app.morpho.org/ethereum/market/0x94b823e6bd8ea533b4e33fbc307faea0b307301bc48763acc4d4aa4def7636cd/weth-usdc) (LLTV: 86%)

Chain: **Ethereum** (chainId: 1)

## Setup

```bash
npm install
cp .env.example .env
# Edit .env with your API key and Ethereum RPC URL
npm run dev
```

### Environment Variables

| Variable | Description |
|----------|-------------|
| `NEXT_PUBLIC_ENSO_API_KEY` | Enso Finance API key ([get one here](https://www.enso.finance)) |
| `NEXT_PUBLIC_RPC_URL` | Ethereum mainnet RPC endpoint |

## Tech Stack

- **Next.js 14** (App Router)
- **wagmi v2** + **viem** for wallet interaction
- **Tailwind CSS** for styling
- **Enso Finance** bundle API for DeFi transaction composition

## Deploy

Deployed on Vercel. Set the environment variables in your Vercel project settings, then:

```bash
npx vercel --prod
```
