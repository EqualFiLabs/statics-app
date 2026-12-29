"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  decodeFunctionResult,
  encodeFunctionData,
  formatUnits,
  getAddress,
  parseEventLogs,
  type Address,
  type TransactionReceipt,
  maxUint256,
} from "viem";
import { usePublicClient, useWalletClient } from "wagmi";

import { BasketStatus, basketTokenAbi, v4PositionManagerReadAbi } from "@statics-protocol/sdk";
import {
  buildBorrowAndProvideLiquidityCall,
  buildBorrowCall,
  buildExtendCall,
  buildRecoverCall,
  buildRepayCall,
  staticsBasketWalletTokenAbi,
  staticsWalletCreditAbi,
} from "@statics-protocol/sdk/basket-wallet";

import { AddressDisplay } from "@/components/protocol/AddressDisplay";
import { AmountPercentageSlider } from "@/components/protocol/PercentageSlider";
import { BorrowUtilizationSlider } from "@/components/loans/BorrowUtilizationSlider";
import { CreditConversionControls } from "@/components/loans/CreditConversionControls";
import {
  ProtocolSlippageControl,
  useProtocolSlippage,
} from "@/components/protocol/ProtocolSlippage";
import { SurfaceEmptyState, UnconfiguredSurface } from "@/components/common/EmptyState";
import {
  ProtocolActionScope,
  useProtocolSurface,
} from "@/components/protocol/ProtocolAvailability";
import { deriveSurfaceState, isSurfaceReady } from "@/lib/surface-state";
import { verifyDollarDeployment } from "@/lib/dollar/deployment";
import {
  borrowedLiquidityDeadline,
  borrowedLiquidityReadiness,
  calculateBorrowLiquidityPlan,
  loadBorrowLiquidityPools,
  type BorrowLiquidityPool,
  type BorrowLiquidityPlan,
} from "@/lib/liquidity/liquidity";
import {
  deriveLoanActionAvailability,
  describeLoanError,
  hasExtensionExcess,
  isCurrentBorrowQuote,
  isCurrentExtensionQuote,
  isLoanNotFoundError,
  loadBorrowQuote,
  loadExtensionQuote,
  loadLoanCatalog,
  loadRecoveryQuote,
  validateExtensionGrossAmounts,
  type BorrowQuote,
  type BorrowDestination,
  type ExtensionQuote,
  type LoanMode,
  type LoanRecord,
  type RecoveryQuote,
} from "@/lib/loans/loans";
import {
  ConfirmationVerificationError,
  executeProtocolTransaction,
} from "@/lib/protocol/transactions";
import { useWalletState } from "@/providers/wallet-context";
import { useDeployment } from "@/providers/deployment-context";
import { useAppLocale } from "@/i18n/client";
import type { AppLocale } from "@/i18n/config";
import { parseLocalizedUnits } from "@/lib/i18n/amounts";
import { applyPercent } from "@/lib/protocol/ux";
import { slippagePercentToBps } from "@/lib/portal/slippage";
import {
  findLoanCreditMarket,
  verifyLoanCreditMarket,
  type LoanCreditInput,
} from "@/lib/loans/credit-conversion";

function displayAmount(value: bigint, decimals: number): string {
  const [whole, fraction = ""] = formatUnits(value, decimals).split(".");
  const shortFraction = fraction.slice(0, 6).replace(/0+$/, "");
  return shortFraction ? `${whole}.${shortFraction}` : whole;
}

function displayDate(timestamp: bigint, locale: AppLocale): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(Number(timestamp) * 1_000));
}

function sameVector(left: readonly bigint[], right: readonly bigint[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function parseAmountInput(value: string, decimals: number, locale: AppLocale): bigint | null {
  if (!value.trim()) return null;
  try {
    return parseLocalizedUnits(value, decimals, locale);
  } catch {
    return null;
  }
}

function parseGrossAmounts(
  values: readonly string[],
  loan: LoanRecord,
  quote: ExtensionQuote,
  locale: AppLocale
): readonly bigint[] | null {
  const amounts = quote.requiredFees.map((_, index) =>
    parseAmountInput(values[index] ?? "", loan.assets[index]?.token.decimals ?? 18, locale)
  );
  return amounts.some((amount) => amount === null) ? null : (amounts as readonly bigint[]);
}

export function LoansPage({
  initialBorrowDestination = "wallet",
}: {
  initialBorrowDestination?: BorrowDestination;
}) {
  const wallet = useWalletState();
  if (wallet.status === "unconfigured") return <UnconfiguredSurface subject="Loans" />;
  return (
    <ProtocolActionScope>
      <LoansRuntime initialBorrowDestination={initialBorrowDestination} />
    </ProtocolActionScope>
  );
}

function LoansRuntime({
  initialBorrowDestination,
}: {
  initialBorrowDestination: BorrowDestination;
}) {
  const locale = useAppLocale();
  const walletState = useWalletState();
  const publicClient = usePublicClient();
  const walletClient = useWalletClient();
  const protocolSlippage = useProtocolSlippage();
  const protocol = useProtocolSurface();
  const { active } = useDeployment();
  const deploymentState = { status: "configured", deployment: protocol.deployment } as const;
  const wallet =
    walletState.status === "ready" && walletState.address ? getAddress(walletState.address) : null;
  const creditAccountKey = JSON.stringify([
    active.networkId,
    wallet,
    walletState.chainId,
    protocol.deployment.contracts.diamond,
  ]);
  const currentCreditAccount = useRef<string | undefined>(creditAccountKey);
  useLayoutEffect(() => {
    currentCreditAccount.current = creditAccountKey;
    return () => {
      currentCreditAccount.current = undefined;
    };
  }, [creditAccountKey]);
  const [mode, setMode] = useState<LoanMode>("borrow");
  const [selectedLoanId, setSelectedLoanId] = useState("");
  const [loanIdInput, setLoanIdInput] = useState("");
  const [lookedUpLoanId, setLookedUpLoanId] = useState<bigint>();
  const [selectedBasketId, setSelectedBasketId] = useState("");
  const [sharesInput, setSharesInput] = useState("");
  const [borrowDestination, setBorrowDestination] =
    useState<BorrowDestination>(initialBorrowDestination);
  const [borrowLiquidityUtilization, setBorrowLiquidityUtilization] = useState(100);
  const [borrowPoolWeights, setBorrowPoolWeights] = useState<Record<string, number>>({});
  const [borrowLiquidityAdvanced, setBorrowLiquidityAdvanced] = useState(false);
  const [grossInputs, setGrossInputs] = useState<Record<string, readonly string[]>>({});
  const [extensionAdvanced, setExtensionAdvanced] = useState(false);
  const [extensionExcessAcknowledged, setExtensionExcessAcknowledged] = useState(false);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [verificationBlocked, setVerificationBlocked] = useState(false);
  const [creditSelection, setCreditSelection] = useState<string>();
  const [creditMessage, setCreditMessage] = useState<{ account: string; message: string }>();

  const catalog = useQuery({
    queryKey: [
      "loan-catalog",
      deploymentState.deployment.chainId,
      deploymentState.status === "configured"
        ? deploymentState.deployment.protocolCommit
        : "unconfigured",
      deploymentState.deployment.contracts.diamond,
      wallet,
      lookedUpLoanId?.toString(),
    ],
    enabled:
      protocol.available &&
      deploymentState.status === "configured" &&
      Boolean(publicClient) &&
      Boolean(wallet) &&
      walletState.status === "ready" &&
      walletState.isTargetChain,
    queryFn: async () => {
      if (!publicClient || !wallet || deploymentState.status !== "configured") {
        throw new Error("No verified Statics deployment is configured.");
      }
      await verifyDollarDeployment(publicClient, deploymentState.deployment);
      return loadLoanCatalog(publicClient, deploymentState.deployment, wallet, lookedUpLoanId);
    },
  });
  const basket =
    catalog.data?.baskets.find((item) => item.basketId.toString() === selectedBasketId) ??
    catalog.data?.baskets.find(
      (item) => item.status === BasketStatus.Active && item.spendableBalance > 0n
    ) ??
    catalog.data?.baskets[0];
  const shares = basket ? (parseAmountInput(sharesInput, basket.token.decimals, locale) ?? 0n) : 0n;
  const liquidityPools = useQuery({
    queryKey: [
      "liquidity-catalog",
      deploymentState.deployment.chainId,
      deploymentState.deployment.protocolCommit,
      wallet,
      basket?.basketId.toString(),
      catalog.data?.currentBlock.toString(),
    ],
    enabled:
      protocol.available &&
      mode === "borrow" &&
      borrowDestination === "liquidity" &&
      Boolean(deploymentState.deployment.liquidity) &&
      Boolean(publicClient && wallet && basket && catalog.data) &&
      walletState.isTargetChain,
    queryFn: () => {
      if (!publicClient || !basket || !catalog.data) {
        throw new Error("No verified liquidity deployment is configured.");
      }
      return loadBorrowLiquidityPools(
        publicClient,
        deploymentState.deployment,
        basket,
        catalog.data.currentBlock
      );
    },
  });
  const borrowPools = liquidityPools.data ?? [];
  const borrowLiquidityPlan =
    basket && shares > 0n && borrowPools.length === basket.constituents.length
      ? calculateBorrowLiquidityPlan({
          basket,
          sharesIn: shares,
          pools: borrowPools,
          weights: borrowPoolWeights,
          utilizationPercent: borrowLiquidityUtilization,
          deadline: 1n,
          slippageBps: BigInt(slippagePercentToBps(protocolSlippage)),
        })
      : null;
  const borrowLiquidityReason =
    mode !== "borrow" || borrowDestination !== "liquidity"
      ? null
      : deploymentState.status !== "configured" || !deploymentState.deployment.liquidity
        ? "Borrow-to-liquidity is not configured on this deployment."
        : liquidityPools.isError
          ? "Canonical pool state is unavailable."
          : !liquidityPools.data
            ? "Loading canonical pool state…"
            : borrowLiquidityUtilization === 0
              ? "Move the allocation slider above 0 to create liquidity positions."
              : borrowedLiquidityReadiness(basket, borrowPools, borrowLiquidityPlan);

  const ownedLoans = catalog.data?.ownedLoans ?? [];
  const requestedLoan = catalog.data?.requestedLoan;
  const recoveryLoans = [
    ...ownedLoans.filter((loan) => loan.timeline === "recoverable"),
    ...(catalog.data?.publicRecoverableLoans ?? []),
  ];
  const defaultLoans = mode === "recover" ? recoveryLoans : ownedLoans;
  const requestedLoanEligible =
    requestedLoan &&
    (mode === "repay" ||
      (mode === "recover" && requestedLoan.timeline === "recoverable") ||
      (mode === "extend" && requestedLoan.walletOwned));
  const selectedLoan =
    requestedLoanEligible && requestedLoan.loanId.toString() === selectedLoanId
      ? requestedLoan
      : (defaultLoans.find((loan) => loan.loanId.toString() === selectedLoanId) ??
        (selectedLoanId ? undefined : defaultLoans[0]));

  const creditBasket = mode === "borrow" ? basket : selectedLoan?.basket;
  const creditInput: LoanCreditInput | undefined =
    mode === "borrow"
      ? { operation: mode, sharesIn: shares }
      : selectedLoan &&
          (mode === "repay" ||
            (mode === "extend" && selectedLoan.walletOwned && selectedLoan.timeline === "active"))
        ? { operation: mode, loanId: selectedLoan.loanId }
        : undefined;
  const creditMarket =
    creditInput &&
    findLoanCreditMarket(
      active.phaseTwo,
      deploymentState.deployment,
      creditBasket?.basketId,
      creditInput.operation
    );
  const creditMarketKey = [
    creditMarket?.manifest,
    creditMarket?.market.poolId,
    creditBasket?.token.address,
    creditInput?.operation,
  ];
  const creditRoute = useQuery({
    queryKey: ["loan-credit-market", ...creditMarketKey],
    enabled: Boolean(
      protocol.available && wallet && walletState.isTargetChain && publicClient && creditMarket
    ),
    retry: false,
    queryFn: async () => {
      if (!publicClient || !creditMarket || !creditBasket || !creditInput) {
        throw new Error("USDG credit is unavailable.");
      }
      const block = await publicClient.getBlock({ blockTag: "latest" });
      await verifyLoanCreditMarket(
        publicClient,
        creditMarket,
        creditBasket.token.address,
        creditInput.operation,
        block.number
      );
      return true;
    },
  });
  const creditAvailable = Boolean(
    protocol.available &&
    !catalog.isError &&
    creditMarket &&
    creditRoute.isSuccess &&
    wallet &&
    walletState.isTargetChain &&
    walletState.chainId === deploymentState.deployment.chainId
  );
  const creditKey = creditAvailable
    ? JSON.stringify([
        active.networkId,
        wallet,
        walletState.chainId,
        ...creditMarketKey,
        creditInput?.operation !== "borrow" ? creditInput?.loanId.toString() : null,
      ])
    : undefined;
  const useUsdg = creditKey !== undefined && creditSelection === creditKey;

  const borrowQuote = useQuery({
    queryKey: [
      "loan-borrow-quote",
      deploymentState.deployment.protocolCommit,
      deploymentState.deployment.chainId,
      basket?.basketId.toString(),
      shares.toString(),
    ],
    enabled:
      protocol.available &&
      mode === "borrow" &&
      deploymentState.status === "configured" &&
      Boolean(publicClient) &&
      Boolean(basket) &&
      shares > 0n,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      if (!publicClient || !basket || deploymentState.status !== "configured") {
        throw new Error("The borrow quote is unavailable.");
      }
      return loadBorrowQuote(publicClient, deploymentState.deployment, basket.basketId, shares);
    },
  });

  const extensionQuote = useQuery({
    queryKey: [
      "loan-extension-quote",
      deploymentState.deployment.protocolCommit,
      deploymentState.deployment.chainId,
      selectedLoan?.loanId.toString(),
    ],
    enabled:
      protocol.available &&
      mode === "extend" &&
      deploymentState.status === "configured" &&
      Boolean(publicClient) &&
      Boolean(selectedLoan),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      if (!publicClient || !selectedLoan || deploymentState.status !== "configured") {
        throw new Error("The extension quote is unavailable.");
      }
      return loadExtensionQuote(publicClient, deploymentState.deployment, selectedLoan.loanId);
    },
  });

  const recoveryQuote = useQuery({
    queryKey: [
      "loan-recovery-quote",
      deploymentState.deployment.protocolCommit,
      deploymentState.deployment.chainId,
      selectedLoan?.loanId.toString(),
    ],
    enabled:
      protocol.available &&
      mode === "recover" &&
      Boolean(publicClient) &&
      selectedLoan?.timeline === "recoverable",
    queryFn: () => {
      if (!publicClient || !selectedLoan) throw new Error("The recovery quote is unavailable.");
      return loadRecoveryQuote(publicClient, deploymentState.deployment, selectedLoan.loanId);
    },
  });
  const currentRecoveryQuote =
    recoveryQuote.data?.loanId === selectedLoan?.loanId ? recoveryQuote.data : undefined;

  const currentBorrowQuote = isCurrentBorrowQuote(borrowQuote.data, basket?.basketId, shares)
    ? borrowQuote.data
    : undefined;
  const currentExtensionQuote = isCurrentExtensionQuote(extensionQuote.data, selectedLoan?.loanId)
    ? extensionQuote.data
    : undefined;
  const grossValues = selectedLoan
    ? (grossInputs[selectedLoan.loanId.toString()] ??
      currentExtensionQuote?.requiredFees.map((amount, index) => {
        const token = selectedLoan.assets[index]?.token;
        return displayAmount(amount, token?.decimals ?? 18);
      }) ??
      [])
    : [];
  const parsedGross =
    selectedLoan && currentExtensionQuote
      ? extensionAdvanced
        ? parseGrossAmounts(grossValues, selectedLoan, currentExtensionQuote, locale)
        : currentExtensionQuote.requiredFees
      : null;
  const grossError =
    mode === "extend" && currentExtensionQuote
      ? parsedGross
        ? validateExtensionGrossAmounts(parsedGross, currentExtensionQuote.requiredFees)
        : "Enter a valid gross amount for every extension asset."
      : null;

  const requirements =
    mode === "repay"
      ? selectedLoan?.assets.map((asset) => asset.repaymentAmount)
      : mode === "extend"
        ? (parsedGross ?? undefined)
        : undefined;
  const baseAction =
    selectedLoan || mode === "borrow"
      ? deriveLoanActionAvailability({
          mode,
          amount: shares,
          quoteState:
            mode === "borrow"
              ? borrowQuote.isError
                ? "error"
                : currentBorrowQuote
                  ? "ready"
                  : borrowQuote.isFetching
                    ? "refreshing"
                    : "idle"
              : mode === "extend"
                ? extensionQuote.isError
                  ? "error"
                  : currentExtensionQuote
                    ? "ready"
                    : extensionQuote.isFetching
                      ? "refreshing"
                      : "idle"
                : mode === "recover"
                  ? recoveryQuote.isError
                    ? "error"
                    : currentRecoveryQuote
                      ? "ready"
                      : "refreshing"
                  : "ready",
          timeline: selectedLoan?.timeline,
          walletOwned: selectedLoan?.walletOwned,
          basketStatus: basket?.status,
          availableCollateral: basket?.spendableBalance,
          requirements,
          balances: selectedLoan?.assets.map((asset) => asset.walletBalance),
          allowances: selectedLoan?.assets.map((asset) => asset.allowance),
          extensionGrossError: grossError,
        })
      : {
          kind: "blocked" as const,
          label: "Select a loan",
          reason:
            mode === "recover"
              ? "No loan is currently beyond its recovery grace period."
              : "Select an open loan or enter its ID.",
          executable: false,
        };
  const action =
    mode === "borrow" && borrowDestination === "liquidity" && borrowLiquidityReason
      ? {
          kind: "blocked" as const,
          label: "Borrow to liquidity unavailable",
          reason: borrowLiquidityReason,
          executable: false,
        }
      : mode === "extend" && extensionAdvanced && !extensionExcessAcknowledged
        ? {
            kind: "blocked" as const,
            label: "Review advanced extension funding",
            reason: "Acknowledge that gross amounts above the exact quote are not refunded.",
            executable: false,
          }
        : baseAction;

  const clearInteractionError = () => {
    if (!verificationBlocked) setActionError(null);
    setCreditMessage(undefined);
  };

  const updateMode = (nextMode: LoanMode) => {
    setMode(nextMode);
    setSelectedLoanId("");
    setLookedUpLoanId(undefined);
    setLoanIdInput("");
    clearInteractionError();
  };

  const refetchVerifiedState = async () => {
    setPending(true);
    setActionError(null);
    try {
      const refreshed = await catalog.refetch();
      if (refreshed.error) throw refreshed.error;
      setVerificationBlocked(false);
    } catch (error) {
      setActionError(describeLoanError(error));
    } finally {
      setPending(false);
    }
  };

  const assertLoanClosed = async (loanId: bigint) => {
    if (!publicClient || deploymentState.status !== "configured") return;
    try {
      await publicClient.readContract({
        address: deploymentState.deployment.contracts.diamond,
        abi: staticsWalletCreditAbi,
        functionName: "loan",
        args: [loanId],
      });
    } catch (error) {
      if (isLoanNotFoundError(error)) return;
      throw error;
    }
    throw new Error(`Loan #${loanId.toString()} still exists after confirmation.`);
  };

  const borrowIntoLiquidity = async (
    freshBasket: NonNullable<typeof basket>,
    blockNumber: bigint,
    standardQuote: BorrowQuote
  ) => {
    if (
      !wallet ||
      !publicClient ||
      deploymentState.status !== "configured" ||
      !deploymentState.deployment.liquidity
    ) {
      throw new Error("Borrow-to-liquidity is not configured on this deployment.");
    }
    const [basketPools, latestBlock] = await Promise.all([
      loadBorrowLiquidityPools(publicClient, deploymentState.deployment, freshBasket, blockNumber),
      publicClient.getBlock({ blockNumber }),
    ]);
    if (basketPools.some((pool) => pool.decommissioned || !pool.managerSynced)) {
      throw new Error("Every canonical pool must be live and registered for borrowed liquidity.");
    }
    const deadline = borrowedLiquidityDeadline(latestBlock.timestamp);
    const plan = calculateBorrowLiquidityPlan({
      basket: freshBasket,
      sharesIn: shares,
      pools: basketPools,
      weights: borrowPoolWeights,
      utilizationPercent: borrowLiquidityUtilization,
      deadline,
      slippageBps: BigInt(slippagePercentToBps(protocolSlippage)),
    });
    if (!plan) throw new Error("The current loan cannot fund a positive amount in every pool.");
    const quote = plan.quote;
    if (
      quote.borrow.feeShares !== standardQuote.feeShares ||
      quote.borrow.collateralShares !== standardQuote.collateralShares ||
      !sameVector(
        quote.borrow.principals.map((principal) => principal.amount),
        standardQuote.principals
      )
    ) {
      throw new Error("The liquidity quote does not match the current loan quote.");
    }

    let simulatedLoanId: bigint | null = null;
    let simulatedTokenIds: readonly bigint[] = [];
    const diamond = deploymentState.deployment.contracts.diamond;
    const positionManager = deploymentState.deployment.liquidity.contracts.positionManager;
    await executeProtocolTransaction({
      publicClient,
      wallet,
      chainId: deploymentState.deployment.chainId,
      kind: "borrow-liquidity",
      label: `Borrow against ${freshBasket.symbol} into liquidity`,
      amount: `${displayAmount(shares, freshBasket.token.decimals)} ${freshBasket.symbol}`,
      to: diamond,
      data: buildBorrowAndProvideLiquidityCall(freshBasket.basketId, shares, quote.pools, wallet),
      sendTransaction: walletState.sendEvmTransaction,
      describeError: describeLoanError,
      validateSimulation: (result) => {
        if (!result) throw new Error("The borrowed-liquidity simulation returned no result.");
        const simulated = decodeFunctionResult({
          abi: staticsWalletCreditAbi,
          functionName: "borrowAndProvideLiquidity",
          data: result,
        });
        if (simulated[1].length !== basketPools.length) {
          throw new Error("The simulation did not create one liquidity position per underlying.");
        }
        simulatedLoanId = simulated[0];
        simulatedTokenIds = simulated[1];
      },
      verifyConfirmation: async (receipt) => {
        if (simulatedLoanId === null || simulatedTokenIds.length !== basketPools.length) {
          throw new Error("The simulated loan identity is unavailable.");
        }
        const originated = parseEventLogs({
          abi: staticsWalletCreditAbi,
          eventName: "LoanOriginated",
          logs: receipt.logs.filter((log) => getAddress(log.address) === diamond),
          strict: true,
        }).find(
          (event) =>
            event.args.loanId === simulatedLoanId &&
            getAddress(event.args.borrower) === wallet &&
            event.args.basketId === freshBasket.basketId &&
            event.args.sharesIn === shares &&
            event.args.feeShares === quote.borrow.feeShares &&
            event.args.collateralShares === quote.borrow.collateralShares &&
            event.args.debtShares === standardQuote.debtShares &&
            event.args.penaltyShares === standardQuote.penaltyShares &&
            getAddress(event.args.receiver) === wallet
        );
        const provided = parseEventLogs({
          abi: staticsWalletCreditAbi,
          eventName: "BorrowedLiquidityProvided",
          logs: receipt.logs.filter((log) => getAddress(log.address) === diamond),
          strict: true,
        }).find(
          (event) =>
            event.args.loanId === simulatedLoanId &&
            getAddress(event.args.borrower) === wallet &&
            event.args.basketId === freshBasket.basketId &&
            getAddress(event.args.lpRecipient) === wallet &&
            event.args.sharesIn === shares &&
            event.args.basketSharesMinted === quote.basketSharesMinted
        );
        const minted = parseEventLogs({
          abi: staticsWalletCreditAbi,
          eventName: "BorrowedLiquidityPositionMinted",
          logs: receipt.logs.filter((log) => getAddress(log.address) === diamond),
          strict: true,
        }).filter((event) => event.args.loanId === simulatedLoanId);
        const [loan, nftState] = await Promise.all([
          publicClient.readContract({
            address: diamond,
            abi: staticsWalletCreditAbi,
            functionName: "loan",
            args: [simulatedLoanId],
            blockNumber: receipt.blockNumber,
          }),
          Promise.all(
            simulatedTokenIds.map(async (tokenId) => ({
              owner: await publicClient.readContract({
                address: positionManager,
                abi: v4PositionManagerReadAbi,
                functionName: "ownerOf",
                args: [tokenId],
                blockNumber: receipt.blockNumber,
              }),
              liquidity: await publicClient.readContract({
                address: positionManager,
                abi: v4PositionManagerReadAbi,
                functionName: "getPositionLiquidity",
                args: [tokenId],
                blockNumber: receipt.blockNumber,
              }),
            }))
          ),
        ]);
        if (
          !originated ||
          !provided ||
          provided.args.v4TokenIds.length !== simulatedTokenIds.length ||
          provided.args.v4TokenIds.some((tokenId, index) => tokenId !== simulatedTokenIds[index]) ||
          minted.length !== basketPools.length ||
          basketPools.some(
            (pool, index) =>
              !minted.some(
                (event) =>
                  getAddress(event.args.asset) === pool.asset.address &&
                  event.args.v4TokenId === simulatedTokenIds[index] &&
                  getAddress(event.args.recipient) === wallet &&
                  event.args.liquidity === quote.pools[index]?.liquidity
              )
          ) ||
          getAddress(loan.borrower) !== wallet ||
          loan.basketId !== freshBasket.basketId ||
          loan.collateralShares !== quote.borrow.collateralShares ||
          loan.feeShares !== quote.borrow.feeShares ||
          loan.debtShares !== standardQuote.debtShares ||
          loan.penaltyShares !== standardQuote.penaltyShares ||
          loan.assets.length !== standardQuote.assets.length ||
          loan.assets.some((asset, index) => getAddress(asset) !== standardQuote.assets[index]) ||
          loan.principals.length !== quote.borrow.principals.length ||
          loan.principals.some(
            (principal, index) => principal !== quote.borrow.principals[index]?.amount
          ) ||
          nftState.some(
            (item, index) =>
              getAddress(item.owner) !== wallet || item.liquidity !== quote.pools[index]?.liquidity
          )
        ) {
          throw new Error(
            "The confirmed loan and liquidity positions do not match the reviewed quote."
          );
        }
      },
    });
  };

  const runAction = async () => {
    if (
      useUsdg ||
      !wallet ||
      !publicClient ||
      !walletClient.data ||
      deploymentState.status !== "configured"
    ) {
      return;
    }
    if (verificationBlocked) {
      await refetchVerifiedState();
      return;
    }
    setPending(true);
    setActionError(null);
    try {
      const refreshedResult = await catalog.refetch();
      if (!refreshedResult.data)
        throw refreshedResult.error ?? new Error("Loan state unavailable.");
      const refreshedCatalog = refreshedResult.data;
      const freshLoan = selectedLoan
        ? [
            refreshedCatalog.requestedLoan,
            ...refreshedCatalog.ownedLoans,
            ...refreshedCatalog.publicRecoverableLoans,
          ].find((loan) => loan?.loanId === selectedLoan.loanId)
        : undefined;

      if (mode === "borrow") {
        const freshBasket = refreshedCatalog.baskets.find(
          (item) => item.basketId === basket?.basketId
        );
        if (
          !freshBasket ||
          !basket ||
          !currentBorrowQuote ||
          shares <= 0n ||
          freshBasket.status !== BasketStatus.Active
        ) {
          throw new Error("Select an active basket and enter basket shares.");
        }
        const spendable = await publicClient.readContract({
          address: freshBasket.token.address,
          abi: staticsBasketWalletTokenAbi,
          functionName: "spendableBalanceOf",
          args: [wallet],
        });
        if (shares > spendable) {
          throw new Error("Your wallet no longer has enough spendable BasketToken shares.");
        }
        const quote = await loadBorrowQuote(
          publicClient,
          deploymentState.deployment,
          basket.basketId,
          shares
        );
        if (
          quote.feeShares !== currentBorrowQuote.feeShares ||
          quote.collateralShares !== currentBorrowQuote.collateralShares ||
          quote.debtShares !== currentBorrowQuote.debtShares ||
          quote.penaltyShares !== currentBorrowQuote.penaltyShares ||
          !sameVector(quote.principals, currentBorrowQuote.principals) ||
          quote.assets.length !== currentBorrowQuote.assets.length ||
          quote.assets.some((asset, index) => asset !== currentBorrowQuote.assets[index])
        ) {
          await borrowQuote.refetch();
          throw new Error(
            "The current borrow quote changed. Review the new amount before continuing."
          );
        }
        if (borrowDestination === "liquidity") {
          await borrowIntoLiquidity(freshBasket, refreshedCatalog.currentBlock, quote);
          await Promise.all([catalog.refetch(), liquidityPools.refetch(), borrowQuote.refetch()]);
          return;
        }
        const data = buildBorrowCall(basket.basketId, shares, wallet);
        let simulatedLoanId: bigint | undefined;
        await executeProtocolTransaction({
          publicClient,
          wallet,
          chainId: deploymentState.deployment.chainId,
          kind: "borrow-loan",
          label: `Borrow against ${basket.symbol}`,
          amount: `${displayAmount(shares, basket.token.decimals)} ${basket.symbol}`,
          to: deploymentState.deployment.contracts.diamond,
          data,
          sendTransaction: walletState.sendEvmTransaction,
          describeError: describeLoanError,
          validateSimulation: (result) => {
            if (!result) throw new Error("The borrow simulation returned no loan ID.");
            const [loanId, simulatedPrincipals] = decodeFunctionResult({
              abi: staticsWalletCreditAbi,
              functionName: "borrow",
              data: result,
            });
            simulatedLoanId = loanId;
            if (!sameVector(simulatedPrincipals, quote.principals)) {
              throw new Error("The borrow simulation does not match the current principal quote.");
            }
          },
          verifyConfirmation: (receipt) =>
            verifyBorrowConfirmation(receipt, quote, wallet, simulatedLoanId),
        });
      } else {
        if (!freshLoan) throw new Error("The selected loan is no longer open.");
        if (mode === "recover" && freshLoan.timeline !== "recoverable") {
          throw new Error("The selected loan is not yet recoverable.");
        }
        if (mode === "extend" && (!freshLoan.walletOwned || freshLoan.timeline !== "active")) {
          throw new Error("Only the borrower can extend a loan before maturity.");
        }

        let currentRequirements: readonly bigint[] = [];
        let extension: ExtensionQuote | null = null;
        if (mode === "repay") {
          if (
            !selectedLoan ||
            !sameVector(
              freshLoan.assets.map((asset) => asset.repaymentAmount),
              selectedLoan.assets.map((asset) => asset.repaymentAmount)
            )
          )
            throw new Error("The current repayment amounts changed. Review the loan again.");
          currentRequirements = freshLoan.assets.map((asset) => asset.repaymentAmount);
        } else if (mode === "extend") {
          extension = await loadExtensionQuote(
            publicClient,
            deploymentState.deployment,
            freshLoan.loanId
          );
          if (
            extension.assets.length !== freshLoan.assets.length ||
            extension.assets.some(
              (asset, index) => asset !== freshLoan.assets[index]?.token.address
            )
          ) {
            throw new Error("The current extension asset vector no longer matches the loan.");
          }
          if (!parsedGross) throw new Error("Enter valid gross extension amounts.");
          const error = validateExtensionGrossAmounts(parsedGross, extension.requiredFees);
          if (error) throw new Error(error);
          currentRequirements = parsedGross;
        }

        const insufficientBalance = currentRequirements.findIndex(
          (amount, index) => (freshLoan.assets[index]?.walletBalance ?? 0n) < amount
        );
        if (insufficientBalance >= 0) {
          throw new Error(`The wallet lacks required asset ${insufficientBalance + 1}.`);
        }
        for (
          let approvalIndex = 0;
          approvalIndex < currentRequirements.length;
          approvalIndex += 1
        ) {
          const amount = currentRequirements[approvalIndex] ?? 0n;
          const loanAsset = freshLoan.assets[approvalIndex];
          if ((loanAsset?.allowance ?? 0n) >= amount) continue;
          if (!loanAsset || loanAsset.walletBalance < amount) {
            throw new Error(`The wallet lacks required asset ${approvalIndex + 1}.`);
          }
          const data = encodeFunctionData({
            abi: basketTokenAbi,
            functionName: "approve",
            args: [deploymentState.deployment.contracts.diamond, amount],
          });
          await executeProtocolTransaction({
            publicClient,
            wallet,
            chainId: deploymentState.deployment.chainId,
            kind: "approve-loan-asset",
            label: `Approve ${loanAsset.token.symbol} for loan #${freshLoan.loanId.toString()}`,
            amount: `${displayAmount(amount, loanAsset.token.decimals)} ${loanAsset.token.symbol}`,
            to: loanAsset.token.address,
            data,
            sendTransaction: walletState.sendEvmTransaction,
            describeError: describeLoanError,
            presentation: {
              action: `Approve ${loanAsset.token.symbol}`,
              description: `Allow the Diamond to take up to ${formatUnits(amount, loanAsset.token.decimals)} ${loanAsset.token.symbol} for this loan.`,
              buttonText: "Approve reviewed amount",
              contractName: "Token approval",
            },
            validateSimulation: (result) => {
              if (!result) return;
              const approved = decodeFunctionResult({
                abi: basketTokenAbi,
                functionName: "approve",
                data: result,
              });
              if (!approved) throw new Error("The token simulation did not approve the amount.");
            },
            verifyConfirmation: async () => {
              const allowance = await publicClient.readContract({
                address: loanAsset.token.address,
                abi: basketTokenAbi,
                functionName: "allowance",
                args: [wallet, deploymentState.deployment.contracts.diamond],
              });
              if (allowance < amount) {
                throw new Error("The confirmed token allowance is below the required amount.");
              }
            },
          });
        }
        if (mode === "repay") {
          await executeProtocolTransaction({
            publicClient,
            wallet,
            chainId: deploymentState.deployment.chainId,
            kind: "repay-loan",
            label: `Repay loan #${freshLoan.loanId.toString()}`,
            amount: `${freshLoan.assets.length} principal assets`,
            to: deploymentState.deployment.contracts.diamond,
            data: buildRepayCall(freshLoan.loanId),
            sendTransaction: walletState.sendEvmTransaction,
            describeError: describeLoanError,
            verifyConfirmation: async (receipt) => {
              const closed = parseEventLogs({
                abi: staticsWalletCreditAbi,
                eventName: "LoanRepaid",
                logs: receipt.logs.filter(
                  (log) => getAddress(log.address) === deploymentState.deployment.contracts.diamond
                ),
                strict: true,
              }).some(
                (event) =>
                  event.args.loanId === freshLoan.loanId &&
                  getAddress(event.args.borrower) === freshLoan.borrower &&
                  getAddress(event.args.payer) === wallet
              );
              if (!closed) throw new Error("The receipt did not contain the reviewed repayment.");
              await assertLoanClosed(freshLoan.loanId);
            },
          });
        } else if (mode === "extend" && extension) {
          const maturityBefore = freshLoan.maturity;
          const principalsBefore = freshLoan.assets.map((asset) => asset.principal);
          await executeProtocolTransaction({
            publicClient,
            wallet,
            chainId: deploymentState.deployment.chainId,
            kind: "extend-loan",
            label: `Extend loan #${freshLoan.loanId.toString()}`,
            amount: `${currentRequirements.length} extension fees`,
            to: deploymentState.deployment.contracts.diamond,
            data: buildExtendCall(freshLoan.loanId, currentRequirements),
            sendTransaction: walletState.sendEvmTransaction,
            describeError: describeLoanError,
            verifyConfirmation: async () => {
              const after = await publicClient.readContract({
                address: deploymentState.deployment.contracts.diamond,
                abi: staticsWalletCreditAbi,
                functionName: "loan",
                args: [freshLoan.loanId],
              });
              if (
                BigInt(after.maturity) !== maturityBefore + BigInt(freshLoan.basket.loanDuration) ||
                !sameVector(after.principals, principalsBefore)
              ) {
                throw new Error("The extended loan state does not match the reviewed quote.");
              }
            },
          });
        } else if (mode === "recover") {
          const freshQuote = await loadRecoveryQuote(
            publicClient,
            deploymentState.deployment,
            freshLoan.loanId
          );
          if (
            !currentRecoveryQuote ||
            freshQuote.recoverableAt !== currentRecoveryQuote.recoverableAt ||
            freshQuote.burnShares !== currentRecoveryQuote.burnShares ||
            freshQuote.unlockedShares !== currentRecoveryQuote.unlockedShares ||
            freshQuote.assets.length !== currentRecoveryQuote.assets.length ||
            freshQuote.assets.some(
              (asset, index) => asset !== currentRecoveryQuote.assets[index]
            ) ||
            !sameVector(freshQuote.callerAmounts, currentRecoveryQuote.callerAmounts) ||
            !sameVector(freshQuote.protocolAmounts, currentRecoveryQuote.protocolAmounts)
          ) {
            await recoveryQuote.refetch();
            throw new Error(
              "The recovery quote changed. Review the new amounts before continuing."
            );
          }
          await executeProtocolTransaction({
            publicClient,
            wallet,
            chainId: deploymentState.deployment.chainId,
            kind: "recover-loan",
            label: `Recover loan #${freshLoan.loanId.toString()}`,
            amount: `${displayAmount(
              freshLoan.collateralShares,
              freshLoan.basket.token.decimals
            )} ${freshLoan.basket.symbol}`,
            to: deploymentState.deployment.contracts.diamond,
            data: buildRecoverCall(freshLoan.loanId),
            sendTransaction: walletState.sendEvmTransaction,
            describeError: describeLoanError,
            verifyConfirmation: async (receipt) => {
              const closed = parseEventLogs({
                abi: staticsWalletCreditAbi,
                eventName: "LoanRecovered",
                logs: receipt.logs.filter(
                  (log) => getAddress(log.address) === deploymentState.deployment.contracts.diamond
                ),
                strict: true,
              }).some(
                (event) =>
                  event.args.loanId === freshLoan.loanId &&
                  getAddress(event.args.borrower) === freshLoan.borrower &&
                  getAddress(event.args.caller) === wallet &&
                  event.args.burnedShares === freshQuote.burnShares &&
                  event.args.unlockedShares === freshQuote.unlockedShares
              );
              if (!closed) throw new Error("The receipt did not contain the reviewed recovery.");
              await assertLoanClosed(freshLoan.loanId);
            },
          });
        }
      }
      await catalog.refetch();
      if (mode === "borrow") await borrowQuote.refetch();
      if (mode === "extend") await extensionQuote.refetch();
    } catch (error) {
      if (error instanceof ConfirmationVerificationError) setVerificationBlocked(true);
      setActionError(describeLoanError(error));
    } finally {
      setPending(false);
    }
  };

  const verifyBorrowConfirmation = async (
    receipt: TransactionReceipt,
    quote: BorrowQuote,
    borrower: Address,
    simulatedLoanId: bigint | undefined
  ) => {
    if (!publicClient || deploymentState.status !== "configured") return;
    const diamond = deploymentState.deployment.contracts.diamond;
    const event = parseEventLogs({
      abi: staticsWalletCreditAbi,
      eventName: "LoanOriginated",
      logs: receipt.logs.filter((log) => getAddress(log.address) === diamond),
      strict: true,
    }).find(
      (log) =>
        log.args.loanId === simulatedLoanId &&
        getAddress(log.args.borrower) === borrower &&
        getAddress(log.args.receiver) === borrower &&
        log.args.basketId === quote.basketId &&
        log.args.sharesIn === quote.sharesIn &&
        log.args.feeShares === quote.feeShares &&
        log.args.collateralShares === quote.collateralShares &&
        log.args.debtShares === quote.debtShares &&
        log.args.penaltyShares === quote.penaltyShares
    );
    if (!event) throw new Error("The receipt did not contain the reviewed LoanOriginated event.");
    const loan = await publicClient.readContract({
      address: diamond,
      abi: staticsWalletCreditAbi,
      functionName: "loan",
      args: [event.args.loanId],
      blockNumber: receipt.blockNumber,
    });
    if (
      getAddress(loan.borrower) !== borrower ||
      loan.basketId !== quote.basketId ||
      loan.collateralShares !== quote.collateralShares ||
      loan.feeShares !== quote.feeShares ||
      !sameVector(loan.principals, quote.principals) ||
      loan.assets.length !== quote.assets.length ||
      loan.assets.some((asset, index) => getAddress(asset) !== quote.assets[index])
    ) {
      throw new Error("The confirmed loan state does not match the reviewed borrow quote.");
    }
  };

  const surfaceState = deriveSurfaceState({
    walletStatus: walletState.status,
    isTargetChain: walletState.isTargetChain,
    isLoading: protocol.available && catalog.isPending,
    isError: catalog.isError,
    // Owned loans plus any that are publicly recoverable.
    isEmpty:
      !protocol.available ||
      (catalog.data?.ownedLoans.length ?? 0) +
        (catalog.data?.publicRecoverableLoans.length ?? 0) ===
        0,
    hasData: !protocol.available || Boolean(catalog.data),
  });

  let primaryLabel = verificationBlocked ? "Refresh protocol state" : action.label;
  let primaryAction: (() => void) | null = action.executable ? () => void runAction() : null;
  if (verificationBlocked) primaryAction = () => void refetchVerifiedState();
  if (walletState.status === "signed-out" || walletState.status === "error") {
    primaryLabel = "Sign in to continue";
    primaryAction = walletState.login;
  } else if (walletState.status === "wallet-missing") {
    primaryLabel = "Create embedded wallet";
    primaryAction = () => void walletState.createWallet();
  } else if (walletState.status === "ready" && !walletState.isTargetChain) {
    primaryLabel = `Switch to ${walletState.networkName}`;
    primaryAction = () => void walletState.switchNetwork();
  } else if (walletState.status !== "ready") {
    primaryLabel = "Wallet loading…";
    primaryAction = null;
  }

  return (
    <>
      <section className="remaining-hero" aria-labelledby="loans-title">
        <div>
          <p className="dapp-section-label">Loans</p>
          <h2 id="loans-title">Your loans</h2>
          <p>
            Each loan stands on its own, with its own collateral locked against it and its own due
            date. Repaying one does not affect the others.
          </p>
        </div>
        <dl>
          <div>
            <dt>Open loans</dt>
            <dd>{catalog.data?.ownedLoans.length ?? "—"}</dd>
          </div>
          <div>
            <dt>Principal value</dt>
            <dd>USD reference unavailable</dd>
          </div>
          <div>
            <dt>Public recoverable</dt>
            <dd>{catalog.data?.publicRecoverableLoans.length ?? "—"}</dd>
          </div>
        </dl>
      </section>

      {catalog.isFetching && catalog.data && (
        <p className="dollar-warning">Refreshing current loan and wallet state…</p>
      )}
      {catalog.data?.warnings.map((warning) => (
        <p className="dollar-warning" key={warning}>
          {warning}
        </p>
      ))}
      {catalog.isError && catalog.data && (
        <p className="dollar-warning" role="status">
          Loan data is temporarily unavailable. Showing the last received state.
        </p>
      )}
      {actionError && (
        <p className={verificationBlocked ? "dollar-warning" : "dapp-inline-error"} role="alert">
          {actionError}
        </p>
      )}
      {creditMessage?.account === creditAccountKey && <p role="status">{creditMessage.message}</p>}

      <div className="remaining-layout">
        <section className="remaining-list" aria-label="Current loans">
          <div className="remaining-section-heading">
            <div>
              <p className="dapp-section-label">Your loans</p>
              <h3>Independent obligations</h3>
            </div>
          </div>

          {!isSurfaceReady(surfaceState) ? (
            <SurfaceEmptyState
              state={surfaceState}
              subject="loans"
              onRetry={() => void catalog.refetch()}
              empty={{
                title: "You do not have any loans",
                description:
                  "Borrow against BasketToken shares in your wallet. Each loan has its own due date.",
                action: { label: "View baskets", href: "/app/baskets" },
              }}
            />
          ) : (
            <>
              {catalog.data?.ownedLoans.map((loan) => (
                <LoanTrancheButton
                  key={loan.loanId.toString()}
                  loan={loan}
                  selected={selectedLoan?.loanId === loan.loanId}
                  onSelect={() => {
                    setSelectedLoanId(loan.loanId.toString());
                    clearInteractionError();
                  }}
                />
              ))}
              {Boolean(catalog.data?.publicRecoverableLoans.length) && (
                <div className="remaining-section-heading loan-queue-heading">
                  <div>
                    <p className="dapp-section-label">Recovery queue</p>
                    <h3>Non-owned recoverable loans</h3>
                  </div>
                </div>
              )}
              {catalog.data?.publicRecoverableLoans.map((loan) => (
                <LoanTrancheButton
                  key={loan.loanId.toString()}
                  loan={loan}
                  selected={selectedLoan?.loanId === loan.loanId}
                  onSelect={() => {
                    setSelectedLoanId(loan.loanId.toString());
                    setMode("recover");
                    clearInteractionError();
                  }}
                />
              ))}
            </>
          )}
        </section>

        <section className="remaining-workspace">
          <div className="remaining-section-heading">
            <div>
              <p className="dapp-section-label">Reviewed onchain action</p>
              <h3>
                {mode === "borrow" ? "New loan quote" : `Loan #${selectedLoan?.loanId ?? "—"}`}
              </h3>
            </div>
            {mode !== "borrow" && selectedLoan && (
              <span className={`remaining-status is-${selectedLoan.timeline}`}>
                {selectedLoan.timeline}
              </span>
            )}
          </div>

          <div className="dollar-tabs remaining-tabs" aria-label="Loan action">
            {(["borrow", "repay", "extend", "recover"] as const).map((item) => (
              <button
                key={item}
                type="button"
                className={mode === item ? "active" : undefined}
                onClick={() => updateMode(item)}
                disabled={pending}
              >
                {item}
              </button>
            ))}
          </div>

          {mode !== "borrow" && (
            <form
              className="basket-field"
              onSubmit={(event) => {
                event.preventDefault();
                if (!/^\d{1,78}$/.test(loanIdInput)) return;
                const id = BigInt(loanIdInput);
                if (id > maxUint256) return;
                setLookedUpLoanId(id);
                setSelectedLoanId(id.toString());
                clearInteractionError();
              }}
            >
              <label>
                <span>Find an open loan by ID</span>
                <input
                  inputMode="numeric"
                  maxLength={78}
                  value={loanIdInput}
                  onChange={(event) => setLoanIdInput(event.target.value)}
                />
              </label>
              <button
                type="submit"
                disabled={
                  pending || !/^\d{1,78}$/.test(loanIdInput) || BigInt(loanIdInput) > maxUint256
                }
              >
                Find loan
              </button>
              {lookedUpLoanId !== undefined && !catalog.isFetching && !selectedLoan && (
                <small role="status">This loan is unavailable for the selected action.</small>
              )}
            </form>
          )}

          {mode !== "borrow" && creditAvailable && (
            <label className="basket-field">
              <span>{mode === "extend" ? "Pay extension fee with" : "Repay with"}</span>
              <select
                disabled={pending}
                value={useUsdg ? "usdg" : "assets"}
                onChange={(event) => {
                  setCreditSelection(event.target.value === "usdg" ? creditKey : undefined);
                  clearInteractionError();
                }}
              >
                <option value="assets">Basket constituents</option>
                <option value="usdg">USDG</option>
              </select>
            </label>
          )}

          {mode === "borrow" ? (
            <BorrowFields
              catalog={catalog.data}
              basketId={basket?.basketId.toString() ?? ""}
              sharesInput={sharesInput}
              shares={shares}
              wallet={wallet}
              chainId={deploymentState.deployment.chainId}
              quote={currentBorrowQuote}
              destination={useUsdg ? "usdg" : borrowDestination}
              creditAvailable={creditAvailable}
              pending={pending}
              liquidityAvailable={Boolean(deploymentState.deployment.liquidity)}
              liquidityPools={borrowPools}
              liquidityPlan={borrowLiquidityPlan}
              utilizationPercent={borrowLiquidityUtilization}
              advanced={borrowLiquidityAdvanced}
              weights={borrowPoolWeights}
              onBasket={(value) => {
                setSelectedBasketId(value);
                clearInteractionError();
              }}
              onShares={(value) => {
                setSharesInput(value);
                clearInteractionError();
              }}
              onDestination={(value) => {
                setCreditSelection(value === "usdg" ? creditKey : undefined);
                if (value !== "usdg") setBorrowDestination(value);
                clearInteractionError();
              }}
              onUtilization={setBorrowLiquidityUtilization}
              onAdvanced={setBorrowLiquidityAdvanced}
              onPoolWeight={(poolId, value) => {
                setBorrowPoolWeights((current) => ({ ...current, [poolId]: value }));
                clearInteractionError();
              }}
            />
          ) : selectedLoan ? (
            <LoanDetails
              loan={selectedLoan}
              mode={mode}
              useUsdg={useUsdg}
              extensionQuote={currentExtensionQuote}
              recoveryQuote={currentRecoveryQuote}
              grossValues={grossValues}
              chainId={deploymentState.deployment.chainId}
              advanced={extensionAdvanced}
              excessAcknowledged={extensionExcessAcknowledged}
              onAdvanced={(value) => {
                setExtensionAdvanced(value);
                setExtensionExcessAcknowledged(false);
              }}
              onExcessAcknowledged={setExtensionExcessAcknowledged}
              onGross={(index, value) => {
                const next = [...grossValues];
                next[index] = value;
                setGrossInputs((current) => ({
                  ...current,
                  [selectedLoan.loanId.toString()]: next,
                }));
                clearInteractionError();
              }}
            />
          ) : (
            <p className="activity-empty">{action.reason}</p>
          )}

          {mode === "recover" && (
            <p className="dollar-warning">
              Anyone can submit recovery once the grace period ends. The share burn, unlocked
              shares, and any caller payout are shown in the current quote.
            </p>
          )}
          {!useUsdg &&
            mode === "extend" &&
            extensionAdvanced &&
            parsedGross &&
            currentExtensionQuote &&
            hasExtensionExcess(parsedGross, currentExtensionQuote.requiredFees) && (
              <p className="dollar-warning">
                Gross amounts above the current fee are credited in full to protocol rewards and are
                not refunded.
              </p>
            )}
          {!useUsdg && action.reason && <p className="dollar-warning">{action.reason}</p>}

          {useUsdg &&
          !verificationBlocked &&
          creditMarket &&
          creditBasket &&
          creditInput &&
          wallet &&
          publicClient ? (
            <CreditConversionControls
              key={JSON.stringify([
                creditKey,
                mode === "borrow" ? shares.toString() : selectedLoan?.maturity.toString(),
                protocolSlippage,
              ])}
              client={publicClient}
              credit={creditMarket}
              basket={creditBasket}
              input={creditInput}
              payer={wallet}
              slippageBps={BigInt(slippagePercentToBps(protocolSlippage))}
              sendTransaction={walletState.sendEvmTransaction}
              onPending={setPending}
              disabled={pending}
              onVerified={async (message) => {
                if (currentCreditAccount.current !== creditAccountKey) return;
                setCreditMessage({ account: creditAccountKey, message });
                await catalog.refetch();
              }}
              onUnverified={(error) => {
                if (currentCreditAccount.current !== creditAccountKey) return;
                setVerificationBlocked(true);
                setActionError(error.message);
              }}
            />
          ) : (
            <button
              type="button"
              className="dollar-submit"
              onClick={primaryAction ?? undefined}
              disabled={pending || primaryAction === null}
            >
              {pending ? "Confirming and verifying…" : primaryLabel}
            </button>
          )}
        </section>
      </div>
    </>
  );
}

function LoanTrancheButton({
  loan,
  selected,
  onSelect,
}: {
  loan: LoanRecord;
  selected: boolean;
  onSelect: () => void;
}) {
  const locale = useAppLocale();
  return (
    <button
      type="button"
      className={`loan-tranche${selected ? " is-selected" : ""}`}
      onClick={onSelect}
    >
      <span className={`remaining-status is-${loan.timeline}`}>{loan.timeline}</span>
      <strong>Loan #{loan.loanId.toString()}</strong>
      <small>
        Basket #{loan.basket.basketId.toString()} · {loan.basket.symbol}
        {!loan.walletOwned ? " · Other borrower" : ""}
      </small>
      <span className="loan-time">Matures {displayDate(loan.maturity, locale)}</span>
      <small>Recovery strictly after {displayDate(loan.recoverableAt, locale)}</small>
    </button>
  );
}

function BorrowFields({
  catalog,
  basketId,
  sharesInput,
  shares,
  wallet,
  chainId,
  quote,
  destination,
  creditAvailable,
  pending,
  liquidityAvailable,
  liquidityPools,
  liquidityPlan,
  utilizationPercent,
  advanced,
  weights,
  onBasket,
  onShares,
  onDestination,
  onUtilization,
  onAdvanced,
  onPoolWeight,
}: {
  catalog: Awaited<ReturnType<typeof loadLoanCatalog>> | undefined;
  basketId: string;
  sharesInput: string;
  shares: bigint;
  wallet: Address | null;
  chainId: number;
  quote: BorrowQuote | undefined;
  destination: BorrowDestination | "usdg";
  creditAvailable: boolean;
  pending: boolean;
  liquidityAvailable: boolean;
  liquidityPools: readonly BorrowLiquidityPool[];
  liquidityPlan: BorrowLiquidityPlan | null;
  utilizationPercent: number;
  advanced: boolean;
  weights: Readonly<Record<string, number>>;
  onBasket: (value: string) => void;
  onShares: (value: string) => void;
  onDestination: (value: BorrowDestination | "usdg") => void;
  onUtilization: (value: number) => void;
  onAdvanced: (value: boolean) => void;
  onPoolWeight: (poolId: string, value: number) => void;
}) {
  const basket = catalog?.baskets.find((item) => item.basketId.toString() === basketId);
  const destinationLabel = useId();
  return (
    <>
      <label className="basket-field">
        <span id={destinationLabel}>Receive borrowed liquidity</span>
        <select
          aria-labelledby={destinationLabel}
          value={destination}
          disabled={pending}
          onChange={(event) => onDestination(event.target.value as BorrowDestination | "usdg")}
        >
          <option value="wallet">In my wallet</option>
          {creditAvailable && <option value="usdg">As USDG</option>}
          {liquidityAvailable && (
            <option value="liquidity">As canonical Uniswap v4 liquidity</option>
          )}
        </select>
        <small>
          {destination === "wallet"
            ? "Receive every borrowed underlying directly in your wallet."
            : destination === "usdg"
              ? "Convert the borrowed assets to USDG in one transaction."
              : "Atomically pair the borrowed underlyings with newly minted basket shares and receive one LP NFT per underlying."}
        </small>
      </label>
      <div className="remaining-form-grid">
        <label className="basket-field">
          <span>Wallet BasketToken</span>
          <select value={basketId} onChange={(event) => onBasket(event.target.value)}>
            {(catalog?.baskets ?? []).map((item) => (
              <option key={item.basketId.toString()} value={item.basketId.toString()}>
                #{item.basketId.toString()} · {item.symbol}
              </option>
            ))}
          </select>
        </label>
        <label className="basket-field">
          <span>Use as collateral</span>
          <input
            inputMode="decimal"
            value={sharesInput}
            onChange={(event) => onShares(event.target.value)}
            placeholder="0"
          />
          {basket && (
            <>
              <small>
                Spendable {displayAmount(basket.spendableBalance, basket.token.decimals)}{" "}
                {basket.symbol}
                {" · Locked "}
                {displayAmount(
                  basket.walletBalance - basket.spendableBalance,
                  basket.token.decimals
                )}{" "}
                {basket.symbol}
              </small>
              <AmountPercentageSlider
                amount={shares}
                maximum={basket.spendableBalance}
                label="Use spendable shares"
                onSelect={(percent) =>
                  onShares(
                    displayAmount(
                      applyPercent(basket.spendableBalance, percent),
                      basket.token.decimals
                    )
                  )
                }
              />
            </>
          )}
        </label>
        <div className="basket-field">
          <span>
            {destination === "liquidity"
              ? "LP recipient"
              : destination === "usdg"
                ? "Proceeds recipient"
                : "Principal receiver"}
          </span>
          {wallet ? (
            <AddressDisplay address={wallet} chainId={chainId} label="Current wallet" />
          ) : (
            <small>Connect a wallet</small>
          )}
        </div>
      </div>
      {destination === "liquidity" && (
        <>
          <p className="dollar-warning">
            This locks basket collateral, originates the same loan shown below, and creates the
            canonical full-range liquidity positions atomically. Failed pool creation reverts the
            entire loan.
          </p>
          <div className="borrow-liquidity-controls">
            <BorrowUtilizationSlider value={utilizationPercent} onChange={onUtilization} />
            <label className="protocol-checkbox">
              <input
                type="checkbox"
                checked={advanced}
                onChange={(event) => onAdvanced(event.target.checked)}
              />
              Advanced pool weights
            </label>
            {advanced && (
              <div className="remaining-form-grid">
                {liquidityPools.map((pool) => (
                  <label className="basket-field" key={pool.poolId}>
                    <span>{pool.asset.symbol} allocation weight</span>
                    <div className="protocol-percent-input">
                      <input
                        inputMode="numeric"
                        value={weights[pool.poolId] ?? 100}
                        min={1}
                        max={100}
                        onChange={(event) =>
                          onPoolWeight(
                            pool.poolId,
                            Math.max(1, Math.min(100, Number(event.target.value) || 1))
                          )
                        }
                      />
                      <span>%</span>
                    </div>
                  </label>
                ))}
              </div>
            )}
            <ProtocolSlippageControl />
            {liquidityPlan && (
              <section className="borrow-liquidity-preview" aria-live="polite">
                <h4>Liquidity preview</h4>
                <p>
                  {liquidityPlan.allocations.length} LP NFTs · principal not used is returned to
                  your wallet.
                </p>
                <ul>
                  {liquidityPlan.allocations.map((allocation) => (
                    <li key={allocation.poolId}>
                      <strong>{allocation.asset.symbol} pool</strong>
                      <span>
                        Deposit {displayAmount(allocation.assetAmount, allocation.asset.decimals)}{" "}
                        {allocation.asset.symbol} + {displayAmount(allocation.basketAmount, 18)}{" "}
                        {basket?.symbol}
                      </span>
                      <small>
                        Uses{" "}
                        {displayAmount(
                          allocation.principal - allocation.refund,
                          allocation.asset.decimals
                        )}{" "}
                        {allocation.asset.symbol}; returns{" "}
                        {displayAmount(allocation.refund, allocation.asset.decimals)}.
                      </small>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </>
      )}
      {destination !== "usdg" && (
        <dl className="remaining-quote">
          <div>
            <dt>Origination fee</dt>
            <dd>
              {quote && basket
                ? `${displayAmount(quote.feeShares, basket.token.decimals)} ${basket.symbol}`
                : "Current quote required"}
            </dd>
          </div>
          <div>
            <dt>Locked collateral</dt>
            <dd>
              {quote && basket
                ? `${displayAmount(quote.collateralShares, basket.token.decimals)} ${basket.symbol}`
                : "Current quote required"}
            </dd>
          </div>
          <div>
            <dt>Maturity</dt>
            <dd>
              {basket ? `${Math.round(basket.loanDuration / 86_400)} days after confirmation` : "—"}
            </dd>
          </div>
          <div>
            <dt>Recovery</dt>
            <dd>Strictly 1 hour after maturity</dd>
          </div>
        </dl>
      )}
      {destination !== "usdg" && quote && basket && (
        <div className="principal-vector" aria-label="Borrow principal vector">
          <div>
            <span>You receive</span>
            <small>Fresh onchain quote</small>
          </div>
          <ul>
            {quote.assets.map((asset, index) => {
              const constituent = basket.constituents.find((item) => item.token.address === asset);
              return (
                <li key={asset}>
                  <span>
                    {constituent?.token.symbol ?? `${asset.slice(0, 6)}…${asset.slice(-4)}`}
                  </span>
                  <strong>
                    {constituent?.token.metadataAvailable
                      ? displayAmount(quote.principals[index] ?? 0n, constituent.token.decimals)
                      : (quote.principals[index] ?? 0n).toString()}
                  </strong>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}

function LoanDetails({
  loan,
  mode,
  useUsdg,
  extensionQuote,
  recoveryQuote,
  grossValues,
  chainId,
  advanced,
  excessAcknowledged,
  onAdvanced,
  onExcessAcknowledged,
  onGross,
}: {
  loan: LoanRecord;
  mode: Exclude<LoanMode, "borrow">;
  useUsdg: boolean;
  extensionQuote: ExtensionQuote | undefined;
  recoveryQuote: RecoveryQuote | undefined;
  grossValues: readonly string[];
  chainId: number;
  advanced: boolean;
  excessAcknowledged: boolean;
  onAdvanced: (value: boolean) => void;
  onExcessAcknowledged: (value: boolean) => void;
  onGross: (index: number, value: string) => void;
}) {
  const locale = useAppLocale();
  return (
    <>
      <div className="loan-detail-meta">
        <AddressDisplay address={loan.borrower} chainId={chainId} label="Borrower" />
        <p>
          Matures {displayDate(loan.maturity, locale)} · Recovery strictly after{" "}
          {displayDate(loan.recoverableAt, locale)}
        </p>
      </div>
      {mode === "recover" && recoveryQuote && (
        <dl className="remaining-quote">
          <div>
            <dt>Shares burned</dt>
            <dd>
              {displayAmount(recoveryQuote.burnShares, loan.basket.token.decimals)}{" "}
              {loan.basket.symbol}
            </dd>
          </div>
          <div>
            <dt>Shares unlocked to borrower</dt>
            <dd>
              {displayAmount(recoveryQuote.unlockedShares, loan.basket.token.decimals)}{" "}
              {loan.basket.symbol}
            </dd>
          </div>
          {recoveryQuote.assets.map((asset, index) => {
            const token = loan.assets.find((item) => item.token.address === asset)?.token;
            const amount = recoveryQuote.callerAmounts[index];
            return token && amount > 0n ? (
              <div key={asset}>
                <dt>Recovery payout to caller</dt>
                <dd>
                  {displayAmount(amount, token.decimals)} {token.symbol}
                </dd>
              </div>
            ) : null;
          })}
        </dl>
      )}
      <dl className="remaining-quote">
        <div>
          <dt>Collateral shares</dt>
          <dd>
            {displayAmount(loan.collateralShares, loan.basket.token.decimals)} {loan.basket.symbol}
          </dd>
        </div>
        <div>
          <dt>Origination fee</dt>
          <dd>{displayAmount(loan.feeShares, loan.basket.token.decimals)} shares</dd>
        </div>
      </dl>
      {!useUsdg && (
        <div className="principal-vector" aria-label="Loan principal vector">
          <div>
            <span>{mode === "extend" ? "Extension cost" : "You repay"}</span>
            <small>{mode === "extend" ? "Exact current quote" : "Exact repayment amounts"}</small>
          </div>
          <ul>
            {loan.assets.map((asset, index) => (
              <li key={asset.token.address}>
                <span>{asset.token.symbol}</span>
                {mode === "extend" && advanced ? (
                  <label>
                    <span className="sr-only">Gross {asset.token.symbol} amount</span>
                    <input
                      inputMode="decimal"
                      value={grossValues[index] ?? ""}
                      onChange={(event) => onGross(index, event.target.value)}
                    />
                  </label>
                ) : mode === "extend" && extensionQuote ? (
                  <strong>
                    {displayAmount(extensionQuote.requiredFees[index] ?? 0n, asset.token.decimals)}
                  </strong>
                ) : (
                  <strong>
                    {asset.token.metadataAvailable
                      ? displayAmount(asset.principal, asset.token.decimals)
                      : asset.principal.toString()}
                  </strong>
                )}
                {mode === "repay" && asset.repaymentAmount < asset.principal && (
                  <small>Impaired asset · no payment required</small>
                )}
                {mode === "extend" && extensionQuote && (
                  <small>
                    Required{" "}
                    {displayAmount(extensionQuote.requiredFees[index] ?? 0n, asset.token.decimals)}{" "}
                    · no refund above quote
                  </small>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!useUsdg && mode === "extend" && (
        <details className="liquidity-position-diagnostics">
          <summary>Advanced fee-on-transfer funding</summary>
          <p>
            Most users should pay the exact quote. Only increase gross inputs when a token takes a
            transfer fee.
          </p>
          <label className="protocol-checkbox">
            <input
              type="checkbox"
              checked={advanced}
              onChange={(event) => onAdvanced(event.target.checked)}
            />
            Enter gross token amounts
          </label>
          {advanced && (
            <label className="protocol-checkbox">
              <input
                type="checkbox"
                checked={excessAcknowledged}
                onChange={(event) => onExcessAcknowledged(event.target.checked)}
              />
              I understand amounts above the exact quote are not refunded.
            </label>
          )}
        </details>
      )}
    </>
  );
}
