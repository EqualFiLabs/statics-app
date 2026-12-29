"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatUnits, isAddressEqual, type Address, type PublicClient } from "viem";

import { ProtocolSlippageControl } from "@/components/protocol/ProtocolSlippage";
import { useAppLocale } from "@/i18n/client";
import type { BasketRecord } from "@/lib/baskets/baskets";
import {
  reviewLoanCreditConversion,
  submitLoanCreditConversion,
  type LoanCreditInput,
  type LoanCreditMarket,
  type LoanCreditReview,
} from "@/lib/loans/credit-conversion";
import { describeLoanError } from "@/lib/loans/loans";
import {
  ConfirmationVerificationError,
  type ProtocolTransactionSendRequest,
} from "@/lib/protocol/transactions";

export function CreditConversionControls({
  client,
  credit,
  basket,
  input,
  payer,
  slippageBps,
  sendTransaction,
  onPending,
  disabled,
  onVerified,
  onUnverified,
}: {
  client: PublicClient;
  credit: LoanCreditMarket;
  basket: BasketRecord;
  input: LoanCreditInput;
  payer: Address;
  slippageBps: bigint;
  sendTransaction: (request: ProtocolTransactionSendRequest) => Promise<`0x${string}`>;
  onPending: (pending: boolean) => void;
  disabled: boolean;
  onVerified: (message: string) => Promise<void>;
  onUnverified: (error: ConfirmationVerificationError) => void;
}) {
  const locale = useAppLocale();
  const date = (timestamp: bigint) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(new Date(Number(timestamp) * 1_000));
  const [review, setReview] = useState<LoanCreditReview & { expiresAt: number }>();
  const [error, setError] = useState<string>();
  const [expired, setExpired] = useState(false);
  const [pending, setPending] = useState(false);
  const active = useRef(false);
  const busy = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const expiresAt = review?.expiresAt;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(() => setExpired(true), Math.max(expiresAt - performance.now(), 0));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const quote = review?.quote;
  const quoteAmount = (amount: bigint) => `${formatUnits(amount, review!.quoteDecimals)} USDG`;
  const borrow = input.operation === "borrow";
  const validShares =
    input.operation !== "borrow" ||
    (input.sharesIn > 0n && input.sharesIn <= basket.spendableBalance);
  const needsApproval = Boolean(
    quote?.approval && review && review.allowance < quote.approval.requiredAllowance
  );

  const run = async (step: "review" | "approve" | "execute") => {
    if (busy.current || disabled) return;
    busy.current = true;
    setPending(true);
    onPending(true);
    setError(undefined);
    const assertCurrent = () => {
      if (!active.current)
        throw new Error("Review this loan again for the current wallet, network, and amount.");
    };
    try {
      if (step === "review") {
        setReview(undefined);
        setExpired(false);
        const startedAt = performance.now();
        const next = await reviewLoanCreditConversion(
          client,
          credit,
          basket.token.address,
          payer,
          slippageBps,
          input
        );
        assertCurrent();
        const lifetime = Number(next.quote.request.deadline - next.quote.timestamp) * 1_000;
        setReview({ ...next, expiresAt: startedAt + lifetime });
        return;
      }
      if (!review || expired || performance.now() >= review.expiresAt) {
        throw new Error("Review a new USDG quote.");
      }
      const result = await submitLoanCreditConversion({
        client,
        credit,
        review,
        step,
        assertCurrent,
        sendTransaction,
      });
      if (result.status === "approved") {
        setReview({ ...review, allowance: result.allowance });
      } else {
        if (active.current) setReview(undefined);
        const amount = quoteAmount(result.settlement.quoteAmount);
        const id = result.settlement.loanId.toString();
        await onVerified(
          borrow ? `Received ${amount} for loan #${id}.` : `Paid ${amount} for loan #${id}.`
        );
      }
    } catch (failure) {
      if (active.current) setReview(undefined);
      if (failure instanceof ConfirmationVerificationError) onUnverified(failure);
      else if (active.current) setError(describeLoanError(failure));
    } finally {
      busy.current = false;
      if (active.current) setPending(false);
      onPending(false);
    }
  };

  return (
    <section aria-label="USDG loan quote">
      <p>
        Debt is recorded in basket constituents. The USDG repayment cost changes as their market
        prices move.
      </p>
      {input.operation === "repay" && (
        <p>Repayment closes the entire loan and unlocks collateral for the borrower.</p>
      )}
      {input.operation === "extend" && (
        <p>
          Extension buys the fees for one additional term. Principal and locked collateral carry
          forward.
        </p>
      )}
      <ProtocolSlippageControl />
      {!validShares && (
        <p className="dollar-warning">Enter an amount within your spendable BasketToken balance.</p>
      )}
      <button type="button" disabled={disabled || !validShares} onClick={() => void run("review")}>
        {quote ? "Refresh USDG quote" : "Review USDG quote"}
      </button>
      {error && (
        <p role="alert" className="dapp-inline-error">
          {error}
        </p>
      )}
      {quote && (
        <>
          <dl className="remaining-quote">
            <div>
              <dt>{borrow ? "Estimated receipt" : "Estimated spend"}</dt>
              <dd>{quoteAmount(quote.quoteAmount)}</dd>
            </div>
            <div>
              <dt>{borrow ? "Minimum receipt" : "Maximum spend"}</dt>
              <dd>{quoteAmount(quote.request.limit)}</dd>
            </div>
            <div>
              <dt>Slippage tolerance</dt>
              <dd>{formatUnits(slippageBps, 2)}%</dd>
            </div>
            <div>
              <dt>Quote expires</dt>
              <dd>{date(quote.request.deadline)}</dd>
            </div>
            {quote.operation === "borrow" && (
              <>
                <div>
                  <dt>Origination fee</dt>
                  <dd>
                    {formatUnits(quote.borrowQuote.feeShares, basket.token.decimals)}{" "}
                    {basket.symbol}
                  </dd>
                </div>
                <div>
                  <dt>Locked collateral</dt>
                  <dd>
                    {formatUnits(quote.borrowQuote.collateralShares, basket.token.decimals)}{" "}
                    {basket.symbol}
                  </dd>
                </div>
              </>
            )}
            {quote.operation === "extend" && (
              <div>
                <dt>New maturity</dt>
                <dd>{date(quote.nextMaturity)}</dd>
              </div>
            )}
          </dl>
          <p>
            Swap estimates include trading fees and price impact. Separate amounts are unavailable.
            Statics charges zero additional fees for conversion.
          </p>
          <div className="principal-vector" aria-label="USDG quote by constituent">
            <div>
              <span>
                {borrow
                  ? "Borrowed principal"
                  : quote.operation === "extend"
                    ? "Extension fee assets"
                    : "Repayment assets"}
              </span>
            </div>
            <ul>
              {quote.constituents.map((leg) => {
                const token = basket.constituents.find((item) =>
                  isAddressEqual(item.token.address, leg.asset)
                )?.token;
                return (
                  <li key={leg.asset}>
                    <span>{token?.symbol ?? leg.asset}</span>
                    <strong>
                      {token?.metadataAvailable
                        ? formatUnits(leg.amount, token.decimals)
                        : `${leg.amount.toString()} base units`}
                    </strong>
                    <small>
                      {leg.impaired
                        ? "Impaired asset · no payment required"
                        : `${quoteAmount(leg.quoteAmount)} estimated · ${quoteAmount(leg.quoteLimit)} ${borrow ? "min" : "max"} · ${leg.route.pools.length} swap hops`}
                    </small>
                  </li>
                );
              })}
            </ul>
          </div>
          {needsApproval && (
            <p>
              Approve the conversion zap to spend up to {quoteAmount(quote.request.limit)}. Any
              unused allowance remains available until spent or revoked.
            </p>
          )}
          {expired && <p role="status">The quote expired. Review a new USDG quote.</p>}
          <button
            type="button"
            className="dollar-submit"
            disabled={disabled || expired || !validShares}
            onClick={() => void run(needsApproval ? "approve" : "execute")}
          >
            {pending
              ? "Confirming and verifying…"
              : needsApproval
                ? "Approve USDG limit"
                : borrow
                  ? "Borrow to USDG"
                  : quote.operation === "repay"
                    ? "Repay with USDG"
                    : "Extend with USDG"}
          </button>
        </>
      )}
    </section>
  );
}
