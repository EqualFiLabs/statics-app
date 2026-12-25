import type { Address, Hex, PublicClient } from "viem";

import { POSITION_PORTFOLIO_MAX_PAGE_SIZE } from "@statics-protocol/sdk";
import { staticsPositionPortfolioAbi } from "@statics-protocol/sdk/basket-wallet";
import { staticsRangeGaugeAbi } from "@statics-protocol/sdk/phase-one";

export type PositionPortfolio = Readonly<{
  liquidityPositionIds: readonly bigint[];
  globalRewardAssets: readonly Address[];
  riskSeriesIds: readonly bigint[];
}>;

async function loadRiskSeriesIds(
  publicClient: PublicClient,
  diamond: Address,
  positionId: bigint,
  expectedCount: bigint,
  blockNumber: bigint
): Promise<bigint[]> {
  if (expectedCount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Position #${positionId.toString()} has too many portfolio records.`);
  }
  const values: bigint[] = [];
  let cursor = 0n;
  while (cursor < expectedCount) {
    const [page, nextCursor] = await publicClient.readContract({
      address: diamond,
      abi: staticsPositionPortfolioAbi,
      functionName: "riskSeriesIdsOfPosition",
      args: [positionId, cursor, POSITION_PORTFOLIO_MAX_PAGE_SIZE],
      blockNumber,
    });
    if (
      nextCursor <= cursor ||
      nextCursor > expectedCount ||
      page.length > Number(POSITION_PORTFOLIO_MAX_PAGE_SIZE)
    ) {
      throw new Error(`Position #${positionId.toString()} returned an invalid portfolio page.`);
    }
    values.push(...page);
    cursor = nextCursor;
  }
  validateComplete(values, expectedCount, positionId);
  return values;
}

async function loadAddressPages(
  publicClient: PublicClient,
  diamond: Address,
  positionId: bigint,
  expectedCount: bigint,
  blockNumber: bigint
): Promise<Address[]> {
  if (expectedCount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Position #${positionId.toString()} has too many portfolio records.`);
  }
  const values: Address[] = [];
  let cursor = 0n;
  while (cursor < expectedCount) {
    const [page, nextCursor] = await publicClient.readContract({
      address: diamond,
      abi: staticsPositionPortfolioAbi,
      functionName: "globalRewardAssetsOfPosition",
      args: [positionId, cursor, POSITION_PORTFOLIO_MAX_PAGE_SIZE],
      blockNumber,
    });
    if (
      nextCursor <= cursor ||
      nextCursor > expectedCount ||
      page.length > Number(POSITION_PORTFOLIO_MAX_PAGE_SIZE)
    ) {
      throw new Error(`Position #${positionId.toString()} returned an invalid portfolio page.`);
    }
    values.push(...page);
    cursor = nextCursor;
  }
  validateComplete(values, expectedCount, positionId);
  return values;
}

function validateComplete(
  values: readonly (bigint | Address)[],
  expectedCount: bigint,
  positionId: bigint
): void {
  const identities = values.map((value) => value.toString().toLowerCase());
  if (BigInt(values.length) !== expectedCount || new Set(identities).size !== identities.length) {
    throw new Error(`Position #${positionId.toString()} returned an incomplete portfolio.`);
  }
}

/** Reads every portfolio page at one block so swap-pop pagination cannot drift. */
export async function loadPositionPortfolio(
  publicClient: PublicClient,
  diamond: Address,
  positionId: bigint,
  blockNumber: bigint,
  includeLiquidity = false
): Promise<PositionPortfolio> {
  const counts = await publicClient.readContract({
    address: diamond,
    abi: staticsPositionPortfolioAbi,
    functionName: "positionPortfolioCounts",
    args: [positionId],
    blockNumber,
  });

  const [liquidityPositionIds, globalRewardAssets, riskSeriesIds] = await Promise.all([
    includeLiquidity ? loadGaugeTokenIds(publicClient, diamond, positionId, blockNumber) : [],
    loadAddressPages(publicClient, diamond, positionId, counts.globalRewardAssetCount, blockNumber),
    loadRiskSeriesIds(publicClient, diamond, positionId, counts.riskSeriesCount, blockNumber),
  ]);

  return { liquidityPositionIds, globalRewardAssets, riskSeriesIds };
}

async function loadGaugeTokenIds(
  publicClient: PublicClient,
  diamond: Address,
  positionId: bigint,
  blockNumber: bigint
) {
  const pools = new Set<Hex>();
  let cursor = 0n;
  for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
    const [page, nextCursor] = await publicClient.readContract({
      address: diamond,
      abi: staticsRangeGaugeAbi,
      functionName: "positionGaugePools",
      args: [positionId, cursor, POSITION_PORTFOLIO_MAX_PAGE_SIZE],
      blockNumber,
    });
    for (const pool of page) pools.add(pool);
    if (page.length < Number(POSITION_PORTFOLIO_MAX_PAGE_SIZE)) break;
    if (nextCursor <= cursor) throw new Error("Invalid position gauge page");
    if (pageNumber === 99) throw new Error("Position gauge discovery exceeded its page limit.");
    cursor = nextCursor;
  }
  const legs = await Promise.all(
    [...pools].map((poolId) =>
      publicClient.readContract({
        address: diamond,
        abi: staticsRangeGaugeAbi,
        functionName: "lpLeg",
        args: [positionId, poolId],
        blockNumber,
      })
    )
  );
  return legs.map((leg) => leg.posmTokenId).filter((tokenId) => tokenId !== 0n);
}
