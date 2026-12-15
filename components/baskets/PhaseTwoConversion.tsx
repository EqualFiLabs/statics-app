"use client";

import { useLayoutEffect, useRef, useState } from "react";
import {
  InsufficientBasketConversionSharesError,
  quoteBasketConversion,
  staticsBasketWalletBalanceAbi,
  type BasketConversionQuote,
} from "@statics-protocol/sdk/basket-conversion";
import { encodeFunctionData, erc20Abi, formatUnits, getAddress, parseUnits } from "viem";
import { usePublicClient } from "wagmi";

import { describeBasketError, loadTokenMetadata, type TokenMetadata } from "@/lib/baskets/baskets";
import {
  phaseTwoBasketAbi,
  phaseTwoExitAbi,
  reviewPhaseTwoMarket,
  verifyPhaseTwo,
  verifyPhaseTwoExit,
  type PhaseTwoManifest,
  type PhaseTwoMarket,
} from "@/lib/baskets/phase-two";
import { executeProtocolTransaction } from "@/lib/protocol/transactions";
import { useDeployment } from "@/providers/deployment-context";
import { BasketListPage } from "@/components/baskets/BasketListPage";
import { UnconfiguredSurface } from "@/components/common/EmptyState";
import { useWalletState } from "@/providers/wallet-context";

type ConversionReview = {
  quote: BasketConversionQuote;
  allowance: bigint;
  quoteDecimals: number;
  tokens: readonly TokenMetadata[];
};

function formatAssetAmount(amount: bigint, token: TokenMetadata) {
  return token.metadataAvailable
    ? `${formatUnits(amount, token.decimals)} ${token.symbol}`
    : `${amount.toString()} base units of ${token.symbol}`;
}

function matchesAssets(actual: readonly string[], expected: readonly string[]) {
  return (
    actual.length === expected.length &&
    actual.every((asset, index) => asset.toLowerCase() === expected[index].toLowerCase())
  );
}

export function PhaseTwoConversion() {
  const { active } = useDeployment();
  const wallet = useWalletState();
  const manifest = active.phaseTwo;
  if (!manifest?.markets.length) return <BasketListPage />;
  if (wallet.status === "unconfigured") return <UnconfiguredSurface subject="Basket conversion" />;
  return (
    <section className="basket-catalog" aria-label="Basket conversion">
      <h2>Basket conversion</h2>
      {manifest.markets.map((market) => (
        <ConversionMarket
          key={JSON.stringify([
            manifest.protocolCommit,
            manifest.chainId,
            market.poolId,
            wallet.address,
            wallet.chainId,
            wallet.isTargetChain,
          ])}
          manifest={manifest}
          market={market}
        />
      ))}
    </section>
  );
}

function ConversionMarket({
  manifest,
  market,
}: {
  manifest: PhaseTwoManifest;
  market: PhaseTwoMarket;
}) {
  const wallet = useWalletState();
  const client = usePublicClient({ chainId: manifest.chainId });
  const [mode, setMode] = useState<"buy" | "sell">("buy");
  const [execution, setExecution] = useState<"zap" | "router">("zap");
  const [amount, setAmount] = useState("");
  const [review, setReview] = useState<ConversionReview | null>(null);
  const [exit, setExit] = useState<{
    shares: bigint;
    impaired: boolean;
    amounts: readonly bigint[];
    tokens: readonly TokenMetadata[];
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const currentView = useRef(false);
  const onTargetChain = wallet.isTargetChain && wallet.chainId === manifest.chainId;

  useLayoutEffect(() => {
    currentView.current = true;
    return () => {
      currentView.current = false;
    };
  }, []);

  const reset = () => {
    setReview(null);
    setExit(null);
    setMessage("");
  };
  const run = async (action: "quote" | "approve" | "trade" | "review-exit" | "exit") => {
    if (!wallet.address) {
      wallet.connectWallet();
      return;
    }
    if (!onTargetChain) {
      await wallet.switchNetwork();
      return;
    }
    if (!client || pending) return;
    setPending(true);
    if (action === "quote" || action === "review-exit") reset();
    else setMessage("");
    try {
      const payer = getAddress(wallet.address);
      if (!/^\d*(\.\d{0,18})?$/.test(amount))
        throw new Error("Enter a basket amount with up to 18 decimal places.");
      const shares = parseUnits(amount, 18);
      if (shares <= 0n) throw new Error("Enter a positive basket amount.");
      const common = {
        publicClient: client,
        wallet: payer,
        chainId: manifest.chainId,
        amount: `${formatUnits(shares, 18)} ${market.symbol}`,
        sendTransaction: (request: Parameters<typeof wallet.sendEvmTransaction>[0]) => {
          if (!currentView.current)
            throw new Error("Review the transaction again for this wallet and network.");
          return wallet.sendEvmTransaction(request);
        },
        describeError: (error: unknown) => {
          const message = describeBasketError(error);
          return message.endsWith("(InsufficientSpendableBalance)")
            ? message
            : "The transaction could not execute at the reviewed terms.";
        },
      };
      const tokensAt = (blockNumber: bigint) =>
        Promise.all(
          market.assets.map((asset) => loadTokenMetadata(client, asset, undefined, blockNumber))
        );
      const requireSpendable = async (token: `0x${string}`, blockNumber?: bigint) => {
        const spendable = await client.readContract({
          address: token,
          abi: staticsBasketWalletBalanceAbi,
          functionName: "spendableBalanceOf",
          args: [payer],
          blockNumber,
        });
        if (spendable < shares)
          throw new Error(`You have ${formatUnits(spendable, 18)} spendable ${market.symbol}.`);
      };

      if (action === "quote") {
        const reviewed = reviewPhaseTwoMarket(manifest, market, mode);
        const quote = await quoteBasketConversion(client, {
          ...reviewed,
          diamond: manifest.diamond.address,
          quoter: manifest.quoter.address,
          payer,
          mode,
          shares,
          slippageBps: 50n,
          execution: { kind: execution },
        });
        await verifyPhaseTwo(client, manifest, quote.blockNumber);
        const target = manifest[execution].address;
        const spender =
          mode === "sell" && execution === "router" ? manifest.diamond.address : target;
        if (
          getAddress(quote.transaction.to) !== getAddress(target) ||
          getAddress(quote.approval.spender) !== getAddress(spender) ||
          !matchesAssets(
            quote.constituents.map((item) => item.asset),
            market.assets
          )
        ) {
          throw new Error("The conversion market differs from the reviewed release.");
        }
        const [quoteDecimals, tokens] = await Promise.all([
          client.readContract({
            address: manifest.quote.address,
            abi: erc20Abi,
            functionName: "decimals",
            blockNumber: quote.blockNumber,
          }),
          tokensAt(quote.blockNumber),
        ]);
        setReview({ quote, allowance: quote.approval.allowance, quoteDecimals, tokens });
        return;
      }

      if (action === "review-exit" || action === "exit") {
        const basketId = BigInt(market.basketId);
        const blockNumber = await verifyPhaseTwoExit(client, manifest);
        const basket = await client.readContract({
          address: manifest.diamond.address,
          abi: phaseTwoBasketAbi,
          functionName: "basket",
          args: [basketId],
          blockNumber,
        });
        if (!matchesAssets(basket.assets, market.assets))
          throw new Error("The basket constituents differ from the reviewed release.");
        await requireSpendable(basket.token, blockNumber);
        const impaired = (
          await Promise.all(
            market.assets.map((asset) =>
              client.readContract({
                address: manifest.diamond.address,
                abi: phaseTwoExitAbi,
                functionName: "isBasketAssetImpaired",
                args: [basketId, asset],
                blockNumber,
              })
            )
          )
        ).some(Boolean);
        if (action === "review-exit") {
          const [amounts, tokens] = await Promise.all([
            client.readContract({
              address: manifest.diamond.address,
              abi: phaseTwoExitAbi,
              functionName: impaired ? "quoteRedeemImpaired" : "quoteRedeem",
              args: [basketId, shares],
              blockNumber,
            }),
            tokensAt(blockNumber),
          ]);
          setExit({ shares, impaired, amounts, tokens });
          return;
        }
        if (!exit || exit.shares !== shares || exit.impaired !== impaired) {
          setExit(null);
          throw new Error("Review the current redemption again.");
        }
        await executeProtocolTransaction({
          ...common,
          kind: "redeem-basket",
          label: impaired ? "Redeem healthy assets" : "Redeem constituents",
          to: manifest.diamond.address,
          data: encodeFunctionData({
            abi: phaseTwoExitAbi,
            functionName: impaired ? "redeemImpaired" : "redeem",
            args: [basketId, shares, payer, exit.amounts],
          }),
        });
        reset();
        setMessage("Redemption confirmed.");
        return;
      }

      if (
        !review ||
        review.quote.payer !== payer ||
        review.quote.shares !== shares ||
        review.quote.mode !== mode
      ) {
        reset();
        throw new Error("Review a new quote for this wallet and amount.");
      }
      const { quote } = review;
      const block = await client.getBlock({ blockTag: "latest" });
      await verifyPhaseTwo(client, manifest, block.number);
      if (block.timestamp >= quote.request.deadline) {
        reset();
        throw new Error("The quote expired. Request a new quote.");
      }
      const { token, spender, requiredAllowance } = quote.approval;
      const readAllowance = (blockNumber: bigint) =>
        client.readContract({
          address: token,
          abi: erc20Abi,
          functionName: "allowance",
          args: [payer, spender],
          blockNumber,
        });
      const allowance = await readAllowance(block.number);
      if (mode === "sell") {
        await requireSpendable(quote.basketToken, block.number);
      } else {
        const balance = await client.readContract({
          address: token,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [payer],
          blockNumber: block.number,
        });
        if (balance < requiredAllowance)
          throw new Error("Your USDG balance is below the reviewed spending limit.");
      }
      setReview({ ...review, allowance });
      if (allowance < requiredAllowance) {
        if (!quote.approval.transaction) {
          reset();
          throw new Error("Your allowance changed. Request a new quote.");
        }
        if (action !== "approve")
          throw new Error("Approve the reviewed spend before submitting the trade.");
        const approvalAmount =
          mode === "buy"
            ? `${formatUnits(requiredAllowance, review.quoteDecimals)} USDG`
            : common.amount;
        await executeProtocolTransaction({
          ...common,
          ...quote.approval.transaction,
          amount: approvalAmount,
          kind: mode === "buy" ? "approve-basket-asset" : "approve-basket-token",
          label: "Approve conversion spend",
          presentation: {
            action: "Approve conversion spend",
            description: `Allows ${spender} to spend up to ${approvalAmount}.`,
            buttonText: "Approve reviewed amount",
            contractName: "Token approval",
          },
        });
        const confirmedAllowance = await readAllowance(await client.getBlockNumber());
        setReview({ ...review, allowance: confirmedAllowance });
        setMessage(
          confirmedAllowance < requiredAllowance
            ? "The allowance is still below the reviewed amount."
            : "Approval confirmed."
        );
        return;
      }
      if (action === "approve") {
        setMessage("Conversion spend is already approved.");
        return;
      }

      await executeProtocolTransaction({
        ...common,
        ...quote.transaction,
        kind: mode === "buy" ? "mint-basket" : "redeem-basket",
        label: mode === "buy" ? "Buy basket with USDG" : "Sell basket for USDG",
      }).catch((error: unknown) => {
        reset();
        throw error;
      });
      reset();
      setMessage("Conversion confirmed.");
    } catch (error) {
      if (error instanceof InsufficientBasketConversionSharesError) {
        setMessage(
          `You have ${formatUnits(error.spendable, 18)} spendable ${market.symbol} and ${formatUnits(error.locked, 18)} locked.`
        );
      } else {
        setMessage(
          error instanceof Error ? error.message : "The basket action could not be completed."
        );
      }
    } finally {
      setPending(false);
    }
  };

  const needsApproval = review && review.allowance < review.quote.approval.requiredAllowance;
  return (
    <article className="basket-card">
      <h3>{market.name}</h3>
      <label>
        Action{" "}
        <select
          value={mode}
          disabled={pending}
          onChange={(event) => {
            setMode(event.target.value === "sell" ? "sell" : "buy");
            reset();
          }}
        >
          <option value="buy">Buy with USDG</option>
          <option value="sell">Sell for USDG</option>
        </select>
      </label>
      <label>
        Execution{" "}
        <select
          value={execution}
          disabled={pending}
          onChange={(event) => {
            setExecution(event.target.value === "router" ? "router" : "zap");
            reset();
          }}
        >
          <option value="zap">Direct zap</option>
          <option value="router">Typed router</option>
        </select>
      </label>
      <label>
        Basket amount ({market.symbol}){" "}
        <input
          value={amount}
          inputMode="decimal"
          disabled={pending}
          onChange={(event) => {
            setAmount(event.target.value);
            reset();
          }}
        />
      </label>
      <div className="basket-section-actions">
        <button type="button" disabled={pending} onClick={() => void run("quote")}>
          {!wallet.address ? "Connect wallet" : !onTargetChain ? "Switch network" : "Get quote"}
        </button>
        <button type="button" disabled={pending} onClick={() => void run("review-exit")}>
          Review constituent redemption
        </button>
      </div>
      {review && (
        <>
          <p>
            {formatUnits(review.quote.shares, 18)} {market.symbol}. Estimated{" "}
            {formatUnits(review.quote.quoteAmount, review.quoteDecimals)} USDG.{" "}
            {mode === "buy" ? "Maximum spend" : "Minimum receipt"}{" "}
            {formatUnits(review.quote.request.limit, review.quoteDecimals)} USDG.
          </p>
          {review.quote.walletShares && (
            <p>
              Spendable {formatUnits(review.quote.walletShares.spendable, 18)} {market.symbol}.{" "}
              Locked {formatUnits(review.quote.walletShares.locked, 18)} {market.symbol}.
            </p>
          )}
          <details>
            <summary>Constituent amounts and fees</summary>
            <ul>
              {review.quote.constituents.map((leg, index) => (
                <li key={leg.asset}>
                  {formatAssetAmount(leg.amount, review.tokens[index])} · Fee{" "}
                  {formatAssetAmount(leg.feeAmount, review.tokens[index])} ·{" "}
                  {mode === "buy" ? "Max" : "Min"}{" "}
                  {formatUnits(leg.quoteLimit, review.quoteDecimals)} USDG
                </li>
              ))}
            </ul>
          </details>
          {needsApproval ? (
            <button type="button" disabled={pending} onClick={() => void run("approve")}>
              Approve{" "}
              {mode === "buy"
                ? `${formatUnits(review.quote.approval.requiredAllowance, review.quoteDecimals)} USDG`
                : `${formatUnits(review.quote.approval.requiredAllowance, 18)} ${market.symbol}`}
            </button>
          ) : (
            <button type="button" disabled={pending} onClick={() => void run("trade")}>
              {mode === "buy" ? "Buy basket" : "Sell basket"}
            </button>
          )}
        </>
      )}
      {exit && (
        <>
          {exit.impaired && <p>Redeeming permanently forfeits backing in impaired assets.</p>}
          <ul>
            {exit.amounts.map((raw, index) => (
              <li key={market.assets[index]}>{formatAssetAmount(raw, exit.tokens[index])}</li>
            ))}
          </ul>
          <button type="button" disabled={pending} onClick={() => void run("exit")}>
            {exit.impaired ? "Confirm forfeiture and redeem" : "Redeem constituents"}
          </button>
        </>
      )}
      {pending && <p role="status">Checking transaction…</p>}
      {message && <p role="status">{message}</p>}
    </article>
  );
}
