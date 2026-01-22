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
    publicL2OpStackActions
} from 'op-viem';
import * as dotenv from 'dotenv';
import { setTimeout } from 'timers/promises';

dotenv.config();

const CONTRACTS: Record<number, { l2OutputOracle: `0x${string}`, portal: `0x${string}`, disputeGameFactory: `0x${string}` }> = {
    8453: {
        l2OutputOracle: '0x56315b90c40730925ec5485cf004d8350585188f',
        portal: '0x49048044D57e1C92A77f79988d21Fa8fAF74E97e',
        disputeGameFactory: '0x43edB88C4B80fDD2AdFF2412A7BebF9dF42cB40e'
    },
    84532: {
        l2OutputOracle: '0x84457ca9D0163FbC4bbfe4Dfbb20ba46e48DF254',
        portal: '0x49f53e41452C74589E85cA1677426Ba426459e85',
        disputeGameFactory: '0xd6E6dBf4F7EA0ac412fD8b65ED297e64BB7a06E1'
    }
};

const FACTORY_ABI = [
    { inputs: [], name: "gameCount", outputs: [{ internalType: "uint256", name: "", type: "uint256" }], stateMutability: "view", type: "function" },
    { inputs: [{ internalType: "uint256", name: "_index", type: "uint256" }], name: "gameAtIndex", outputs: [{ internalType: "enum GameType", name: "gameType_", type: "uint8" }, { internalType: "Timestamp", name: "created_", type: "uint64" }, { internalType: "contract IDisputeGame", name: "gameProxy_", type: "address" }], stateMutability: "view", type: "function" }
] as const;

const GAME_ABI = [
    { inputs: [], name: "l2BlockNumber", outputs: [{ internalType: "uint256", name: "", type: "uint256" }], stateMutability: "view", type: "function" },
    { inputs: [], name: "status", outputs: [{ internalType: "enum GameStatus", name: "", type: "uint8" }], stateMutability: "view", type: "function" },
    { inputs: [], name: "rootClaim", outputs: [{ internalType: "Hash", name: "", type: "bytes32" }], stateMutability: "view", type: "function" }
] as const;

const setup = async () => {

    const l1RpcUrl = process.env.L1_RPC_URL;
    const l2RpcUrl = process.env.L2_RPC_URL;
    const privateKeyRaw = process.env.PRIVATE_KEY;
    const l2TxHash = process.env.L2_TX_HASH as `0x${string}`;
    const l1ChainId = parseInt(process.env.L1_CHAIN_ID || "1");
    const l2ChainId = parseInt(process.env.L2_CHAIN_ID || "8453");

    if (!l1RpcUrl || !l2RpcUrl || !privateKeyRaw || !l2TxHash) {
        throw new Error("Missing environment variables. Please check .env file.");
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
    if (!contracts) {
        throw new Error(`Contracts not defined for L2 Chain ID: ${l2Chain.id}. Please add them to the script.`);
    }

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


    console.log(`Fetching transaction receipt for: ${l2TxHash}`);
    const receipt = await l2PublicClient.getTransactionReceipt({ hash: l2TxHash });

    if (!receipt || receipt.status !== 'success') {
        console.error("Transaction failed or not found on L2.");
        return;
    }
    console.log("Transaction found on L2.");


    const { messages } = await l2PublicClient.getWithdrawalMessages({
        txReceipt: receipt
    });

    if (messages.length === 0) {
        console.log("No withdrawal messages found.");
        return;
    }
    const message = messages[0];
    console.log(`Checking status for message nonce: ${message.nonce}`);



    console.log("Waiting for Dispute Game to be published on L1...");

    let gameData = null;
    while (!gameData) {
        try {

            const gameCount = await l1PublicClient.readContract({
                address: contracts.disputeGameFactory,
                abi: FACTORY_ABI,
                functionName: 'gameCount'
            });

            console.log(`Checking ${gameCount} dispute games...`);


            const searchLimit = 50;
            const start = Number(gameCount) - 1;
            const end = Math.max(0, start - searchLimit);

            for (let i = start; i >= end; i--) {
                const [gameType, created, gameProxy] = await l1PublicClient.readContract({
                    address: contracts.disputeGameFactory,
                    abi: FACTORY_ABI,
                    functionName: 'gameAtIndex',
                    args: [BigInt(i)]
                });


                const gameBlockNumber = await l1PublicClient.readContract({
                    address: gameProxy,
                    abi: GAME_ABI,
                    functionName: 'l2BlockNumber'
                });

                if (gameBlockNumber >= receipt.blockNumber) {
                    console.log(`Found candidate game at index ${i} (Block: ${gameBlockNumber})`);

                    const status = await l1PublicClient.readContract({
                        address: gameProxy,
                        abi: GAME_ABI,
                        functionName: 'status'
                    });

                    if (status === 3) {
                        console.log("Game challenged and invalidated. Skipping.");
                        continue;
                    }

                    const rootClaim = await l1PublicClient.readContract({
                        address: gameProxy,
                        abi: GAME_ABI,
                        functionName: 'rootClaim'
                    });

                    gameData = {
                        index: BigInt(i),
                        rootClaim,
                        messagePasserStorageRoot: '0x',
                        l2BlockNumber: gameBlockNumber
                    };
                    break;
                }
            }

            if (!gameData) {
                console.log("No valid game found covering block " + receipt.blockNumber + ". Waiting...");
                process.stdout.write(".");
                await setTimeout(10000);
            }

        } catch (e: any) {
            console.log("Error checking games:", e.message);
            await setTimeout(10000);
        }
    }

    console.log(`\nUsing Dispute Game Index: ${gameData.index}`);

    const output = {
        outputIndex: gameData.index,
        proposal: {
            outputRoot: gameData.rootClaim,
            timestamp: BigInt(0),
            l2BlockNumber: gameData.l2BlockNumber
        }
    };

    console.log("Generating proof args...");

    const args = await l2PublicClient.getProveWithdrawalTransactionArgs({
        message,

        output
    });


    console.log("Submitting proof transaction...");
    try {
        const hash = await l1WalletClient.writeProveWithdrawalTransaction({
            args,
            portal: contracts.portal,

            account
        });
        console.log(`Proof Transaction Sent: ${hash}`);

        const proofReceipt = await l1PublicClient.waitForTransactionReceipt({ hash });
        console.log(`Proof Confirmed! Block: ${proofReceipt.blockNumber}`);
    } catch (e: any) {
        if (e.message?.includes('already proven') || e.message?.includes('OptimismPortal: withdrawal has already been proven')) {
            console.log("Withdrawal has already been proven.");
        } else {
            throw e;
        }
    }

    console.log("Now wait for the challenge period to expire (7 days on Mainnet) to finalize.");
};

setup().catch((error) => {
    console.error("\nError in setup:", error);
    process.exit(1);
});
