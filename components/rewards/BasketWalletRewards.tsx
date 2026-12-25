"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { decodeFunctionResult, formatUnits, getAddress, parseEventLogs } from "viem";
import { usePublicClient, useWalletClient } from "wagmi";

import {
  buildBasketHolderRewardMask,
  buildClaimBasketHolderRewardsCall,
  buildSetBasketHolderThirdPartyClaimsAllowedCall,
  staticsBasketHolderRewardsAbi,
} from "@statics-protocol/sdk/basket-wallet";

import {
  loadBasketRewardSummary,
  type BasketRewardLeg,
  type BasketRewardEntry,
} from "@/lib/baskets/rewards";
import { phaseTwoExitAbi } from "@/lib/baskets/phase-two";
import { SurfaceEmptyState } from "@/components/common/EmptyState";
import { useProtocolSurface } from "@/components/protocol/ProtocolAvailability";
import { useAppLocale } from "@/i18n/client";
import { verifyDollarDeployment } from "@/lib/dollar/deployment";
import { describePositionError } from "@/lib/positions/positions";
import { executeProtocolTransaction } from "@/lib/protocol/transactions";
import { deriveSurfaceState } from "@/lib/surface-state";
import { useWalletState } from "@/providers/wallet-context";

function displayAmount(value: bigint, decimals: number) {
  return formatUnits(value, decimals);
}

export function BasketWalletRewards() {
  const t = useTranslations("rewards");
  const locale = useAppLocale();
  const walletState = useWalletState();
  const publicClient = usePublicClient();
  const walletClient = useWalletClient();
  const protocol = useProtocolSurface();
  const deployment = protocol.deployment;
  const wallet =
    walletState.status === "ready" && walletState.address ? getAddress(walletState.address) : null;
  const [claimingBasketKey, setClaimingBasketKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const basketRewards = useQuery({
    queryKey: ["basket-rewards", deployment.protocolCommit, deployment.chainId, wallet],
    enabled:
      protocol.available && Boolean(publicClient) && Boolean(wallet) && walletState.isTargetChain,
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!publicClient || !wallet) {
        throw new Error("No verified Statics deployment is configured.");
      }
      await verifyDollarDeployment(publicClient, deployment);
      return loadBasketRewardSummary(publicClient, deployment, wallet);
    },
  });
  const claimBasketRewards = async (
    entry: BasketRewardEntry,
    rewards: readonly BasketRewardLeg[]
  ) => {
    if (
      !wallet ||
      !publicClient ||
      !walletClient.data ||
      !walletState.isTargetChain ||
      claimingBasketKey !== null
    )
      return;
    const key = `${entry.basketId}:${rewards.length === 1 ? rewards[0].token.address : "all"}`;
    const diamond = deployment.contracts.diamond;
    setClaimingBasketKey(key);
    setActionError(null);
    try {
      const positions = rewards.map(({ position }) => position);
      const mask = buildBasketHolderRewardMask(positions, entry.amounts.length - 1);
      const blockNumber = await publicClient.getBlockNumber();
      if (rewards.length > 1) {
        const impairments = await Promise.all(
          rewards
            .filter(({ position }) => position !== 0)
            .map(({ token }) =>
              publicClient.readContract({
                address: diamond,
                abi: phaseTwoExitAbi,
                functionName: "isBasketAssetImpaired",
                args: [entry.basketId, token.address],
                blockNumber,
              })
            )
        );
        if (impairments.some(Boolean)) {
          await basketRewards.refetch();
          throw new Error(t("basketRewardSelectionChanged"));
        }
      }
      const expected = await Promise.all(
        rewards.map(async ({ token }) => {
          const amount = await publicClient.readContract({
            address: diamond,
            abi: staticsBasketHolderRewardsAbi,
            functionName: "basketHolderEarned",
            args: [entry.basketId, wallet, token.address],
            blockNumber,
          });
          if (amount === 0n)
            throw new Error("There is currently nothing to claim for a selected asset.");
          return amount;
        })
      );
      const expectedByPosition = new Map(
        positions.map((position, index) => [position, expected[index]])
      );
      const amounts = rewards.map(({ token }, index) =>
        token.metadataAvailable
          ? `${displayAmount(expected[index], token.decimals)} ${token.symbol}`
          : t("basketRewardBaseUnits", { amount: expected[index].toString(), symbol: token.symbol })
      );
      await executeProtocolTransaction({
        publicClient,
        wallet,
        chainId: deployment.chainId,
        kind: "claim-basket-rewards",
        label: `Claim ${entry.basketSymbol} rewards`,
        amount: amounts.join(", "),
        to: diamond,
        data: buildClaimBasketHolderRewardsCall(entry.basketId, mask, entry.amounts.length - 1),
        sendTransaction: walletState.sendEvmTransaction,
        describeError: describePositionError,
        validateSimulation: (result) => {
          if (!result) throw new Error("The basket reward claim simulation returned no payout.");
          const paid = decodeFunctionResult({
            abi: staticsBasketHolderRewardsAbi,
            functionName: "claimBasketHolderRewards",
            data: result,
          });
          if (
            paid.length !== entry.amounts.length ||
            paid.some((value, position) => value !== (expectedByPosition.get(position) ?? 0n))
          ) {
            throw new Error(
              "The basket reward payouts changed. Refresh and review the claim again."
            );
          }
        },
        verifyConfirmation: async (receipt) => {
          const paid = parseEventLogs({
            abi: staticsBasketHolderRewardsAbi,
            eventName: "BasketHolderRewardClaimed",
            logs: receipt.logs.filter((log) => getAddress(log.address) === diamond),
            strict: true,
          }).filter(
            (event) =>
              event.args.basketId === entry.basketId &&
              getAddress(event.args.account) === wallet &&
              event.args.amount > 0n
          );
          const paidAssets = new Set(paid.map((event) => getAddress(event.args.asset)));
          if (
            paid.length !== rewards.length ||
            rewards.some(({ token }) => !paidAssets.has(token.address))
          )
            throw new Error("The receipt did not contain the reviewed basket reward claim.");
        },
      });
      await basketRewards.refetch();
    } catch (error) {
      setActionError(describePositionError(error));
    } finally {
      setClaimingBasketKey(null);
    }
  };

  const updateThirdPartyClaims = async (allowed: boolean) => {
    if (!wallet || !publicClient || !walletClient.data || !walletState.isTargetChain) return;
    const diamond = deployment.contracts.diamond;
    setClaimingBasketKey("preference");
    setActionError(null);
    try {
      await executeProtocolTransaction({
        publicClient,
        wallet,
        chainId: deployment.chainId,
        kind: "basket-reward-claim-preference",
        label: t(allowed ? "allowThirdPartyClaims" : "disableThirdPartyClaims"),
        amount: "",
        to: diamond,
        data: buildSetBasketHolderThirdPartyClaimsAllowedCall(allowed),
        sendTransaction: walletState.sendEvmTransaction,
        describeError: describePositionError,
        verifyConfirmation: async (receipt) => {
          const matching = parseEventLogs({
            abi: staticsBasketHolderRewardsAbi,
            eventName: "BasketHolderThirdPartyClaimsPreferenceSet",
            logs: receipt.logs.filter((log) => getAddress(log.address) === diamond),
            strict: true,
          }).some(
            (event) => getAddress(event.args.account) === wallet && event.args.allowed === allowed
          );
          if (!matching)
            throw new Error("The receipt did not contain the reviewed claim preference.");
        },
      });
      await basketRewards.refetch();
    } catch (error) {
      setActionError(describePositionError(error));
    } finally {
      setClaimingBasketKey(null);
    }
  };

  return (
    <section className="position-panel">
      <div className="position-section-heading">
        <div>
          <p className="dapp-section-label">{t("basketSource")}</p>
          <h2>{t("basketTitle")}</h2>
          <p>{t("basketDescription")}</p>
        </div>
      </div>

      {actionError && (
        <p className="dapp-inline-error" role="alert">
          {actionError}
        </p>
      )}
      {basketRewards.data && (
        <div className="reward-position-heading">
          <p>{t("thirdPartyClaimsDescription")}</p>
          <button
            type="button"
            disabled={
              claimingBasketKey !== null || !walletClient.data || !walletState.isTargetChain
            }
            onClick={() => void updateThirdPartyClaims(!basketRewards.data.thirdPartyClaimsAllowed)}
          >
            {t(
              basketRewards.data.thirdPartyClaimsAllowed
                ? "disableThirdPartyClaims"
                : "allowThirdPartyClaims"
            )}
          </button>
        </div>
      )}
      {basketRewards.data && basketRewards.data.entries.length > 0 ? (
        <div className="reward-position-list">
          {basketRewards.data.entries.map((entry) => {
            const earned = entry.amounts.filter((item) => item.amount > 0n);
            const eligible = earned.filter((item) => !item.impaired);
            const claimDisabled =
              claimingBasketKey !== null || !walletClient.data || !walletState.isTargetChain;
            return (
              <article className="reward-position" key={entry.basketId.toString()}>
                <div className="reward-position-heading">
                  <div>
                    <h3>{entry.basketName}</h3>
                    <span>
                      {t("eligibleBasketShares", {
                        amount: displayAmount(entry.eligibleShares, entry.decimals),
                        symbol: entry.basketSymbol,
                      })}
                    </span>
                  </div>
                </div>
                {entry.pendingShares > 0n && (
                  <p>
                    {t("pendingBasketShares", {
                      amount: displayAmount(entry.pendingShares, entry.decimals),
                      symbol: entry.basketSymbol,
                      date: new Intl.DateTimeFormat(locale, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      }).format(new Date(Number(entry.eligibleAt) * 1000)),
                    })}
                  </p>
                )}
                {eligible.length > 1 && (
                  <button
                    type="button"
                    disabled={claimDisabled}
                    onClick={() => void claimBasketRewards(entry, eligible)}
                  >
                    {claimingBasketKey === `${entry.basketId}:all`
                      ? t("claiming")
                      : t("claimAllBasketRewards")}
                  </button>
                )}
                {earned.length > 0 ? (
                  <dl>
                    {earned.map((item) => (
                      <div key={item.token.address}>
                        <dt>{item.token.symbol}</dt>
                        <dd>
                          {item.token.metadataAvailable
                            ? displayAmount(item.amount, item.token.decimals)
                            : t("basketRewardBaseUnits", {
                                amount: item.amount.toString(),
                                symbol: item.token.symbol,
                              })}
                          {item.impaired && <span>{t("impairedBasketReward")}</span>}
                          <button
                            type="button"
                            onClick={() => void claimBasketRewards(entry, [item])}
                            disabled={claimDisabled}
                            aria-label={t(item.impaired ? "retryBasketAsset" : "claimBasketAsset", {
                              symbol: item.token.symbol,
                            })}
                          >
                            {claimingBasketKey === `${entry.basketId}:${item.token.address}`
                              ? t("claiming")
                              : t(item.impaired ? "retryBasketReward" : "claim")}
                          </button>
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="reward-position-idle">{t("noClaimableBasketRewards")}</p>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <SurfaceEmptyState
          state={deriveSurfaceState({
            walletStatus: walletState.status,
            isTargetChain: walletState.isTargetChain,
            isLoading: basketRewards.isPending,
            isError: basketRewards.isError,
            isEmpty: (basketRewards.data?.entries.length ?? 0) === 0,
            hasData: Boolean(basketRewards.data),
          })}
          subject={t("basketSubject")}
          onRetry={() => void basketRewards.refetch()}
          empty={{
            title: t("noBaskets"),
            description: t("noBasketsDescription"),
            action: { label: t("browseBaskets"), href: "/app/baskets" },
          }}
        />
      )}
    </section>
  );
}
