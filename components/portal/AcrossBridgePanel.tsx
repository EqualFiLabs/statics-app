"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import {
  createPublicClient,
  custom,
  encodeFunctionData,
  formatEther,
  formatUnits,
  type Hex,
  getAddress,
  parseEventLogs,
} from "viem";

import { useSolanaAssets } from "@/hooks/useSolanaAssets";
import { getFundingNetwork } from "@/lib/funding-networks";
import { isWalletRejection } from "@/lib/dollar/transactions";
import {
  ACROSS_SOLANA_CHAIN_ID,
  acrossError,
  type AcrossTransaction,
  readAcrossDestination,
  type AcrossChain,
  type AcrossToken,
} from "@/lib/portal/across";
import {
  acknowledgeAcrossRetry,
  bridgeActivityNeedsRefresh,
  readBridgeActivity,
  type BridgeActivity,
  refreshBridgeActivity,
  subscribeBridgeActivity,
  updateBridgeActivity,
  writeBridgeActivity,
} from "@/lib/portal/bridge-activity";
import {
  EVE_LOCAL_DECIMALS,
  EVE_NAME,
  EVE_SYMBOL,
  bufferedLayerZeroFee,
  createEveSendParam,
  eveOftAbi,
  eveTokenApprovalAbi,
  getEveBridgeDeployment,
  getEveBridgeDestination,
  isEveToken,
  type EveSendParam,
} from "@/lib/portal/eve-bridge";
import { readAcrossActions } from "@/lib/portal/across-actions";
import {
  buildAcrossSolanaTransaction,
  readAcrossSolanaSignature,
} from "@/lib/portal/across-solana";
import {
  ACROSS_MAX_FEE_BPS,
  ACROSS_TRACKING_GRACE_MS,
  isWorseAcrossQuote,
  sameAcrossAddress,
  type AcrossTransferTerms,
  type AcrossV1Quote,
} from "@/lib/portal/across-v1";
import { executeProtocolTransaction } from "@/lib/protocol/transactions";
import { SOLANA_MAINNET_CHAIN } from "@/lib/solana-wallet";
import { useWalletState, walletRecoveryAction } from "@/providers/wallet-context";
import { useAppLocale } from "@/i18n/client";
import { parseLocalizedUnits } from "@/lib/i18n/amounts";

type QuotePayload = {
  identity: string;
  quote: AcrossV1Quote;
  executionToken?: string;
};

type EveQuote = Readonly<{
  sendParam: EveSendParam;
  nativeFee: bigint;
  maximumNativeFee: bigint;
  needsApproval: boolean;
}>;

async function json(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { error: text.slice(0, 500) };
  }
}

function eveToken(chainId: number): AcrossToken | null {
  const deployment = getEveBridgeDeployment(chainId);
  return deployment
    ? {
        chainId,
        address: deployment.tokenAddress,
        name: EVE_NAME,
        symbol: EVE_SYMBOL,
        decimals: EVE_LOCAL_DECIMALS,
      }
    : null;
}

export function withEveToken(tokens: readonly AcrossToken[], chainId: number): AcrossToken[] {
  const eve = eveToken(chainId);
  if (!eve || tokens.some((token) => isEveToken(chainId, token.address))) return [...tokens];
  return [...tokens, eve];
}

function selectedByAddress(tokens: readonly AcrossToken[], address: string) {
  return tokens.find((token) => sameAcrossAddress(token.address, address, token.chainId));
}

function eveBridgeError(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (/rejected|denied|declined/i.test(message)) return "The wallet request was rejected.";
  if (/insufficient funds/i.test(message)) return "There is not enough ETH to pay the bridge fee.";
  if (/SlippageExceeded|minimum bridge amount/i.test(message)) {
    return "The minimum bridge amount is 0.000001 EVE.";
  }
  if (/NotEnoughNative|InsufficientFee/i.test(message)) {
    return "The LayerZero fee changed before submission. Refresh the quote and try again.";
  }
  return cause instanceof Error ? cause.message : "The EVE bridge transaction failed.";
}

/**
 * Picks which asset the bridge should arrive as, before anyone chooses.
 *
 * Matching the sent symbol comes first, because sending ETH and receiving WETH
 * is a swap nobody asked for. Across lists both on most chains -- native under
 * the zero address, wrapped under the real one -- so "first in the list" is a
 * coin flip between them, and on Robinhood that flip lands on WETH.
 *
 * Only if nothing matches does it fall back to a dollar, and USDG by symbol as
 * well as address so the preference survives a deployment that is not pointed
 * at Robinhood.
 */
export function defaultDestinationToken(
  tokens: readonly AcrossToken[],
  sentSymbol: string | undefined
): string {
  const bySymbol = (symbol: string) =>
    tokens.find((token) => token.symbol.toUpperCase() === symbol.toUpperCase());
  const preferred =
    (sentSymbol ? bySymbol(sentSymbol) : undefined) ?? bySymbol("USDG") ?? bySymbol("USDC");
  return preferred?.address ?? tokens[0]?.address ?? "";
}

function blocksAcrossTransfer(item: BridgeActivity, terms: AcrossTransferTerms) {
  return Boolean(
    item.orderId &&
    !item.isTerminal &&
    !(item.trackingPaused && item.retryAcknowledged) &&
    item.originChainId === terms.originChainId &&
    item.destinationChainId === terms.destinationChainId &&
    item.amountRaw === terms.amount &&
    item.inputToken &&
    item.outputToken &&
    sameAcrossAddress(item.inputToken, terms.inputToken, terms.originChainId) &&
    sameAcrossAddress(item.outputToken, terms.outputToken, terms.destinationChainId)
  );
}

export function AcrossBridgePanel() {
  const t = useTranslations("portal");
  const locale = useAppLocale();
  const wallet = useWalletState();
  const solana = useSolanaAssets();
  // The Statics deployment is where most people are heading, so it opens as the
  // destination -- but it is now a default rather than the only option.
  const staticsDestination = readAcrossDestination();
  const supportedEvmChains = useMemo(
    () => new Set(wallet.fundingNetworks.map((network) => network.chainId)),
    [wallet.fundingNetworks]
  );
  const fallbackChains = useMemo<AcrossChain[]>(
    () => [
      ...wallet.fundingNetworks.map((network) => ({
        chainId: network.chainId,
        name: network.label,
      })),
      { chainId: ACROSS_SOLANA_CHAIN_ID, name: "Solana" },
    ],
    [wallet.fundingNetworks]
  );
  const [catalogChains, setChains] = useState<AcrossChain[] | null>(null);
  const chains = catalogChains ?? fallbackChains;
  const [originChainId, setOriginChainId] = useState(() =>
    wallet.fundingChainId !== staticsDestination.chainId
      ? wallet.fundingChainId
      : (wallet.fundingNetworks.find((network) => network.chainId !== staticsDestination.chainId)
          ?.chainId ?? 8_453)
  );
  const [destinationChainId, setDestinationChainId] = useState(staticsDestination.chainId);
  const [tokens, setTokens] = useState<AcrossToken[]>([]);
  const [tokenAddress, setTokenAddress] = useState("");
  const [destinationTokens, setDestinationTokens] = useState<AcrossToken[]>([]);
  const [destinationTokenAddress, setDestinationTokenAddress] = useState("");
  const [destinationTokenTouched, setDestinationTokenTouched] = useState(false);
  const [amount, setAmount] = useState("");
  const [quoted, setQuote] = useState<QuotePayload | null>(null);
  const [eveQuote, setEveQuote] = useState<EveQuote | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [preparingEve, setPreparingEve] = useState(false);
  const [approvingEve, setApprovingEve] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [originCatalogError, setOriginCatalogError] = useState(false);
  const [destinationCatalogError, setDestinationCatalogError] = useState(false);
  const [loadedOriginPair, setLoadedOriginPair] = useState("");
  const [loadedDestinationPair, setLoadedDestinationPair] = useState("");
  const executing = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const originIsSolana = originChainId === ACROSS_SOLANA_CHAIN_ID;
  const destinationIsSolana = destinationChainId === ACROSS_SOLANA_CHAIN_ID;
  const needsSolanaWallet = (originIsSolana || destinationIsSolana) && !solana.wallet;
  const chainPair = `${originChainId}:${destinationChainId}`;
  const depositor = originIsSolana ? solana.wallet?.address : wallet.address;
  // Funds land on the destination chain, so the recipient has to be an address
  // that chain can actually hold -- an EVM address is unusable on Solana.
  const recipient = destinationIsSolana ? solana.wallet?.address : wallet.address;
  const currentOriginTokens = tokens.filter((token) => token.chainId === originChainId);
  const originOptions = withEveToken(currentOriginTokens, originChainId);
  const currentDestinationTokens = destinationTokens.filter(
    (token) => token.chainId === destinationChainId
  );
  const selectedToken =
    selectedByAddress(originOptions, tokenAddress) ??
    (loadedOriginPair === chainPair ? originOptions[0] : currentOriginTokens[0]);
  const selectedDestinationToken =
    selectedByAddress(currentDestinationTokens, destinationTokenAddress) ??
    currentDestinationTokens[0];
  const selectedEve = isEveToken(originChainId, selectedToken?.address);
  const eveDestination = selectedEve
    ? getEveBridgeDestination(originChainId, destinationChainId)
    : null;
  const eveRoute = Boolean(
    selectedEve &&
    eveDestination &&
    isEveToken(destinationChainId, selectedDestinationToken?.address)
  );
  const destinationChainName =
    chains.find((chain) => chain.chainId === destinationChainId)?.name ??
    staticsDestination.chainName;
  let rawAmount = 0n;
  try {
    rawAmount = selectedToken ? parseLocalizedUnits(amount, selectedToken.decimals, locale) : 0n;
  } catch {
    rawAmount = 0n;
  }

  const terms: AcrossTransferTerms | null =
    selectedToken &&
    selectedDestinationToken &&
    rawAmount > 0n &&
    depositor &&
    recipient &&
    originChainId !== destinationChainId
      ? {
          originChainId,
          destinationChainId,
          inputToken: selectedToken.address,
          outputToken: selectedDestinationToken.address,
          amount: rawAmount.toString(),
          depositor,
          recipient,
        }
      : null;
  const recentBridgeActivity = useSyncExternalStore(
    subscribeBridgeActivity,
    () => {
      if (!depositor) return null;
      const activities = readBridgeActivity(depositor);
      return (
        (terms && activities.find((item) => blocksAcrossTransfer(item, terms))) ??
        activities[0] ??
        null
      );
    },
    () => null
  );
  const identity = JSON.stringify([terms, originIsSolana ? null : wallet.chainId]);
  const quote = quoted?.identity === identity ? quoted : null;
  const identityRef = useRef(identity);
  useEffect(() => {
    identityRef.current = identity;
    const timer = window.setTimeout(() => setReviewing(false), 0);
    return () => window.clearTimeout(timer);
  }, [identity]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/across/chains", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await json(response);
        if (!response.ok || !Array.isArray(payload) || controller.signal.aborted) return;
        const next = payload as AcrossChain[];
        for (const chainId of [8_453, 4_663]) {
          if (!getEveBridgeDeployment(chainId) || next.some((chain) => chain.chainId === chainId))
            continue;
          next.push({
            chainId,
            name: getFundingNetwork(chainId)?.label ?? `Chain ${chainId}`,
            canBeOrigin: false,
            canBeDestination: false,
          });
        }
        if (next.length) setChains(next);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const originChains = chains.filter(
    (chain) =>
      (chain.canBeOrigin !== false || getEveBridgeDeployment(chain.chainId)) &&
      (chain.chainId === ACROSS_SOLANA_CHAIN_ID || supportedEvmChains.has(chain.chainId))
  );
  const destinationChains = chains.filter(
    (chain) =>
      chain.chainId !== originChainId &&
      (selectedEve
        ? Boolean(getEveBridgeDestination(originChainId, chain.chainId))
        : chain.canBeDestination !== false)
  );
  const routeChainsAvailable =
    originChains.some((chain) => chain.chainId === originChainId) &&
    destinationChains.some((chain) => chain.chainId === destinationChainId);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      side: "origin",
      originChainId: String(originChainId),
      destinationChainId: String(destinationChainId),
    });
    void fetch(`/api/across/tokens?${params}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await json(response);
        if (controller.signal.aborted) return;
        const acrossTokens =
          response.ok && Array.isArray(payload) ? (payload as AcrossToken[]) : [];
        const next = withEveToken(acrossTokens, originChainId);
        setOriginCatalogError(!response.ok);
        setLoadedOriginPair(chainPair);
        setTokens(next);
        setTokenAddress(
          (current) =>
            selectedByAddress(next, current)?.address ??
            next.find((token) => token.symbol.toUpperCase() === "USDC")?.address ??
            next[0]?.address ??
            ""
        );
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setOriginCatalogError(true);
        setLoadedOriginPair(chainPair);
        setTokens(withEveToken([], originChainId));
      });
    return () => controller.abort();
  }, [chainPair, originChainId, destinationChainId]);

  const originTokenForDiscovery = selectedEve ? undefined : selectedToken?.address;
  const originSymbolForDiscovery = selectedToken?.symbol;
  const destinationPair = `${chainPair}:${originTokenForDiscovery ?? ""}`;
  const discoveryCurrent =
    loadedOriginPair === chainPair && loadedDestinationPair === destinationPair;
  useEffect(() => {
    const controller = new AbortController();
    const save = (acrossTokens: AcrossToken[], failed: boolean) => {
      if (controller.signal.aborted) return;
      const next =
        selectedEve && getEveBridgeDestination(originChainId, destinationChainId)
          ? withEveToken(acrossTokens, destinationChainId)
          : acrossTokens;
      setDestinationCatalogError(failed);
      setLoadedDestinationPair(destinationPair);
      setDestinationTokens(next);
      setDestinationTokenAddress((current) =>
        selectedEve
          ? (eveToken(destinationChainId)?.address ?? "")
          : destinationTokenTouched && selectedByAddress(next, current)
            ? current
            : defaultDestinationToken(next, originSymbolForDiscovery)
      );
    };
    const params = new URLSearchParams({
      side: "destination",
      originChainId: String(originChainId),
      destinationChainId: String(destinationChainId),
    });
    if (originTokenForDiscovery) params.set("originToken", originTokenForDiscovery);
    if (selectedEve) {
      const timer = window.setTimeout(() => save([], false), 0);
      return () => {
        window.clearTimeout(timer);
        controller.abort();
      };
    }
    void fetch(`/api/across/tokens?${params}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await json(response);
        save(response.ok && Array.isArray(payload) ? (payload as AcrossToken[]) : [], !response.ok);
      })
      .catch(() => save([], true));
    return () => controller.abort();
  }, [
    destinationChainId,
    destinationPair,
    originChainId,
    originTokenForDiscovery,
    originSymbolForDiscovery,
    selectedEve,
    destinationTokenTouched,
  ]);

  const evmWalletAddress = wallet.address?.toLowerCase();
  const solanaWalletAddress = solana.wallet?.address;
  useEffect(() => {
    if (!evmWalletAddress && !solanaWalletAddress) return;
    const refresh = () => {
      const latest = depositor ? readBridgeActivity(depositor)[0] : undefined;
      for (const activity of readBridgeActivity()) {
        const connected =
          activity.originChainId === ACROSS_SOLANA_CHAIN_ID
            ? activity.wallet === solanaWalletAddress
            : activity.wallet.toLowerCase() === evmWalletAddress;
        if (
          (activity.orderId ? connected : activity.id === latest?.id) &&
          bridgeActivityNeedsRefresh(activity)
        ) {
          void refreshBridgeActivity(activity);
        }
      }
    };
    refresh();
    const interval = window.setInterval(refresh, 10_000);
    return () => window.clearInterval(interval);
  }, [depositor, evmWalletAddress, solanaWalletAddress]);

  const requestQuote = async (signal?: AbortSignal) => {
    if (!terms) throw new Error("Bridge quote inputs are incomplete.");
    const response = await fetch("/api/across/quote", {
      method: "POST",
      signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(terms),
    });
    const payload = (await json(response)) as Omit<QuotePayload, "identity">;
    if (!response.ok || !payload.quote) {
      throw new Error(acrossError(payload, "No Across route is available."));
    }
    if (
      payload.quote.originToken.decimals !== selectedToken?.decimals ||
      payload.quote.destinationToken.decimals !== selectedDestinationToken?.decimals
    )
      throw new Error(t("bridgeInputsChanged"));
    return { ...payload, identity };
  };

  const requestEveQuote = async (): Promise<EveQuote> => {
    if (!wallet.address || !recipient || !eveRoute || rawAmount <= 0n) {
      throw new Error("EVE bridge quote inputs are incomplete.");
    }
    const origin = getEveBridgeDeployment(originChainId);
    const network = getFundingNetwork(originChainId);
    const provider = await wallet.getEthereumProvider();
    if (!origin || !network || !provider) {
      throw new Error("The selected EVE origin wallet is unavailable.");
    }
    const account = getAddress(wallet.address);
    const publicClient = createPublicClient({ chain: network.chain, transport: custom(provider) });
    const initialParam = createEveSendParam(
      originChainId,
      destinationChainId,
      getAddress(recipient),
      rawAmount
    );
    const [, , oftReceipt] = await publicClient.readContract({
      address: origin.bridgeAddress,
      abi: eveOftAbi,
      functionName: "quoteOFT",
      args: [initialParam],
    });
    const sendParam = {
      ...initialParam,
      amountLD: oftReceipt.amountSentLD,
      minAmountLD: oftReceipt.amountReceivedLD,
    };
    const [feeQuote, allowance] = await Promise.all([
      publicClient.readContract({
        address: origin.bridgeAddress,
        abi: eveOftAbi,
        functionName: "quoteSend",
        args: [sendParam, false],
      }),
      origin.approvalRequired
        ? publicClient.readContract({
            address: origin.tokenAddress,
            abi: eveTokenApprovalAbi,
            functionName: "allowance",
            args: [account, origin.bridgeAddress],
          })
        : Promise.resolve(sendParam.amountLD),
    ]);
    return {
      sendParam,
      nativeFee: feeQuote.nativeFee,
      maximumNativeFee: bufferedLayerZeroFee(feeQuote.nativeFee),
      needsApproval: allowance < sendParam.amountLD,
    };
  };

  useEffect(() => {
    if (
      !terms ||
      (!eveRoute && (!routeChainsAvailable || !discoveryCurrent || selectedEve)) ||
      (!originIsSolana && !wallet.fundingWalletOnSelectedChain)
    ) {
      const timeout = window.setTimeout(() => {
        setQuote(null);
        setEveQuote(null);
      }, 0);
      return () => window.clearTimeout(timeout);
    }
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setLoadingQuote(true);
      setError(null);
      void (eveRoute ? requestEveQuote() : requestQuote(controller.signal))
        .then((result) => {
          if (!active) return;
          if (eveRoute) {
            setEveQuote(result as EveQuote);
            setQuote(null);
          } else {
            setQuote(result as QuotePayload);
            setEveQuote(null);
          }
        })
        .catch((cause) => {
          if (active)
            setError(eveRoute ? eveBridgeError(cause) : acrossError(cause, "No Across route."));
        })
        .finally(() => {
          if (active) setLoadingQuote(false);
        });
    }, 400);
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
    // Quote dependencies are represented by the primitive route inputs below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    identity,
    originIsSolana,
    eveRoute,
    discoveryCurrent,
    selectedEve,
    routeChainsAvailable,
    wallet.fundingWalletOnSelectedChain,
  ]);

  const acrossQuote = quote?.quote;
  const output = eveQuote
    ? `${formatUnits(eveQuote.sendParam.minAmountLD, EVE_LOCAL_DECIMALS)} ${EVE_SYMBOL}`
    : acrossQuote
      ? `${formatUnits(BigInt(acrossQuote.outputAmount), acrossQuote.destinationToken.decimals)} ${acrossQuote.destinationToken.symbol}`
      : "--";
  const fee = eveQuote
    ? `${formatEther(eveQuote.nativeFee)} ETH`
    : acrossQuote && acrossQuote.feeAmount !== null
      ? `${formatUnits(BigInt(acrossQuote.feeAmount), acrossQuote.destinationToken.decimals)} ${acrossQuote.destinationToken.symbol}`
      : "--";

  const sendEvmTransaction = async (
    transaction: AcrossTransaction,
    kind: "approve-bridge" | "bridge",
    label: string,
    onSigning: () => void,
    onSubmitted?: (hash: Hex) => void
  ) => {
    if (!wallet.address || !selectedToken) throw new Error("Connect an EVM wallet first.");
    const network = getFundingNetwork(originChainId);
    const provider = await wallet.getEthereumProvider();
    if (!network || !provider) throw new Error("The selected origin wallet is unavailable.");
    const account = getAddress(wallet.address);
    const publicClient = createPublicClient({
      chain: network.chain,
      transport: custom(provider),
    });
    return executeProtocolTransaction({
      publicClient,
      wallet: account,
      chainId: originChainId,
      kind,
      label,
      amount: `${amount} ${selectedToken.symbol}`,
      to: transaction.to,
      data: transaction.data,
      value: transaction.value,
      sendTransaction: wallet.sendEvmTransaction,
      onSigning,
      onSubmitted,
      describeError: (cause) =>
        cause instanceof Error ? cause.message : "The bridge transaction failed.",
    });
  };

  const executeEve = async () => {
    if (
      !wallet.address ||
      !selectedToken ||
      !eveRoute ||
      preparingEve ||
      approvingEve ||
      submitting
    ) {
      return;
    }
    setPreparingEve(true);
    const origin = getEveBridgeDeployment(originChainId);
    const network = getFundingNetwork(originChainId);
    const provider = await wallet.getEthereumProvider();
    if (!origin || !network || !provider) {
      setError("The selected EVE origin wallet is unavailable.");
      setPreparingEve(false);
      return;
    }
    const account = getAddress(wallet.address);
    const publicClient = createPublicClient({ chain: network.chain, transport: custom(provider) });
    setError(null);
    try {
      const fresh = await requestEveQuote();
      const displayAmount = formatUnits(fresh.sendParam.amountLD, EVE_LOCAL_DECIMALS);
      if (fresh.needsApproval) {
        setPreparingEve(false);
        setApprovingEve(true);
        const approvalData = encodeFunctionData({
          abi: eveTokenApprovalAbi,
          functionName: "approve",
          args: [origin.bridgeAddress, fresh.sendParam.amountLD],
        });
        await executeProtocolTransaction({
          publicClient,
          wallet: account,
          chainId: originChainId,
          kind: "approve-bridge",
          label: `Approve ${EVE_SYMBOL} bridge`,
          amount: `${displayAmount} ${EVE_SYMBOL}`,
          to: origin.tokenAddress,
          data: approvalData,
          sendTransaction: wallet.sendEvmTransaction,
          describeError: eveBridgeError,
          verifyConfirmation: async () => {
            const allowance = await publicClient.readContract({
              address: origin.tokenAddress,
              abi: eveTokenApprovalAbi,
              functionName: "allowance",
              args: [account, origin.bridgeAddress],
            });
            if (allowance < fresh.sendParam.amountLD) {
              throw new Error("The confirmed EVE approval is not visible yet.");
            }
          },
        });
        setEveQuote(await requestEveQuote());
        return;
      }

      setPreparingEve(false);
      setSubmitting(true);
      const activityId = crypto.randomUUID();
      const sendData = encodeFunctionData({
        abi: eveOftAbi,
        functionName: "send",
        args: [fresh.sendParam, { nativeFee: fresh.maximumNativeFee, lzTokenFee: 0n }, account],
      });
      await executeProtocolTransaction({
        publicClient,
        wallet: account,
        chainId: originChainId,
        kind: "bridge",
        label: `Bridge ${EVE_SYMBOL} to ${destinationChainName}`,
        amount: `${displayAmount} ${EVE_SYMBOL}`,
        to: origin.bridgeAddress,
        data: sendData,
        value: fresh.maximumNativeFee,
        presentation: {
          action: `Bridge ${EVE_SYMBOL} to ${destinationChainName}`,
          description: `Bridge ${displayAmount} ${EVE_SYMBOL} through the configured LayerZero OFT pathway. Maximum LayerZero fee: ${formatEther(fresh.maximumNativeFee)} ETH; unused fee is refunded to this wallet.`,
          buttonText: `Bridge ${EVE_SYMBOL}`,
          contractName: origin.approvalRequired ? "EVE OFT Adapter" : "EVE OFT",
        },
        sendTransaction: wallet.sendEvmTransaction,
        describeError: eveBridgeError,
        onSubmitted: (hash) =>
          writeBridgeActivity({
            id: activityId,
            provider: "layerzero",
            wallet: account,
            recipient: account,
            originChainId,
            destinationChainId,
            inputSymbol: EVE_SYMBOL,
            outputSymbol: EVE_SYMBOL,
            amount: displayAmount,
            amountRaw: fresh.sendParam.minAmountLD.toString(),
            depositTxnRef: hash,
            status: "submitted",
            createdAt: Date.now(),
          }),
        verifyConfirmation: async (receipt) => {
          const sent = parseEventLogs({
            abi: eveOftAbi,
            eventName: "OFTSent",
            logs: receipt.logs,
            strict: true,
          }).find(
            (event) =>
              event.address.toLowerCase() === origin.bridgeAddress.toLowerCase() &&
              event.args.dstEid === fresh.sendParam.dstEid &&
              getAddress(event.args.fromAddress) === account &&
              event.args.amountSentLD === fresh.sendParam.amountLD &&
              event.args.amountReceivedLD === fresh.sendParam.minAmountLD
          );
          if (!sent) throw new Error("The confirmed transaction emitted no matching EVE send.");
          updateBridgeActivity(activityId, {
            depositTxnRef: receipt.transactionHash,
            guid: sent.args.guid,
            status: "pending",
          });
        },
      });
      const activity = readBridgeActivity(account).find((item) => item.id === activityId);
      if (activity) void refreshBridgeActivity(activity);
      setAmount("");
      setEveQuote(null);
      setReviewing(false);
    } catch (cause) {
      setError(eveBridgeError(cause));
    } finally {
      setPreparingEve(false);
      setApprovingEve(false);
      setSubmitting(false);
    }
  };

  const execute = async () => {
    if (eveRoute) return executeEve();
    if (!quote || !terms || submitting || executing.current) return;
    executing.current = true;
    setSubmitting(true);
    setError(null);

    let activity: BridgeActivity | undefined;
    const assertCurrent = () => {
      if (identityRef.current !== identity) throw new Error(t("bridgeInputsChanged"));
    };
    const assertNoPendingTransfer = () => {
      const pending = readBridgeActivity(terms.depositor).find((item) =>
        blocksAcrossTransfer(item, terms)
      );
      if (pending) {
        void refreshBridgeActivity(pending);
        throw new Error(t("bridgeAlreadySubmitted"));
      }
    };
    const send = async () => {
      assertNoPendingTransfer();
      const orderWasUsed = readBridgeActivity(terms.depositor).some(
        (item) => item.orderId === quote.quote.orderId
      );
      const fresh =
        !orderWasUsed && quote.quote.expiresAt - Date.now() > 15_000 ? quote : await requestQuote();
      assertCurrent();
      if (fresh !== quote && isWorseAcrossQuote(quote.quote, fresh.quote)) {
        setQuote(fresh);
        setError(t("bridgeQuoteChanged"));
        return;
      }
      const { quote: priced, executionToken } = fresh;
      if (readBridgeActivity(terms.depositor).some((item) => item.orderId === priced.orderId)) {
        throw new Error(t("bridgeAlreadySubmitted"));
      }
      const plan = readAcrossActions(priced.nextActions, terms);
      const assertSignable = () => {
        assertCurrent();
        if (
          Date.now() >= priced.expiresAt ||
          (plan.kind === "solana" && Date.now() >= plan.expiresAt)
        ) {
          throw new Error(t("bridgeQuoteExpired"));
        }
      };
      const recordOrder = (depositTxnRef = "") => {
        assertSignable();
        assertNoPendingTransfer();
        activity = {
          id: priced.orderId,
          orderId: priced.orderId,
          provider: "across",
          wallet: terms.depositor,
          recipient: terms.recipient,
          originChainId: terms.originChainId,
          destinationChainId: terms.destinationChainId,
          inputToken: terms.inputToken,
          outputToken: terms.outputToken,
          inputSymbol: priced.originToken.symbol,
          outputSymbol: priced.destinationToken.symbol,
          amount,
          amountRaw: terms.amount,
          depositTxnRef,
          status: "submitted",
          createdAt: Date.now(),
          lookupUntil: priced.originValidUntil + ACROSS_TRACKING_GRACE_MS,
          ...(executionToken ? { solanaExecutionToken: executionToken } : {}),
        };
        writeBridgeActivity(activity);
      };
      const recordReference = (hash: string) => {
        if (activity) {
          activity = { ...activity, depositTxnRef: hash };
          updateBridgeActivity(activity.id, { depositTxnRef: hash });
        }
      };

      if (plan.kind === "solana") {
        if (!solana.wallet || !executionToken) throw new Error(t("bridgeSolanaUnavailable"));
        const blockhash = await solana.connection.getLatestBlockhash("confirmed");
        const transaction = buildAcrossSolanaTransaction(plan, blockhash.blockhash);
        const simulation = await solana.connection.simulateTransaction(transaction, {
          sigVerify: false,
          commitment: "confirmed",
        });
        if (simulation.value.err) throw new Error(t("bridgeSolanaSimulationFailed"));
        assertSignable();
        const { signedTransaction } = await solana.runtime.signTransaction({
          wallet: solana.wallet,
          chain: SOLANA_MAINNET_CHAIN,
          transaction: transaction.serialize(),
        });
        const signature = readAcrossSolanaSignature(transaction, signedTransaction);
        recordOrder(signature);
        const sent = await solana.connection.sendRawTransaction(signedTransaction, {
          skipPreflight: false,
        });
        if (sent !== signature) throw new Error(t("bridgeUnexpectedSignature"));
        const confirmation = await solana.connection.confirmTransaction(
          { ...blockhash, signature },
          "confirmed"
        );
        if (confirmation.value.err) {
          updateBridgeActivity(priced.orderId, {
            status: "failed",
            isTerminal: true,
            solanaExecutionToken: undefined,
          });
          throw new Error(t("bridgeOriginReverted"));
        }
        void solana.refresh();
      } else {
        for (const approval of plan.approvals) {
          assertSignable();
          await sendEvmTransaction(
            approval,
            "approve-bridge",
            `Approve ${priced.originToken.symbol} bridge`,
            assertSignable
          );
        }
        assertSignable();
        const hash = await sendEvmTransaction(
          plan.deposit,
          "bridge",
          `Bridge ${priced.originToken.symbol} to ${destinationChainName}`,
          () => recordOrder(),
          recordReference
        );
        recordReference(hash);
      }
      if (activity) void refreshBridgeActivity(activity);
      setAmount("");
      setQuote(null);
      setReviewing(false);
    };
    try {
      if (navigator.locks) {
        const lock = `statics:across:${terms.originChainId}:${originIsSolana ? terms.depositor : terms.depositor.toLowerCase()}`;
        await navigator.locks.request(lock, { ifAvailable: true }, async (held) => {
          if (!held) throw new Error(t("bridgeAlreadySubmitted"));
          await send();
        });
      } else {
        await send();
      }
    } catch (cause) {
      if (activity) {
        const current = readBridgeActivity(terms.depositor).find(
          (item) => item.id === activity?.id
        );
        if (current && !current.isTerminal) {
          const rejected = !current.depositTxnRef && isWalletRejection(cause);
          const reverted =
            current.depositTxnRef &&
            cause instanceof Error &&
            cause.message === "The transaction reverted onchain.";
          const replaced =
            current.depositTxnRef &&
            cause instanceof Error &&
            (cause.message === "The submitted transaction was cancelled in the wallet." ||
              cause.message ===
                "The submitted transaction was replaced by a different wallet transaction.");
          if (rejected || reverted || replaced) {
            updateBridgeActivity(current.id, {
              status: "failed",
              isTerminal: true,
              error: reverted ? t("bridgeOriginReverted") : replaced ? cause.message : undefined,
            });
          } else {
            updateBridgeActivity(current.id, {
              status: "attention",
              error: t("bridgeSubmissionUncertain"),
            });
            void refreshBridgeActivity(current);
          }
        }
        setReviewing(false);
      }
      setError(cause instanceof Error ? cause.message : "Bridge failed.");
    } finally {
      executing.current = false;
      setSubmitting(false);
    }
  };

  const walletRecovery = walletRecoveryAction(wallet.status);
  const primary = () => {
    if (walletRecovery === "login") return wallet.login();
    if (walletRecovery === "create-wallet") return void wallet.createWallet();
    if (wallet.status !== "ready") return;
    if (needsSolanaWallet) return void solana.runtime.createWallet();
    if (!originIsSolana && wallet.fundingChainId !== originChainId) {
      return void wallet.selectFundingNetwork(originChainId);
    }
    if (!originIsSolana && !wallet.fundingWalletOnSelectedChain) {
      return void wallet.selectFundingNetwork(originChainId);
    }
    if (quote?.quote || eveQuote) setReviewing(true);
  };
  const primaryLabel =
    walletRecovery === "login"
      ? t("connectWallet")
      : walletRecovery === "create-wallet"
        ? t("createEmbeddedWallet")
        : needsSolanaWallet
          ? t("createSolanaWallet")
          : !originIsSolana &&
              (wallet.fundingChainId !== originChainId || !wallet.fundingWalletOnSelectedChain)
            ? t("switchTo", {
                network:
                  chains.find((chain) => chain.chainId === originChainId)?.name ?? t("origin"),
              })
            : loadingQuote
              ? t("findingRoute")
              : t("reviewBridge");
  const actionReady = Boolean(
    selectedToken &&
    selectedDestinationToken &&
    rawAmount > 0n &&
    (eveRoute ? eveQuote : discoveryCurrent && routeChainsAvailable && quote?.quote) &&
    depositor &&
    recipient
  );

  const activeReview = reviewing && Boolean(quote || (eveRoute && eveQuote));

  return (
    <div className="portal-panel" role="tabpanel">
      <div className="portal-bridge-networks">
        <label className="portal-field">
          <span>{t("from")}</span>
          <select
            value={originChainId}
            disabled={submitting}
            onChange={(event) => {
              const next = Number(event.target.value);
              setOriginChainId(next);
              setDestinationTokenTouched(false);
              setQuote(null);
              setEveQuote(null);
              setReviewing(false);
              setError(null);
              if (next !== ACROSS_SOLANA_CHAIN_ID && supportedEvmChains.has(next)) {
                void wallet.selectFundingNetwork(next);
              }
            }}
          >
            {!originChains.some((chain) => chain.chainId === originChainId) && (
              <option value={originChainId} disabled>
                {getFundingNetwork(originChainId)?.label ?? t("origin")}
              </option>
            )}
            {originChains
              .filter((chain) => chain.chainId !== destinationChainId)
              .map((chain) => (
                <option key={chain.chainId} value={chain.chainId}>
                  {chain.name}
                </option>
              ))}
          </select>
        </label>
        <label className="portal-field">
          <span>{t("to")}</span>
          <select
            value={destinationChainId}
            disabled={Boolean(eveDestination) || submitting}
            onChange={(event) => {
              setDestinationChainId(Number(event.target.value));
              setDestinationTokenTouched(false);
              setQuote(null);
              setEveQuote(null);
              setReviewing(false);
              setError(null);
            }}
          >
            {!destinationChains.some((chain) => chain.chainId === destinationChainId) && (
              <option value={destinationChainId} disabled>
                {destinationChainName}
              </option>
            )}
            {destinationChains.map((chain) => (
              <option key={chain.chainId} value={chain.chainId}>
                {chain.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="portal-field portal-asset-field">
        <div className="portal-asset-field-head">
          <span>{t("youSend")}</span>
          {selectedEve && <span>{t("layerZeroOft")}</span>}
        </div>
        <div>
          <input
            inputMode="decimal"
            value={amount}
            disabled={submitting}
            aria-label={t("youSendAmount")}
            placeholder="0.00"
            onChange={(event) => {
              setAmount(event.target.value);
              setQuote(null);
              setEveQuote(null);
              setReviewing(false);
              setError(null);
            }}
          />
          <select
            aria-label={t("bridgeAsset")}
            value={selectedToken?.address ?? ""}
            disabled={submitting}
            onChange={(event) => {
              const nextAddress = event.target.value;
              setTokenAddress(nextAddress);
              setQuote(null);
              setEveQuote(null);
              setReviewing(false);
              setError(null);
              if (isEveToken(originChainId, nextAddress)) {
                const destination = getEveBridgeDestination(originChainId);
                if (destination) {
                  setDestinationChainId(destination.chainId);
                  setDestinationTokenAddress(destination.tokenAddress);
                  setDestinationTokenTouched(false);
                }
              }
            }}
          >
            {!selectedToken && (
              <option value="" disabled>
                {t("selectAsset")}
              </option>
            )}
            {originOptions.map((token) => (
              <option key={token.address} value={token.address}>
                {token.symbol}
              </option>
            ))}
          </select>
        </div>
        <small>
          {eveQuote && rawAmount > eveQuote.sendParam.amountLD
            ? t("eveDustRetained", {
                amount: formatUnits(rawAmount - eveQuote.sendParam.amountLD, EVE_LOCAL_DECIMALS),
              })
            : selectedEve
              ? t("eveMinimum")
              : "--"}
        </small>
      </div>

      <label className="portal-field">
        <span>{t("youReceiveOn", { network: destinationChainName })}</span>
        <select
          aria-label={t("destinationAsset")}
          value={selectedDestinationToken?.address ?? ""}
          disabled={selectedEve || submitting}
          onChange={(event) => {
            setDestinationTokenAddress(event.target.value);
            setDestinationTokenTouched(true);
            setQuote(null);
            setEveQuote(null);
            setReviewing(false);
            setError(null);
          }}
        >
          {currentDestinationTokens.map((token) => (
            <option key={token.address} value={token.address}>
              {token.symbol}
            </option>
          ))}
        </select>
      </label>

      <dl className="portal-quote-grid">
        <div>
          <dt>{t("expectedOn", { network: destinationChainName })}</dt>
          <dd>{output}</dd>
        </div>
        <div>
          <dt>{t("bridgeFee")}</dt>
          <dd>{fee}</dd>
        </div>
        <div>
          <dt>{selectedEve ? t("route") : t("estimatedTime")}</dt>
          <dd>
            {selectedEve
              ? t("layerZeroOft")
              : acrossQuote?.expectedFillTimeMs != null
                ? `${Math.ceil(acrossQuote.expectedFillTimeMs / 1000)}s`
                : "--"}
          </dd>
        </div>
      </dl>

      {!eveRoute && (!routeChainsAvailable || originCatalogError || destinationCatalogError) && (
        <p className="portal-error" role="alert">
          {t(routeChainsAvailable ? "bridgeCatalogUnavailable" : "bridgeRouteUnavailable")}
        </p>
      )}
      {activeReview && (
        <div className="portal-review">
          <div>
            <span>
              {amount} {selectedToken?.symbol}
            </span>
            <strong>→</strong>
            <span>{output}</span>
          </div>
          {acrossQuote && (
            <section className="portal-review-route">
              <span>
                {t("minimumReceived")}:{" "}
                {formatUnits(
                  BigInt(acrossQuote.minimumAmount),
                  acrossQuote.destinationToken.decimals
                )}{" "}
                {acrossQuote.destinationToken.symbol}
              </span>
              <small>{t("bridgeFeeCap", { percent: ACROSS_MAX_FEE_BPS / 100 })}</small>
              {acrossQuote.refunds.map(({ token, chainName, address }) => (
                <small key={`${token.chainId}:${token.address}:${address}`} title={address}>
                  {t("bridgeRefundOption", {
                    token: token.symbol,
                    chain: chainName,
                    address: `${address.slice(0, 6)}…${address.slice(-4)}`,
                  })}
                </small>
              ))}
              {!acrossQuote.refunds.length && <small>{t("bridgeNoRefund")}</small>}
            </section>
          )}
          {eveQuote && (
            <small>
              {t("maximumLayerZeroFee", {
                fee: formatEther(eveQuote.maximumNativeFee),
              })}
            </small>
          )}
        </div>
      )}
      {recentBridgeActivity && (
        <div className="portal-bridge-status">
          <span>
            {t("latestBridge")}
            {recentBridgeActivity.orderId && (
              <>
                <br />
                <small title={recentBridgeActivity.orderId}>
                  {t("bridgeOrderId")}: {recentBridgeActivity.orderId.slice(0, 10)}…
                  {recentBridgeActivity.orderId.slice(-8)}
                </small>
              </>
            )}
          </span>
          <strong>{recentBridgeActivity.status}</strong>
          <button type="button" onClick={() => void refreshBridgeActivity(recentBridgeActivity)}>
            {t("refresh")}
          </button>
          {recentBridgeActivity.error && <small>{recentBridgeActivity.error}</small>}
        </div>
      )}
      {recentBridgeActivity?.trackingPaused &&
        !recentBridgeActivity.isTerminal &&
        !recentBridgeActivity.retryAcknowledged && (
          <div className="portal-review-route">
            <small>{t("bridgeRetryCheck")}</small>
            <button
              type="button"
              className="portal-primary-action"
              disabled={submitting}
              onClick={() => void acknowledgeAcrossRetry(recentBridgeActivity)}
            >
              {t("bridgeAllowRetry")}
            </button>
          </div>
        )}
      {error && (
        <p className="portal-error" role="alert">
          {error}
        </p>
      )}
      {activeReview ? (
        <button
          className="portal-primary-action"
          type="button"
          disabled={preparingEve || submitting || approvingEve}
          onClick={() => void execute()}
        >
          {preparingEve
            ? t("preparing")
            : approvingEve
              ? t("approvingEve")
              : eveQuote?.needsApproval
                ? t("approveEve")
                : submitting
                  ? t("bridging")
                  : t("confirmBridge")}
        </button>
      ) : (
        <button
          className="portal-primary-action"
          type="button"
          disabled={
            wallet.status === "unconfigured" ||
            wallet.status === "loading" ||
            submitting ||
            preparingEve ||
            approvingEve ||
            loadingQuote ||
            (wallet.status === "ready" &&
              !(
                needsSolanaWallet ||
                (!originIsSolana &&
                  (wallet.fundingChainId !== originChainId ||
                    !wallet.fundingWalletOnSelectedChain)) ||
                actionReady
              ))
          }
          onClick={primary}
        >
          {primaryLabel}
        </button>
      )}
    </div>
  );
}
