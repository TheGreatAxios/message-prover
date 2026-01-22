# Optimism Message Prover

This project contains a script to prove L2 to L1 messages (withdrawals) on the Optimism network (or OP Stack chains).

## Setup

1.  Clone the repository and install dependencies:
    ```bash
    yarn install
    ```

2.  Copy the example environment file:
    ```bash
    cp .env.example .env
    ```

3.  Edit `.env` and fill in the required variables:

    -   `L1_RPC_URL`: RPC URL for the Layer 1 chain.
    -   `L2_RPC_URL`: RPC URL for the Layer 2 chain.
    -   `PRIVATE_KEY`: Your wallet's private key (must have ETH on L1).
    -   `L2_TX_HASH`: The transaction hash of the withdrawal on L2.
    -   `L1_CHAIN_ID`: Chain ID of L1 (Default: 1 for Mainnet).
    -   `L2_CHAIN_ID`: Chain ID of L2 (Default: 8453 for Base).

    **Common Chain IDs:**
    -   **Mainnet:** L1: `1`, L2: `8453`
    -   **Sepolia:** L1: `11155111`, L2: `84532`

## Usage

To prove a message, simply run:

```bash
yarn prove
```

## How it works (v2 - op-viem)

1.  Connects to L1 (Public & Wallet) and L2 (Public) using `viem`.
2.  Fetches the L2 transaction receipt.
3.  Checks the current withdrawal status on L1 using `op-viem` actions.
4.  If status is `ready-to-prove`, it submits the proof transaction.
5.  Waits for confirmation.

