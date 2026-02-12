import {
    createPublicClient,
    createWalletClient,
    http,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { mainnet, sepolia, base, baseSepolia } from 'viem/chains';
import {
    publicL1OpStackActions,
    walletL1OpStackActions,
    publicL2OpStackActions,
    walletL2OpStackActions
} from 'op-viem';
import * as dotenv from 'dotenv';
import { setTimeout } from 'timers/promises';

dotenv.config();

const CONTRACTS: Record<number, {
    l2OutputOracle: `0x${string}`
    portal: `0x${string}`
    disputeGameFactory: `0x${string}`
    l2StandardBridge: `0x${string}`
}> = {
    8453: {
        l2OutputOracle: '0x56315b90c40730925ec5485cf004d8350585188f',
        portal: '0x49048044D57e1C92A77f79988d21Fa8fAF74E97e',
        disputeGameFactory: '0x43edB88C4B80fDD2AdFF2412A7BebF9dF42cB40e',
        l2StandardBridge: '0x4200000000000000000000000000000000000010'
    },
    84532: {
        l2OutputOracle: '0x84457ca9D0163FbC4bbfe4Dfbb20ba46e48DF254',
        portal: '0x49f53e41452C74589E85cA1677426Ba426459e85',
        disputeGameFactory: '0xd6E6dBf4F7EA0ac412fD8b65ED297e64BB7a06E1',
        l2StandardBridge: '0x4200000000000000000000000000000000000010'
    }
};

const ERC20_ABI = [
    {
        type: 'function',
        name: 'approve',
        stateMutability: 'nonpayable',
        inputs: [
            { name: 'spender', type: 'address' },
            { name: 'amountWei', type: 'uint256' }
        ],
        outputs: [{ name: '', type: 'bool' }]
    },
    {
        type: 'function',
        name: 'allowance',
        stateMutability: 'view',
        inputs: [
            { name: 'owner', type: 'address' },
            { name: 'spender', type: 'address' }
        ],
        outputs: [{ name: '', type: 'uint256' }]
    }
] as const;

const L2_BRIDGE_ABI = [
    {
        type: 'function',
        name: 'withdraw',
        stateMutability: 'nonpayable',
        inputs: [
            { name: '_l1Token', type: 'address' },
            { name: '_to', type: 'address' },
            { name: '_amount', type: 'uint256' }
        ],
        outputs: []
    },
    {
        type: 'function',
        name: 'l2Token',
        stateMutability: 'view',
        inputs: [
            { name: '_l1Token', type: 'address' }
        ],
        outputs: [{ name: '', type: 'address' }]
    }
] as const;

const FACTORY_ABI = [
    {
        inputs: [],
        name: "gameCount",
        outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
        stateMutability: "view",
        type: "function"
    },
    {
        inputs: [{ internalType: "uint256", name: "_index", type: "uint256" }],
        name: "gameAtIndex",
        outputs: [
            { internalType: "enum GameType", name: "gameType_", type: "uint8" },
            { internalType: "Timestamp", name: "created_", type: "uint64" },
            { internalType: "contract IDisputeGame", name: "gameProxy_", type: "address" }
        ],
        stateMutability: "view",
        type: "function"
    }
] as const;

const GAME_ABI = [
    {
        inputs: [],
        name: "l2BlockNumber",
        outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
        stateMutability: "view",
        type: "function"
    },
    {
        inputs: [],
        name: "status",
        outputs: [{ internalType: "enum GameStatus", name: "", type: "uint8" }],
        stateMutability: "view",
        type: "function"
    },
    {
        inputs: [],
        name: "rootClaim",
        outputs: [{ internalType: "Hash", name: "", type: "bytes32" }],
        stateMutability: "view",
        type: "function"
    }
] as const;

const findDisputeGame = async (
    l1PublicClient: any,
    disputeGameFactory: `0x${string}`,
    targetBlockNumber: bigint
) => {
    console.log("Waiting for Dispute Game covering withdrawal block...");

    while (true) {
        try {
            const gameCount = await l1PublicClient.readContract({
                address: disputeGameFactory,
                abi: FACTORY_ABI,
                functionName: 'gameCount'
            });

            const searchLimit = 50;
            const start = Number(gameCount) - 1;
            const end = Math.max(0, start - searchLimit);

            for (let i = start; i >= end; i--) {
                const [, , gameProxy] = await l1PublicClient.readContract({
                    address: disputeGameFactory,
                    abi: FACTORY_ABI,
                    functionName: 'gameAtIndex',
                    args: [BigInt(i)]
                });

                const gameBlockNumber = await l1PublicClient.readContract({
                    address: gameProxy,
                    abi: GAME_ABI,
                    functionName: 'l2BlockNumber'
                });

                if (gameBlockNumber >= targetBlockNumber) {
                    const status = await l1PublicClient.readContract({
                        address: gameProxy,
                        abi: GAME_ABI,
                        functionName: 'status'
                    });

                    if (status === 3) {
                        console.log(`Game at index ${i} challenged. Continuing search...`);
                        continue;
                    }

                    const rootClaim = await l1PublicClient.readContract({
                        address: gameProxy,
                        abi: GAME_ABI,
                        functionName: 'rootClaim'
                    });

                    return {
                        index: BigInt(i),
                        rootClaim,
                        l2BlockNumber: gameBlockNumber
                    };
                }
            }

            console.log(`No valid game found for block ${targetBlockNumber}. Retrying...`);
            await setTimeout(10000);

        } catch (e: any) {
            console.log("Error checking games:", e.message);
            await setTimeout(10000);
        }
    }
};

const setup = async () => {
    const l1RpcUrl = process.env.L1_RPC_URL;
    const l2RpcUrl = process.env.L2_RPC_URL;
    const privateKeyRaw = process.env.PRIVATE_KEY;
    const l2TokenAddress = process.env.TOKEN_ADDRESS as `0x${string}`;
    const l1TokenAddress = process.env.L1_TOKEN_ADDRESS as `0x${string}` || l2TokenAddress;
    const amountWei = BigInt(process.env.AMOUNT || "0");
    const l1Recipient = process.env.L1_RECIPIENT as `0x${string}` | undefined;
    const l1ChainId = parseInt(process.env.L1_CHAIN_ID || "1");
    const l2ChainId = parseInt(process.env.L2_CHAIN_ID || "8453");

    if (!l1RpcUrl || !l2RpcUrl || !privateKeyRaw || !l2TokenAddress) {
        throw new Error("Missing env vars: L1_RPC_URL, L2_RPC_URL, PRIVATE_KEY, TOKEN_ADDRESS");
    }

    const privateKey = privateKeyRaw.startsWith('0x')
        ? privateKeyRaw as `0x${string}`
        : `0x${privateKeyRaw}` as `0x${string}`;

    const chains: Record<number, any> = {
        1: mainnet,
        11155111: sepolia,
        8453: base,
        84532: baseSepolia
    };

    const l1Chain = chains[l1ChainId] || mainnet;
    const l2Chain = chains[l2ChainId] || base;

    const contracts = CONTRACTS[l2Chain.id];
    if (!contracts) throw new Error(`No contracts for L2 Chain ID: ${l2Chain.id}`);

    const account = privateKeyToAccount(privateKey);

    const l1PublicClient = createPublicClient({
        chain: l1Chain,
        transport: http(l1RpcUrl)
    }).extend(publicL1OpStackActions);

    const l1WalletClient = createWalletClient({
        account,
        chain: l1Chain,
        transport: http(l1RpcUrl)
    }).extend(walletL1OpStackActions);

    const l2PublicClient = createPublicClient({
        chain: l2Chain,
        transport: http(l2RpcUrl)
    }).extend(publicL2OpStackActions);

    const l2WalletClient = createWalletClient({
        account,
        chain: l2Chain,
        transport: http(l2RpcUrl)
    }).extend(walletL2OpStackActions);

    const recipient = l1Recipient || account.address;

    console.log(`\n=== Withdrawal Setup ===`);
    console.log(`L2 Token: ${l2TokenAddress}`);
    console.log(`L1 Token: ${l1TokenAddress}`);
    console.log(`Amount: ${amountWei} wei`);
    console.log(`Recipient: ${recipient}`);
    console.log(`L2 Chain: ${l2Chain.name}`);

    // === STEP 1: CHECK & APPROVE BRIDGE ===
    const l2Bridge = contracts.l2StandardBridge;
    console.log(`\nChecking allowance for bridge ${l2Bridge}...`);

    const currentAllowance = await l2PublicClient.readContract({
        address: l2TokenAddress,
        abi: ERC20_ABI,
        functionName: 'allowance',
        args: [account.address, l2Bridge]
    }) as bigint;

    if (currentAllowance < amountWei) {
        console.log('Approving bridge...');
        const approveHash = await (l2WalletClient as any).writeContract({
            address: l2TokenAddress,
            abi: ERC20_ABI,
            functionName: 'approve',
            args: [l2Bridge, amountWei]
        });
        await l2PublicClient.waitForTransactionReceipt({ hash: approveHash });
        console.log(`Approval confirmed: ${approveHash}`);
    } else {
        console.log('Bridge already approved');
    }

    // === STEP 3: INITIATE WITHDRAWAL ===
    console.log('\nInitiating withdrawal...');
    console.log(`L1 Token: ${l1TokenAddress}`);

    // Check what L2 token the bridge expects for this L1 token
    const expectedL2Token = await l2PublicClient.readContract({
        address: l2Bridge,
        abi: L2_BRIDGE_ABI,
        functionName: 'l2Token',
        args: [l1TokenAddress]
    }) as `0x${string}`;
    console.log(`Bridge expects L2 token: ${expectedL2Token}`);
    console.log(`Your L2 token: ${l2TokenAddress}`);

    if (expectedL2Token.toLowerCase() !== l2TokenAddress.toLowerCase()) {
        throw new Error(`Token mismatch! Bridge expects ${expectedL2Token} but you have ${l2TokenAddress}`);
    }
    console.log(`L2 Token: ${l2TokenAddress}`);
    console.log(`Amount: ${amountWei}`);

    // Check balance first
    const balance = await l2PublicClient.readContract({
        address: l2TokenAddress,
        abi: [{ name: 'balanceOf', type: 'function', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }] }],
        functionName: 'balanceOf',
        args: [account.address]
    }) as bigint;
    console.log(`Your balance: ${balance} wei`);

    if (balance < amountWei) {
        throw new Error(`Insufficient balance: have ${balance}, need ${amountWei}`);
    }

    // Simulate first to get detailed error
    try {
        await l2PublicClient.simulateContract({
            address: l2Bridge,
            abi: L2_BRIDGE_ABI,
            functionName: 'withdraw',
            args: [l1TokenAddress, recipient, amountWei],
            account: account.address
        });
    } catch (simError: any) {
        console.log('Simulation error details:', simError.message);
        // Try to extract revert reason
        if (simError.data) {
            console.log('Revert data:', simError.data);
        }
        throw simError;
    }

    const initiateHash = await (l2WalletClient as any).writeContract({
        address: l2Bridge,
        abi: L2_BRIDGE_ABI,
        functionName: 'withdraw',
        args: [l1TokenAddress, recipient, amountWei]
    });
    console.log(`Withdrawal tx: ${initiateHash}`);

    const initiateReceipt = await l2PublicClient.waitForTransactionReceipt({
        hash: initiateHash
    });
    console.log(`Withdrawal confirmed in L2 block ${initiateReceipt.blockNumber}`);

    // === STEP 4: GET WITHDRAWAL MESSAGES ===
    const { messages } = await l2PublicClient.getWithdrawalMessages({
        txReceipt: initiateReceipt
    });

    if (messages.length === 0) {
        throw new Error('No withdrawal messages found');
    }
    const message = messages[0];
    console.log(`Withdrawal message nonce: ${message.nonce}`);

    // === STEP 5: WAIT TO PROVE ===
    console.log('\nWaiting for withdrawal to be provable...');
    // The dispute game must cover the withdrawal block, wait a bit then find game
    await setTimeout(12000);
    console.log('Checking for dispute game...');

    // === STEP 6: FIND DISPUTE GAME ===
    const gameData = await findDisputeGame(
        l1PublicClient,
        contracts.disputeGameFactory,
        initiateReceipt.blockNumber
    );
    console.log(`Using Dispute Game Index: ${gameData.index}`);

    const output = {
        outputIndex: gameData.index,
        proposal: {
            outputRoot: gameData.rootClaim,
            timestamp: BigInt(0),
            l2BlockNumber: gameData.l2BlockNumber
        }
    };

    // === STEP 7: PROVE WITHDRAWAL ===
    console.log('\nBuilding proof args...');
    const args = await (l2PublicClient as any).getProveWithdrawalTransactionArgs({
        message,
        output
    });

    console.log('Submitting proof...');
    const proofHash = await l1WalletClient.writeProveWithdrawalTransaction({
        args,
        portal: contracts.portal,
        account
    });
    console.log(`Proof submitted: ${proofHash}`);

    const proofReceipt = await l1PublicClient.waitForTransactionReceipt({
        hash: proofHash
    });
    console.log(`Proof confirmed in L1 block ${proofReceipt.blockNumber}`);

    console.log('\n=== Withdrawal Complete ===');
    console.log('Wait for challenge period to expire before finalizing:');
    console.log('- Base Mainnet: ~7 days');
    console.log('- Base Sepolia: ~1 minute');
};

setup().catch((error) => {
    console.error("\nError:", error.message);
    process.exit(1);
});
