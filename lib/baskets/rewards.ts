import { getAddress, zeroAddress, type Address, type PublicClient } from "viem";

import {
  staticsBasketHolderRewardsAbi,
  staticsBasketRewardLedgerAbi,
  staticsBasketWalletTokenAbi,
} from "@statics-protocol/sdk/basket-wallet";

import { loadBasketCatalog, type BasketRecord, type TokenMetadata } from "@/lib/baskets/baskets";
import type { DollarDeployment } from "@/lib/dollar/deployment";

export type BasketRewardAmount = Readonly<{
  token: TokenMetadata;
  amount: bigint;
}>;

export type BasketRewardLeg = BasketRewardAmount &
  Readonly<{
    position: number;
    impaired: boolean;
  }>;

export type BasketRewardEntry = Readonly<{
  basketId: bigint;
  basketName: string;
  basketSymbol: string;
  decimals: number;
  walletShares: bigint;
  eligibleShares: bigint;
  pendingShares: bigint;
  eligibleAt: bigint;
  amounts: readonly BasketRewardLeg[];
}>;

export type BasketRewardSummary = Readonly<{
  entries: readonly BasketRewardEntry[];
  thirdPartyClaimsAllowed: boolean;
}>;

export async function loadBasketRewardEntry(
  publicClient: PublicClient,
  deployment: DollarDeployment,
  basket: BasketRecord,
  wallet: Address,
  blockNumber: bigint
): Promise<BasketRewardEntry> {
  const ledger = getAddress(
    await publicClient.readContract({
      address: basket.token.address,
      abi: staticsBasketWalletTokenAbi,
      functionName: "rewardLedger",
      blockNumber,
    })
  );
  if (ledger === zeroAddress) throw new Error("The BasketToken reward ledger is unavailable.");

  const [eligibility, amounts] = await Promise.all([
    publicClient.readContract({
      address: ledger,
      abi: staticsBasketRewardLedgerAbi,
      functionName: "walletEligibility",
      args: [wallet],
      blockNumber,
    }),
    Promise.all(
      [
        { token: basket.token, impaired: false },
        ...basket.constituents.map(({ token, impaired }) => ({ token, impaired })),
      ].map(async ({ token, impaired }, position) => ({
        token,
        position,
        impaired,
        amount: await publicClient.readContract({
          address: deployment.contracts.diamond,
          abi: staticsBasketHolderRewardsAbi,
          functionName: "basketHolderEarned",
          args: [basket.basketId, wallet, token.address],
          blockNumber,
        }),
      }))
    ),
  ]);
  return {
    basketId: basket.basketId,
    basketName: basket.name,
    basketSymbol: basket.symbol,
    decimals: basket.token.decimals,
    walletShares: basket.walletBalance,
    eligibleShares: eligibility[0],
    pendingShares: eligibility[1],
    eligibleAt: BigInt(eligibility[3]),
    amounts,
  };
}

export async function loadBasketRewardSummary(
  publicClient: PublicClient,
  deployment: DollarDeployment,
  wallet: Address
): Promise<BasketRewardSummary> {
  const blockNumber = await publicClient.getBlockNumber();
  const [catalog, thirdPartyClaimsAllowed] = await Promise.all([
    loadBasketCatalog(publicClient, deployment, wallet, blockNumber),
    publicClient.readContract({
      address: deployment.contracts.diamond,
      abi: staticsBasketHolderRewardsAbi,
      functionName: "basketHolderThirdPartyClaimsAllowed",
      args: [wallet],
      blockNumber,
    }),
  ]);
  // Previously earned rewards remain claimable after the wallet transfers its final share.
  const entries = await Promise.all(
    catalog.baskets.map((basket) =>
      loadBasketRewardEntry(publicClient, deployment, basket, wallet, blockNumber)
    )
  );
  return {
    entries: entries.filter(
      (entry) => entry.walletShares > 0n || entry.amounts.some((item) => item.amount > 0n)
    ),
    thirdPartyClaimsAllowed,
  };
}

/** Sums one asset across baskets, for a headline figure per reward asset. */
export function totalRewardsByAsset(
  entries: readonly BasketRewardEntry[]
): readonly BasketRewardAmount[] {
  const totals = new Map<Address, BasketRewardAmount>();
  for (const entry of entries) {
    for (const { token, amount } of entry.amounts) {
      const existing = totals.get(token.address);
      totals.set(token.address, { token, amount: (existing?.amount ?? 0n) + amount });
    }
  }
  return [...totals.values()].filter((entry) => entry.amount > 0n);
}
