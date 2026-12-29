import {
  hashBasketConversionRoutes,
  staticsBasketConversionAbi,
  staticsBasketConversionHookAbi,
  type BasketConversionRoute,
  type V4PoolKey,
} from "@statics-protocol/sdk/basket-conversion";
import { staticsBasketCreditConversionAbi } from "@statics-protocol/sdk/basket-credit-conversion";
import {
  getAbiItem,
  getAddress,
  keccak256,
  parseAbi,
  toFunctionSelector,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

import { BasketStatus, staticsAbi, v4PoolId } from "@statics-protocol/sdk";

export type PhaseTwoMarket = {
  basketId: string;
  name: string;
  symbol: string;
  poolId: Hex;
  quote: Address;
  assets: readonly Address[];
  pools?: readonly (V4PoolKey | null)[];
  routes?: Partial<Record<"buy" | "sell", readonly BasketConversionRoute[]>>;
  presetHashes?: Partial<Record<"buy" | "sell", Hex>>;
};
type ContractIdentity = { address: Address; runtimeCodeHash: Hex };

export type PhaseTwoManifest = {
  version: 1;
  chainId: number;
  protocolCommit: string;
  diamond: ContractIdentity;
  deploymentBlock: string;
  conversionFacet: ContractIdentity;
  creditFacet?: ContractIdentity;
  redemptionFacet: ContractIdentity;
  basketViewFacet: ContractIdentity;
  hook: ContractIdentity;
  zap: ContractIdentity;
  router: ContractIdentity;
  poolManager: ContractIdentity;
  quoter: ContractIdentity;
  quote: ContractIdentity;
  markets: readonly PhaseTwoMarket[];
};

const loupeAbi = parseAbi(["function facetAddress(bytes4) view returns (address)"]);
const conversionStatusAbi = parseAbi([
  "function protocolPoolSwapsBlocked(bytes32 poolId) view returns (bool)",
  "function isBasketDistributor(uint256 basketId,address distributor) view returns (bool)",
]);
export const phaseTwoBasketAbi = [getAbiItem({ abi: staticsAbi, name: "basket" })] as const;
export const phaseTwoExitAbi = [
  getAbiItem({ abi: staticsAbi, name: "isBasketAssetImpaired" }),
  getAbiItem({ abi: staticsAbi, name: "quoteRedeem" }),
  getAbiItem({ abi: staticsAbi, name: "quoteRedeemImpaired" }),
  getAbiItem({ abi: staticsAbi, name: "redeem" }),
  getAbiItem({ abi: staticsAbi, name: "redeemImpaired" }),
] as const;

async function phaseTwoBlock(
  client: PublicClient,
  manifest: PhaseTwoManifest,
  reviewedBlock?: bigint
) {
  if (
    manifest.version !== 1 ||
    (await client.getChainId()) !== manifest.chainId ||
    !/^[a-f0-9]{40}$/i.test(manifest.protocolCommit)
  ) {
    throw new Error("The Phase 2 deployment does not match this network.");
  }
  const blockNumber = reviewedBlock ?? (await client.getBlockNumber());
  if (blockNumber < BigInt(manifest.deploymentBlock))
    throw new Error("Phase 2 is not active at this block.");
  return blockNumber;
}

async function verifyRuntime(
  client: PublicClient,
  identities: ContractIdentity[],
  blockNumber: bigint
) {
  await Promise.all(
    identities.map(async ({ address, runtimeCodeHash }) => {
      const code = await client.getCode({ address, blockNumber });
      if (!code || keccak256(code).toLowerCase() !== runtimeCodeHash.toLowerCase()) {
        throw new Error("Phase 2 runtime differs from the reviewed release.");
      }
    })
  );
}

export async function verifyPhaseTwoExit(client: PublicClient, manifest: PhaseTwoManifest) {
  const blockNumber = await phaseTwoBlock(client, manifest);
  await verifyRuntime(
    client,
    [manifest.diamond, manifest.redemptionFacet, manifest.basketViewFacet],
    blockNumber
  );
  await Promise.all(
    [...phaseTwoBasketAbi, ...phaseTwoExitAbi].map(async (item) => {
      const actual = await client.readContract({
        address: manifest.diamond.address,
        abi: loupeAbi,
        functionName: "facetAddress",
        args: [toFunctionSelector(item)],
        blockNumber,
      });
      const view = item.name === "basket" || item.name === "isBasketAssetImpaired";
      const expected = view ? manifest.basketViewFacet : manifest.redemptionFacet;
      if (getAddress(actual) !== getAddress(expected.address)) {
        throw new Error("Phase 2 redemption selectors differ from the reviewed release.");
      }
    })
  );
  return blockNumber;
}

export async function verifyPhaseTwo(
  client: PublicClient,
  manifest: PhaseTwoManifest,
  reviewedBlock?: bigint
) {
  const blockNumber = await phaseTwoBlock(client, manifest, reviewedBlock);
  await verifyRuntime(
    client,
    [
      manifest.diamond,
      manifest.conversionFacet,
      manifest.hook,
      manifest.zap,
      manifest.router,
      manifest.poolManager,
      manifest.quoter,
      manifest.quote,
    ],
    blockNumber
  );
  const [config, ...facets] = await Promise.all([
    client.readContract({
      address: manifest.diamond.address,
      abi: staticsBasketConversionAbi,
      functionName: "basketConversionConfiguration",
      blockNumber,
    }),
    ...staticsBasketConversionAbi
      .filter((item) => item.type === "function")
      .map((item) =>
        client.readContract({
          address: manifest.diamond.address,
          abi: loupeAbi,
          functionName: "facetAddress",
          args: [toFunctionSelector(item)],
          blockNumber,
        })
      ),
  ] as const);
  for (const key of ["hook", "zap", "router", "poolManager"] as const) {
    if (getAddress(config[key]) !== getAddress(manifest[key].address))
      throw new Error("Phase 2 configuration changed.");
  }
  if (facets.some((facet) => getAddress(facet) !== getAddress(manifest.conversionFacet.address))) {
    throw new Error("Phase 2 conversion selectors differ from the reviewed release.");
  }
}

export async function verifyPhaseTwoCredit(
  client: PublicClient,
  manifest: PhaseTwoManifest,
  blockNumber: bigint
) {
  const facet = manifest.creditFacet;
  if (!facet) throw new Error("USDG credit is unavailable on this deployment.");
  await verifyPhaseTwo(client, manifest, blockNumber);
  await verifyRuntime(client, [facet], blockNumber);
  const installed = await Promise.all(
    staticsBasketCreditConversionAbi
      .filter((item) => item.type === "function")
      .map((item) =>
        client.readContract({
          address: manifest.diamond.address,
          abi: loupeAbi,
          functionName: "facetAddress",
          args: [toFunctionSelector(item)],
          blockNumber,
        })
      )
  );
  if (installed.some((address) => getAddress(address) !== getAddress(facet.address))) {
    throw new Error("USDG credit selectors differ from the reviewed release.");
  }
}

export function reviewPhaseTwoMarket(
  manifest: PhaseTwoManifest,
  market: PhaseTwoMarket,
  mode: "buy" | "sell"
) {
  if (getAddress(market.quote) !== getAddress(manifest.quote.address))
    throw new Error("Unknown quote asset.");
  const expectedPresetHash = market.presetHashes?.[mode] ?? zeroHash;
  if (!/^0x[0-9a-f]{64}$/i.test(expectedPresetHash))
    throw new Error("The reviewed conversion preset hash is invalid.");
  const usePreset = expectedPresetHash.toLowerCase() !== zeroHash;
  const explicitRoutes = market.routes?.[mode];
  if (market.presetHashes?.[mode] !== undefined && (!usePreset || explicitRoutes !== undefined))
    throw new Error("Use one reviewed route source for this conversion direction.");
  const routes = usePreset
    ? undefined
    : (explicitRoutes ??
      market.pools?.map((pool, index): BasketConversionRoute => {
        const asset = market.assets[index];
        if (!asset) throw new Error("A reviewed route has no matching basket asset.");
        if (getAddress(asset) === getAddress(market.quote)) {
          if (pool) throw new Error("USDG requires a zero-hop route.");
          return { currencies: [asset], pools: [], hookData: [] };
        }
        if (!pool) throw new Error("A reviewed constituent route is missing.");
        return { currencies: [market.quote, asset], pools: [pool], hookData: ["0x"] };
      }));
  if (!usePreset && (!routes?.length || routes.length !== market.assets.length))
    throw new Error("This conversion direction has no complete reviewed route.");
  return {
    expectedPresetHash,
    chainId: manifest.chainId,
    basketId: BigInt(market.basketId),
    poolId: market.poolId,
    quote: market.quote,
    routes,
  };
}

export async function verifyPhaseTwoMarket(
  client: PublicClient,
  manifest: PhaseTwoManifest,
  market: PhaseTwoMarket,
  basketToken: Address,
  blockNumber: bigint,
  checkZapDistributor: boolean,
  allowRestrictedRepayment = false
) {
  const basketId = BigInt(market.basketId);
  const [registered, basket, blocked, canDistribute] = await Promise.all([
    client.readContract({
      address: manifest.diamond.address,
      abi: staticsBasketConversionAbi,
      functionName: "basketConversionMarket",
      args: [market.poolId],
      blockNumber,
    }),
    client.readContract({
      address: manifest.diamond.address,
      abi: phaseTwoBasketAbi,
      functionName: "basket",
      args: [basketId],
      blockNumber,
    }),
    client.readContract({
      address: manifest.diamond.address,
      abi: conversionStatusAbi,
      functionName: "protocolPoolSwapsBlocked",
      args: [market.poolId],
      blockNumber,
    }),
    checkZapDistributor
      ? client.readContract({
          address: manifest.diamond.address,
          abi: conversionStatusAbi,
          functionName: "isBasketDistributor",
          args: [basketId, manifest.zap.address],
          blockNumber,
        })
      : true,
  ]);
  const permittedStatus =
    basket.status === BasketStatus.Active ||
    (allowRestrictedRepayment &&
      (basket.status === BasketStatus.Quarantined || basket.status === BasketStatus.ExitOnly));
  if (
    !registered.active ||
    blocked ||
    !canDistribute ||
    v4PoolId(registered.key) !== market.poolId.toLowerCase() ||
    registered.basketId !== basketId ||
    getAddress(registered.quote) !== getAddress(market.quote) ||
    getAddress(registered.key.hooks) !== getAddress(manifest.hook.address) ||
    getAddress(registered.basketToken) !== getAddress(basketToken) ||
    getAddress(basket.token) !== getAddress(basketToken) ||
    !permittedStatus ||
    basket.assets.length !== market.assets.length ||
    basket.assets.some((asset, index) => getAddress(asset) !== getAddress(market.assets[index]))
  ) {
    throw new Error("The conversion market differs from the reviewed release.");
  }
}

export async function verifyPhaseTwoPreset(
  client: PublicClient,
  manifest: PhaseTwoManifest,
  poolId: Hex,
  mode: "buy" | "sell",
  expectedPresetHash: Hex,
  blockNumber: bigint
) {
  if (expectedPresetHash.toLowerCase() === zeroHash) return;
  const routes = await client.readContract({
    address: manifest.hook.address,
    abi: staticsBasketConversionHookAbi,
    functionName: "preset",
    args: [poolId, mode === "buy"],
    blockNumber,
  });
  if (!routes.length || hashBasketConversionRoutes(routes) !== expectedPresetHash.toLowerCase()) {
    throw new Error("The conversion preset changed. Request a new quote.");
  }
}
