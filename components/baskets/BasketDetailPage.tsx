"use client";

import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { encodeFunctionData, formatUnits, getAddress, type Address, type Hex } from "viem";
import { usePublicClient, useWalletClient } from "wagmi";
import { useState } from "react";
import { useTranslations } from "next-intl";

import {
  basketTokenAbi,
  buildMintCall,
  buildRedeemCall,
  buildRedeemImpairedCall,
  staticsAbi,
} from "@statics-protocol/sdk";

import {
  basketStatusLabel,
  deriveBasketActionAvailability,
  describeBasketError,
  loadBasketCatalog,
  maximumWithSlippage,
  minimumWithSlippage,
  validateBasketSimulation,
  type BasketRecord,
} from "@/lib/baskets/baskets";
import { phaseTwoExitAbi } from "@/lib/baskets/phase-two";
import { AmountPercentageSlider } from "@/components/protocol/PercentageSlider";
import {
  ProtocolSlippageControl,
  useProtocolSlippage,
} from "@/components/protocol/ProtocolSlippage";
import type { BasketConversionAction } from "@/lib/baskets/conversion-navigation";
import { BasketSwapPanel } from "@/components/baskets/BasketSwapPanel";
import { AddressDisplay } from "@/components/protocol/AddressDisplay";
import { EmptyState, SurfaceEmptyState, UnconfiguredSurface } from "@/components/common/EmptyState";
import {
  ProtocolActionScope,
  useProtocolSurface,
} from "@/components/protocol/ProtocolAvailability";
import { deriveSurfaceState } from "@/lib/surface-state";
import type { ProtocolActivityKind } from "@/lib/dollar/activity";
import { verifyDollarDeployment } from "@/lib/dollar/deployment";
import { executeProtocolTransaction } from "@/lib/protocol/transactions";
import { protocolQueryKeys } from "@/lib/protocol/query-keys";
import { useWalletState } from "@/providers/wallet-context";
import { useAppLocale } from "@/i18n/client";
import { parseLocalizedUnits } from "@/lib/i18n/amounts";
import { applyPercent } from "@/lib/protocol/ux";
import { slippagePercentToBps } from "@/lib/portal/slippage";

function displayAmount(value: bigint, decimals = 18, precision = 6): string {
  const [whole, fraction = ""] = formatUnits(value, decimals).split(".");
  const shortFraction = fraction.slice(0, precision).replace(/0+$/, "");
  return shortFraction ? `${whole}.${shortFraction}` : whole;
}

function feeTierLabel(
  tiers: BasketRecord["mintFeeTiers"],
  translate: (key: "noTier" | "tier", values?: Record<string, string>) => string
): string {
  if (tiers.length === 0) return translate("noTier");
  return tiers
    .map((tier) =>
      translate("tier", {
        fee: displayAmount(tier.feeShares),
        minimum: displayAmount(tier.minActionShares),
      })
    )
    .join(" · ");
}

export function BasketDetailPage({
  basketId,
  initialAction = "mint",
}: {
  basketId: bigint;
  initialAction?: BasketConversionAction;
}) {
  const t = useTranslations("baskets");
  const wallet = useWalletState();
  if (wallet.status === "unconfigured") return <UnconfiguredSurface subject={t("singular")} />;
  return (
    <ProtocolActionScope>
      <BasketDetailRuntime basketId={basketId} initialAction={initialAction} />
    </ProtocolActionScope>
  );
}

function BasketDetailRuntime({
  basketId,
  initialAction,
}: {
  basketId: bigint;
  initialAction: BasketConversionAction;
}) {
  const locale = useAppLocale();
  const t = useTranslations("baskets");
  const walletState = useWalletState();
  const publicClient = usePublicClient();
  const walletClient = useWalletClient();
  const protocolSlippage = useProtocolSlippage();
  const protocol = useProtocolSurface();
  const deploymentState = { status: "configured", deployment: protocol.deployment } as const;
  const wallet =
    walletState.status === "ready" && walletState.address ? getAddress(walletState.address) : null;
  const [mode, setMode] = useState<"mint" | "redeem" | "swap">(initialAction);
  const [amountInput, setAmountInput] = useState("");
  const [acknowledgedImpairedQuote, setAcknowledgedImpairedQuote] = useState("");
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  let amount = 0n;
  try {
    amount = parseLocalizedUnits(amountInput, 18, locale);
  } catch {
    amount = 0n;
  }
  const slippageBps = slippagePercentToBps(protocolSlippage);

  const catalog = useQuery({
    queryKey: protocolQueryKeys.basketCatalog(
      deploymentState.status === "configured"
        ? deploymentState.deployment.protocolCommit
        : undefined,
      wallet
    ),
    enabled: protocol.available && Boolean(publicClient),
    queryFn: async () => {
      if (!publicClient || deploymentState.status !== "configured") {
        throw new Error("No verified Statics deployment is configured.");
      }
      await verifyDollarDeployment(publicClient, deploymentState.deployment);
      return loadBasketCatalog(publicClient, deploymentState.deployment, wallet);
    },
  });
  const basket = catalog.data?.baskets.find((candidate) => candidate.basketId === basketId);
  const sourceBalance = basket?.spendableBalance ?? 0n;
  const impairedLegs =
    mode === "redeem" ? basket?.constituents.map((asset) => asset.impaired) : undefined;
  const impairmentKey = impairedLegs?.map(Number).join("") ?? "";
  const impaired = impairedLegs?.some(Boolean) ?? false;
  const disclosureKey = [
    deploymentState.deployment.protocolCommit,
    wallet,
    basketId,
    amount,
    impairmentKey,
  ].join(":");
  const quote = useQuery({
    queryKey: [
      "basket-quote",
      deploymentState.deployment.protocolCommit,
      deploymentState.deployment.chainId,
      basketId.toString(),
      mode,
      amount.toString(),
      impairmentKey,
    ],
    enabled:
      protocol.available &&
      Boolean(publicClient) &&
      deploymentState.status === "configured" &&
      Boolean(basket) &&
      mode !== "swap" &&
      amount > 0n,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      if (!publicClient || deploymentState.status !== "configured") {
        throw new Error("No verified Statics deployment is configured.");
      }
      if (mode === "swap") throw new Error("Canonical swaps use the Robinhood v4 quoter.");
      const address = deploymentState.deployment.contracts.diamond;
      const args = [basketId, amount] as const;
      const amounts = impaired
        ? await publicClient.readContract({
            address,
            abi: phaseTwoExitAbi,
            functionName: "quoteRedeemImpaired",
            args,
          })
        : await publicClient.readContract({
            address,
            abi: staticsAbi,
            functionName: mode === "mint" ? "quoteMint" : "quoteRedeem",
            args,
          });
      return { mode, amount, amounts, impairmentKey };
    },
  });
  const currentQuote =
    quote.data?.mode === mode &&
    quote.data.amount === amount &&
    quote.data.impairmentKey === impairmentKey
      ? quote.data
      : undefined;
  const quoteState =
    amount <= 0n
      ? "idle"
      : quote.isError
        ? "error"
        : quote.isFetching || quote.isPlaceholderData || !currentQuote
          ? "refreshing"
          : "ready";
  const availability =
    basket && mode !== "swap"
      ? deriveBasketActionAvailability({
          mode,
          amount,
          status: basket.status,
          quoteState,
          slippageBps,
          walletBalance: basket.walletBalance,
          spendableBalance: sourceBalance,
          constituents: basket.constituents,
          quoteAmounts: currentQuote?.amounts ?? null,
          impairedLegs,
        })
      : null;
  const recordAndSend = async ({
    kind,
    label,
    to,
    data,
    activityAmount,
    validate,
  }: {
    kind: ProtocolActivityKind;
    label: string;
    to: Address;
    data: Hex;
    activityAmount?: string;
    validate?: (result: Hex | undefined) => void;
  }) => {
    if (!wallet || !publicClient || !walletClient.data || deploymentState.status !== "configured") {
      throw new Error("The connected wallet is unavailable.");
    }
    await executeProtocolTransaction({
      publicClient,
      wallet,
      chainId: deploymentState.deployment.chainId,
      kind,
      label,
      amount: activityAmount ?? `${amountInput || "0"} ${basket?.symbol || "BasketToken"}`,
      to,
      data,
      sendTransaction: walletState.sendEvmTransaction,
      describeError: describeBasketError,
      presentation:
        kind === "approve-basket-asset" && activityAmount
          ? {
              action: label,
              description: `Approve ${activityAmount} for the reviewed mint.`,
              buttonText: "Approve reviewed amount",
              contractName: "Token approval",
            }
          : undefined,
      validateSimulation: validate,
    });
  };

  const executeNextAction = async () => {
    if (!basket || !availability || deploymentState.status !== "configured") return;
    if (mode === "swap") return;
    setPending(true);
    setActionError(null);
    try {
      if (!wallet) throw new Error("Connect a wallet before using a basket.");
      if (!availability.executable || !currentQuote || slippageBps === null) {
        throw new Error(availability.reason || "Wait for a fresh basket quote.");
      }
      if (impaired && acknowledgedImpairedQuote !== disclosureKey) {
        throw new Error("Confirm that redemption forfeits the impaired backing.");
      }
      if (mode === "mint") {
        for (let index = 0; index < basket.constituents.length; index += 1) {
          const constituent = basket.constituents[index];
          const quoted = currentQuote.amounts[index];
          if (!constituent || quoted === undefined) {
            throw new Error("The approval quote is incomplete.");
          }
          const required = maximumWithSlippage(quoted, slippageBps);
          if (constituent.allowance === null)
            throw new Error("The constituent allowance is unavailable.");
          if (constituent.allowance >= required) continue;
          await recordAndSend({
            kind: "approve-basket-asset",
            label: `Approve ${constituent.token.symbol}`,
            to: constituent.token.address,
            data: encodeFunctionData({
              abi: basketTokenAbi,
              functionName: "approve",
              args: [deploymentState.deployment.contracts.diamond, required],
            }),
            activityAmount: `${formatUnits(required, constituent.token.decimals)} ${constituent.token.symbol}`,
          });
        }
      }
      const refreshed = await quote.refetch();
      if (
        refreshed.error ||
        !refreshed.data ||
        refreshed.data.mode !== mode ||
        refreshed.data.amount !== amount ||
        refreshed.data.impairmentKey !== impairmentKey ||
        refreshed.data.amounts.length !== basket.constituents.length
      ) {
        throw new Error("The basket quote could not be refreshed for the current input.");
      }
      const bounds =
        mode === "mint"
          ? currentQuote.amounts.map((value) => maximumWithSlippage(value, slippageBps))
          : currentQuote.amounts.map((value) => minimumWithSlippage(value, slippageBps));
      const outsideReview = refreshed.data.amounts.some((value, index) =>
        mode === "mint" ? value > bounds[index] : value < bounds[index]
      );
      if (outsideReview)
        throw new Error("The quote moved beyond your reviewed bounds. Review the new quote.");
      const refreshedCatalog = await catalog.refetch();
      const currentBasket = refreshedCatalog.data?.baskets.find(
        (candidate) => candidate.basketId === basketId
      );
      if (
        refreshedCatalog.error ||
        !currentBasket ||
        currentBasket.token.address !== basket.token.address
      )
        throw new Error("The current basket is unavailable.");
      if (
        mode === "mint" &&
        currentBasket.constituents.some(
          (constituent, index) =>
            constituent.walletBalance === null ||
            constituent.allowance === null ||
            constituent.walletBalance < bounds[index] ||
            constituent.allowance < bounds[index]
        )
      )
        throw new Error("The fresh quote requires another underlying approval.");
      if (
        mode === "redeem" &&
        currentBasket.constituents.map((asset) => Number(asset.impaired)).join("") !== impairmentKey
      ) {
        throw new Error("Basket impairment changed. Review a new redemption quote.");
      }
      if (mode === "redeem" && currentBasket.spendableBalance < amount) {
        throw new Error("The wallet does not have enough spendable BasketTokens.");
      }

      const data =
        mode === "mint"
          ? buildMintCall(basketId, amount, wallet, bounds)
          : impaired
            ? buildRedeemImpairedCall(basketId, amount, wallet, bounds)
            : buildRedeemCall(basketId, amount, wallet, bounds);
      await recordAndSend({
        kind: mode === "mint" ? "mint-basket" : "redeem-basket",
        label: mode === "mint" ? `Mint ${basket.symbol}` : `Redeem ${basket.symbol}`,
        to: deploymentState.deployment.contracts.diamond,
        data,
        validate: (result) =>
          void validateBasketSimulation(
            impaired ? "redeemImpaired" : mode,
            result,
            basket.constituents.length,
            impairedLegs
          ),
      });
      setAmountInput("");
      await Promise.all([catalog.refetch(), quote.refetch()]);
    } catch (error) {
      setActionError(describeBasketError(error));
    } finally {
      setPending(false);
    }
  };

  if ((catalog.isPending || catalog.isError) && !catalog.data) {
    return (
      <SurfaceEmptyState
        state={deriveSurfaceState({
          walletStatus: "ready",
          isTargetChain: true,
          isLoading: catalog.isPending,
          isError: catalog.isError,
          isEmpty: false,
          hasData: false,
        })}
        subject={t("singular")}
        onRetry={() => void catalog.refetch()}
        empty={{ title: t("unavailable"), description: t("noData") }}
      />
    );
  }
  if (!basket) {
    return (
      <EmptyState
        title={t("notFound")}
        description={t("notFoundDescription", { id: basketId.toString() })}
        action={{ label: t("browse"), href: "/app/baskets" }}
      />
    );
  }

  const quoteLabel =
    quoteState === "ready"
      ? t("currentQuote")
      : quote.data
        ? t("previousQuote", {
            amount: formatUnits(quote.data.amount, 18),
            symbol: basket.symbol,
          })
        : t("onchainQuote");
  const quoteAmounts = currentQuote?.amounts ?? quote.data?.amounts;
  let primaryLabel = availability?.label || t("review");
  let primaryAction: (() => void) | null = () => void executeNextAction();
  if (walletState.status === "signed-out" || walletState.status === "error") {
    primaryLabel = t("signIn");
    primaryAction = walletState.login;
  } else if (walletState.status === "wallet-missing") {
    primaryLabel = t("createWallet");
    primaryAction = () => void walletState.createWallet();
  } else if (walletState.status === "ready" && !walletState.isTargetChain) {
    primaryLabel = t("switchNetwork", { network: walletState.networkName });
    primaryAction = () => void walletState.switchNetwork();
  } else if (walletState.status !== "ready") {
    primaryLabel = t("walletLoading");
    primaryAction = null;
  }

  return (
    <div className="basket-detail">
      <Link className="basket-back" href="/app/baskets">
        ← {t("all")}
      </Link>
      <section className="basket-hero">
        <div>
          <p className="dapp-section-label">
            Basket #{basket.basketId.toString()} · {basketStatusLabel(basket.status)}
          </p>
          <h2>{basket.name}</h2>
          <p>{basket.symbol}</p>
          <AddressDisplay
            address={basket.token.address}
            chainId={deploymentState.deployment.chainId}
            label={basket.symbol}
          />
        </div>
        <dl>
          <div>
            <dt>{t("totalSupply")}</dt>
            <dd>{displayAmount(basket.totalSupply)}</dd>
          </div>
          <div>
            <dt>{t("yourBalance")}</dt>
            <dd>{wallet ? displayAmount(basket.walletBalance) : t("connect")}</dd>
          </div>
          <div>
            <dt>{t("creator")}</dt>
            <dd>
              <AddressDisplay
                address={basket.creator}
                chainId={deploymentState.deployment.chainId}
              />
            </dd>
          </div>
        </dl>
      </section>

      <div className="basket-detail-grid">
        <section className="basket-composition" aria-labelledby="basket-composition-title">
          <div className="basket-section-heading">
            <div>
              <p className="dapp-section-label">{t("staticComposition")}</p>
              <h3 id="basket-composition-title">
                {t("underlyingCount", { count: basket.constituents.length })}
              </h3>
            </div>
          </div>
          <ol>
            {basket.constituents.map((constituent, index) => (
              <li key={constituent.token.address}>
                <span>{String(index + 1).padStart(2, "0")}</span>
                <div>
                  <strong>{constituent.token.symbol}</strong>
                  <small>{constituent.token.name}</small>
                  <AddressDisplay
                    address={constituent.token.address}
                    chainId={deploymentState.deployment.chainId}
                  />
                  {!constituent.token.metadataAvailable && (
                    <small className="is-warning">{t("metadataUnavailable")}</small>
                  )}
                </div>
                <div>
                  <strong>
                    {displayAmount(constituent.bundleAmount, constituent.token.decimals)}
                  </strong>
                  <small>{t("perShare")}</small>
                </div>
              </li>
            ))}
          </ol>
          <p className="dollar-warning">{t("tokenWarning", { symbol: basket.symbol })}</p>
        </section>

        <section className="basket-action-card" aria-labelledby="basket-action-title">
          <div className="dollar-tabs" aria-label={t("action")}>
            {(["mint", "redeem", "swap"] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                className={mode === choice ? "active" : undefined}
                onClick={() => {
                  setMode(choice);
                  setActionError(null);
                }}
                disabled={pending}
              >
                {t(choice)}
              </button>
            ))}
          </div>
          {mode === "swap" ? (
            <BasketSwapPanel basket={basket} deployment={deploymentState.deployment} />
          ) : (
            <>
              <h3 id="basket-action-title">
                {mode === "mint" ? t("mintTitle") : t("redeemTitle")}
              </h3>
              <label className="basket-field">
                <span>{t("amount", { symbol: basket.symbol })}</span>
                <input
                  value={amountInput}
                  onChange={(event) => {
                    setAmountInput(event.target.value);
                    setActionError(null);
                  }}
                  inputMode="decimal"
                  placeholder="0.00"
                  disabled={pending}
                />
                {mode === "redeem" && (
                  <AmountPercentageSlider
                    amount={amount}
                    maximum={sourceBalance}
                    disabled={pending || sourceBalance <= 0n}
                    label={t("amountShortcuts")}
                    onSelect={(percent) =>
                      setAmountInput(displayAmount(applyPercent(sourceBalance, percent), 18, 18))
                    }
                  />
                )}
              </label>
              <ProtocolSlippageControl />
              {mode === "redeem" && (
                <p>
                  {t("wallet")} · {displayAmount(sourceBalance)} {basket.symbol} spendable
                </p>
              )}
              <div className="basket-quote">
                <span>{quoteLabel}</span>
                {quoteAmounts ? (
                  <ul>
                    {quoteAmounts.map((value, index) => {
                      const constituent = basket.constituents[index];
                      return (
                        <li key={constituent?.token.address || index}>
                          <span>
                            {constituent?.token.symbol || t("leg", { number: index + 1 })}
                          </span>
                          <strong>{displayAmount(value, constituent?.token.decimals ?? 18)}</strong>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <strong>{t("enterAmount")}</strong>
                )}
                <small>{mode === "mint" ? t("mintProtection") : t("redeemProtection")}</small>
              </div>
              {wallet && impaired && currentQuote && (
                <label className="dollar-warning">
                  <input
                    type="checkbox"
                    checked={acknowledgedImpairedQuote === disclosureKey}
                    onChange={(event) =>
                      setAcknowledgedImpairedQuote(event.target.checked ? disclosureKey : "")
                    }
                  />
                  {t("acknowledgeImpairedExit")}
                </label>
              )}
              {availability?.reason && (
                <p className="dollar-action-reason">{availability.reason}</p>
              )}
              {actionError && (
                <p className="dapp-inline-error" role="alert">
                  {actionError}
                </p>
              )}
              <button
                className="dollar-submit"
                type="button"
                onClick={primaryAction ?? undefined}
                disabled={
                  pending ||
                  primaryAction === null ||
                  (walletState.status === "ready" &&
                    walletState.isTargetChain &&
                    (!availability?.executable ||
                      (impaired && acknowledgedImpairedQuote !== disclosureKey)))
                }
              >
                {pending ? t("waiting") : primaryLabel}
              </button>
            </>
          )}
        </section>
      </div>

      <section className="basket-parameters" aria-labelledby="basket-parameters-title">
        <div className="basket-section-heading">
          <div>
            <p className="dapp-section-label">{t("configuration")}</p>
            <h3 id="basket-parameters-title">{t("parameters")}</h3>
          </div>
        </div>
        <dl>
          <div>
            <dt>{t("mintTiers")}</dt>
            <dd>{feeTierLabel(basket.mintFeeTiers, (key, values) => t(key, values))}</dd>
          </div>
          <div>
            <dt>{t("redemptionTiers")}</dt>
            <dd>{feeTierLabel(basket.redemptionFeeTiers, (key, values) => t(key, values))}</dd>
          </div>
          <div>
            <dt>{t("flashFee")}</dt>
            <dd>{(basket.flashFeeBps / 100).toFixed(2)}%</dd>
          </div>
          <div>
            <dt>{t("originationFee")}</dt>
            <dd>{(basket.originationFeeBps / 100).toFixed(2)}%</dd>
          </div>
          <div>
            <dt>{t("extensionFee")}</dt>
            <dd>{(basket.extensionFeeBps / 100).toFixed(2)}%</dd>
          </div>
          <div>
            <dt>{t("maximumLtv")}</dt>
            <dd>{(basket.ltvBps / 100).toFixed(2)}%</dd>
          </div>
          <div>
            <dt>{t("loanDuration")}</dt>
            <dd>{t("days", { count: Math.floor(basket.loanDuration / 86_400) })}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
