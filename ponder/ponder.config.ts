import { createConfig } from "ponder";
import { getAddress, parseAbi, zeroAddress, zeroHash } from "viem";

import {
  genesisActivationRegistryAbi,
  genesisLaunchDistributorAbi,
  staticsAbi,
  staticsFeeReceiverAbi,
  staticsGenesisAbi,
  v4PositionManagerReadAbi,
} from "@statics-protocol/sdk";

import { staticsWalletCreditAbi } from "@statics-protocol/sdk/basket-wallet";
import { staticsBasketCreditConversionAbi } from "@statics-protocol/sdk/basket-credit-conversion";
import { staticsGenesisCreditAbi } from "@statics-protocol/sdk/genesis-credit";
import {
  staticsAbi as phaseOneStaticsAbi,
  staticsGaugeIncentivesAbi,
  staticsMarketTapeAbi,
  staticsRangeGaugeAbi,
  staticsSwapFeeHookAbi,
} from "@statics-protocol/sdk/phase-one";

import { uniqueAbi } from "./src/abi";
import {
  configuredAddress,
  configuredCanonicalPool,
  configuredLogBlockRange,
  configuredGenesisStartBlock,
} from "./src/source-config";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function optionalAddress(name: string) {
  const value = process.env[name]?.trim();
  return value ? getAddress(value) : zeroAddress;
}

function optionalStartBlock(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a block number.`);
  return value;
}

const chainId = Number(required("PONDER_CHAIN_ID"));
if (!Number.isSafeInteger(chainId) || chainId <= 0) {
  throw new Error("PONDER_CHAIN_ID must be a positive integer.");
}
const logBlockRange = configuredLogBlockRange();
const deploymentStartBlock = optionalStartBlock("PONDER_DEPLOYMENT_START_BLOCK", 0);
const poolManagerEventsAbi = parseAbi([
  "event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)",
  "event ModifyLiquidity(bytes32 indexed id,address indexed sender,int24 tickLower,int24 tickUpper,int256 liquidityDelta,bytes32 salt)",
  "event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)",
]);
const basketConversionEventsAbi = parseAbi([
  "event BasketConversionMarketCreated(bytes32 indexed poolId,uint256 indexed basketId,address indexed quote)",
  "event BasketConversionMarketDecommissioned(bytes32 indexed poolId)",
]);
const phaseOnePolicyEventsAbi = parseAbi([
  "event ProtocolPoolQuarantineSet(bytes32 indexed poolId,address indexed caller,bool quarantined)",
  "event RewardRestrictionAdded(address indexed asset,address indexed caller)",
  "event RewardRestrictionRemoved(address indexed asset)",
]);
const staticsAddress = configuredAddress("PONDER_STATICS_DIAMOND_ADDRESS");
const publicHookAddress = configuredAddress("PONDER_PUBLIC_HOOK_ADDRESS");
const positionManagerAddress = configuredAddress("PONDER_POSITION_MANAGER_ADDRESS");
const poolManagerAddress = configuredAddress("PONDER_POOL_MANAGER_ADDRESS");
const canonicalPoolId = configuredCanonicalPool(poolManagerAddress);

function activeContracts<T extends Record<string, unknown>>(contracts: T): T {
  if (!staticsAddress) delete contracts.Statics;
  if (!staticsAddress) delete contracts.PhaseOneStatics;
  if (!publicHookAddress) delete contracts.PublicHook;
  if (!positionManagerAddress) delete contracts.PositionManager;
  if (!poolManagerAddress) delete contracts.PoolManager;
  if (!poolManagerAddress) delete contracts.DexPublicPoolManager;
  if (!poolManagerAddress) delete contracts.DexCanonicalPoolManager;
  return contracts;
}

/**
 * One network per process. Run separate mainnet, testnet, or local-fork
 * instances with different env files; the schema and handlers stay identical.
 * Full-protocol sources are omitted when their addresses are not configured,
 * avoiding unnecessary filters while preserving one schema and handler set.
 */
export default createConfig({
  ...(process.env.PONDER_DATABASE_DIRECTORY?.trim()
    ? {
        database: {
          kind: "pglite" as const,
          directory: process.env.PONDER_DATABASE_DIRECTORY.trim(),
        },
      }
    : {}),
  chains: {
    active: {
      id: chainId,
      rpc: required(`PONDER_RPC_URL_${chainId}`),
      pollingInterval: chainId === 4_663 ? 2_000 : undefined,
      ...(logBlockRange !== undefined ? { ethGetLogsBlockRange: logBlockRange } : {}),
    },
  },
  contracts: activeContracts({
    Statics: {
      chain: "active",
      abi: uniqueAbi([
        ...staticsAbi.filter(
          (item) =>
            item.type === "event" &&
            (item.name === "BasketLaunched" ||
              item.name === "GenesisActivated" ||
              item.name === "GenesisLinked" ||
              item.name === "GenesisUnlinked" ||
              item.name === "GenesisActivationReset")
        ),
        ...staticsWalletCreditAbi,
        ...staticsBasketCreditConversionAbi.filter((item) => item.type === "event"),
        ...basketConversionEventsAbi,
      ]),
      address: staticsAddress ?? zeroAddress,
      startBlock: optionalStartBlock("PONDER_STATICS_START_BLOCK", deploymentStartBlock),
    },
    PhaseOneStatics: {
      chain: "active",
      abi: uniqueAbi([
        ...phaseOneStaticsAbi,
        ...staticsGaugeIncentivesAbi,
        ...staticsMarketTapeAbi,
        ...staticsRangeGaugeAbi,
        ...phaseOnePolicyEventsAbi,
      ]),
      address: staticsAddress ?? zeroAddress,
      startBlock: optionalStartBlock(
        "PONDER_PHASE_ONE_START_BLOCK",
        optionalStartBlock("PONDER_STATICS_START_BLOCK", deploymentStartBlock)
      ),
    },
    PublicHook: {
      chain: "active",
      abi: staticsSwapFeeHookAbi,
      address: publicHookAddress ?? zeroAddress,
      startBlock: optionalStartBlock("PONDER_PHASE_ONE_START_BLOCK", deploymentStartBlock),
    },
    PositionManager: {
      chain: "active",
      abi: v4PositionManagerReadAbi,
      address: positionManagerAddress ?? zeroAddress,
      startBlock: optionalStartBlock("PONDER_POSITION_MANAGER_START_BLOCK", deploymentStartBlock),
    },
    StaticsGenesis: {
      chain: "active",
      abi: staticsGenesisAbi,
      address: optionalAddress("PONDER_STATICS_GENESIS_ADDRESS"),
      startBlock: configuredGenesisStartBlock("PONDER_STATICS_GENESIS_START_BLOCK"),
    },
    GenesisVault: {
      chain: "active",
      abi: staticsGenesisCreditAbi,
      address: optionalAddress("PONDER_GENESIS_VAULT_ADDRESS"),
      startBlock: configuredGenesisStartBlock("PONDER_GENESIS_VAULT_START_BLOCK"),
    },
    GenesisActivationRegistry: {
      chain: "active",
      abi: genesisActivationRegistryAbi,
      address: optionalAddress("PONDER_GENESIS_ACTIVATION_REGISTRY_ADDRESS"),
      startBlock: configuredGenesisStartBlock("PONDER_GENESIS_ACTIVATION_START_BLOCK"),
    },
    GenesisLaunchDistributor: {
      chain: "active",
      abi: genesisLaunchDistributorAbi,
      address: optionalAddress("PONDER_GENESIS_LAUNCH_DISTRIBUTOR_ADDRESS"),
      startBlock: configuredGenesisStartBlock("PONDER_GENESIS_DISTRIBUTOR_START_BLOCK"),
    },
    StaticsFeeReceiver: {
      chain: "active",
      abi: staticsFeeReceiverAbi,
      address: optionalAddress("PONDER_STATICS_FEE_RECEIVER_ADDRESS"),
      startBlock: configuredGenesisStartBlock("PONDER_STATICS_FEE_RECEIVER_START_BLOCK"),
    },
    DexPublicPoolManager: {
      chain: "active",
      abi: poolManagerEventsAbi,
      address: poolManagerAddress ?? zeroAddress,
      startBlock: optionalStartBlock("PONDER_PHASE_ONE_START_BLOCK", deploymentStartBlock),
    },
    DexCanonicalPoolManager: {
      chain: "active",
      abi: poolManagerEventsAbi,
      address: poolManagerAddress ?? zeroAddress,
      startBlock: configuredGenesisStartBlock("PONDER_CANONICAL_LIQUIDITY_START_BLOCK"),
      filter: [
        { event: "Initialize", args: { id: canonicalPoolId ?? zeroHash } },
        { event: "ModifyLiquidity", args: { id: canonicalPoolId ?? zeroHash } },
      ] as (
        | { event: "Initialize"; args: { id: `0x${string}` } }
        | { event: "ModifyLiquidity"; args: { id: `0x${string}` } }
      )[],
    },
    PoolManager: {
      chain: "active",
      abi: poolManagerEventsAbi,
      address: poolManagerAddress ?? zeroAddress,
      startBlock: optionalStartBlock("PONDER_POOL_MANAGER_START_BLOCK", deploymentStartBlock),
      filter: { event: "Swap", args: { id: canonicalPoolId ?? zeroHash } },
    },
  } as const),
});
