import { robinhoodChain } from "@statics-protocol/sdk";
import {
  decodeBasketCreditConversionSimulationResult,
  quoteBasketCreditConversion,
  validateBasketCreditConversionReceipt,
  type BasketCreditConversionOperation,
  type BasketCreditConversionQuote,
  type BasketCreditConversionQuoteOptions,
} from "@statics-protocol/sdk/basket-credit-conversion";
import {
  staticsBasketWalletTokenAbi,
  staticsWalletCreditAbi,
} from "@statics-protocol/sdk/basket-wallet";
import {
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddressEqual,
  zeroHash,
  type Address,
  type PublicClient,
} from "viem";

import {
  phaseTwoExitAbi,
  reviewPhaseTwoMarket,
  verifyPhaseTwoCredit,
  verifyPhaseTwoMarket,
  verifyPhaseTwoPreset,
  type PhaseTwoManifest,
} from "@/lib/baskets/phase-two";
import type { DollarDeployment } from "@/lib/dollar/deployment";
import { describeLoanError } from "@/lib/loans/loans";
import {
  executeProtocolTransaction,
  type ProtocolTransactionSendRequest,
} from "@/lib/protocol/transactions";

export type LoanCreditMarket = NonNullable<ReturnType<typeof findLoanCreditMarket>>;
export type LoanCreditInput =
  | { operation: "borrow"; sharesIn: bigint }
  | { operation: "repay"; loanId: bigint }
  | { operation: "extend"; loanId: bigint };

export function findLoanCreditMarket(
  manifest: PhaseTwoManifest | null | undefined,
  deployment: DollarDeployment,
  basketId: bigint | undefined,
  operation: BasketCreditConversionOperation
) {
  if (!manifest?.creditFacet || basketId === undefined) return null;
  const direction = operation === "borrow" ? "sell" : "buy";
  try {
    if (
      manifest.chainId !== deployment.chainId ||
      !isAddressEqual(manifest.diamond.address, deployment.contracts.diamond) ||
      (deployment.chainId === robinhoodChain.chainId &&
        !isAddressEqual(manifest.quote.address, robinhoodChain.contracts.usdg.address)) ||
      (deployment.pegged &&
        (!isAddressEqual(manifest.quote.address, deployment.pegged.collateral) ||
          manifest.quote.runtimeCodeHash.toLowerCase() !==
            deployment.pegged.collateralCodeHash.toLowerCase()))
    ) {
      return null;
    }
    const markets = manifest.markets.filter((market) => BigInt(market.basketId) === basketId);
    if (markets.length !== 1) return null;
    const market = markets[0];
    return {
      manifest,
      market,
      direction,
      route: reviewPhaseTwoMarket(manifest, market, direction),
    } as const;
  } catch {
    return null;
  }
}

export async function verifyLoanCreditMarket(
  client: PublicClient,
  credit: LoanCreditMarket,
  basketToken: Address,
  operation: BasketCreditConversionOperation,
  blockNumber: bigint
) {
  const { manifest, market, direction, route } = credit;
  await Promise.all([
    verifyPhaseTwoCredit(client, manifest, blockNumber),
    verifyPhaseTwoMarket(
      client,
      manifest,
      market,
      basketToken,
      blockNumber,
      false,
      operation === "repay"
    ),
    verifyPhaseTwoPreset(
      client,
      manifest,
      market.poolId,
      direction,
      route.expectedPresetHash,
      blockNumber
    ),
  ]);
}

export type LoanCreditReview = Awaited<ReturnType<typeof reviewLoanCreditConversion>>;

export async function reviewLoanCreditConversion(
  client: PublicClient,
  credit: LoanCreditMarket,
  basketToken: Address,
  payer: Address,
  slippageBps: bigint,
  input: LoanCreditInput
) {
  const { manifest, route } = credit;
  const options: BasketCreditConversionQuoteOptions = {
    ...input,
    chainId: manifest.chainId,
    diamond: manifest.diamond.address,
    quoter: manifest.quoter.address,
    payer,
    poolId: route.poolId,
    basketId: route.basketId,
    quote: route.quote,
    slippageBps,
    routes: route.routes,
    expectedPresetHash:
      route.expectedPresetHash === zeroHash ? undefined : route.expectedPresetHash,
  };
  const quote = await quoteBasketCreditConversion(client, options);
  if (
    !isAddressEqual(quote.transaction.to, manifest.diamond.address) ||
    !isAddressEqual(quote.zap, manifest.zap.address) ||
    !isAddressEqual(quote.basketToken, basketToken) ||
    !isAddressEqual(quote.quoteToken, manifest.quote.address) ||
    quote.request.expectedPresetHash.toLowerCase() !== route.expectedPresetHash.toLowerCase() ||
    (quote.approval &&
      (!isAddressEqual(quote.approval.token, manifest.quote.address) ||
        !isAddressEqual(quote.approval.spender, manifest.zap.address) ||
        quote.approval.requiredAllowance !== quote.request.limit))
  ) {
    throw new Error("The USDG credit quote differs from the reviewed deployment.");
  }
  const [quoteDecimals] = await Promise.all([
    client.readContract({
      address: quote.quoteToken,
      abi: erc20Abi,
      functionName: "decimals",
      blockNumber: quote.blockNumber,
    }),
    verifyLoanCreditMarket(client, credit, basketToken, input.operation, quote.blockNumber),
  ]);
  return { quote, quoteDecimals, allowance: quote.approval?.allowance ?? 0n };
}

function sameAmounts(left: readonly bigint[], right: readonly bigint[]) {
  return left.length === right.length && left.every((amount, index) => amount === right[index]);
}

async function verifyLoanCreditTerms(
  client: PublicClient,
  quote: BasketCreditConversionQuote,
  blockNumber: bigint
) {
  const contract = {
    address: quote.transaction.to,
    abi: staticsWalletCreditAbi,
    blockNumber,
  } as const;
  if (quote.operation === "borrow") {
    const [terms, spendable] = await Promise.all([
      client.readContract({
        ...contract,
        functionName: "quoteBorrow",
        args: [quote.basketId, quote.sharesIn],
      }),
      client.readContract({
        address: quote.basketToken,
        abi: staticsBasketWalletTokenAbi,
        functionName: "spendableBalanceOf",
        args: [quote.payer],
        blockNumber,
      }),
    ]);
    const expected = quote.borrowQuote;
    if (
      spendable < quote.sharesIn ||
      terms.feeShares !== expected.feeShares ||
      terms.collateralShares !== expected.collateralShares ||
      terms.debtShares !== expected.debtShares ||
      terms.penaltyShares !== expected.penaltyShares ||
      !sameAmounts(terms.principals, expected.principals)
    )
      throw new Error("Borrow terms changed. Review a new USDG quote.");
    return;
  }
  const loan = await client.readContract({
    ...contract,
    functionName: "loan",
    args: [quote.loanId],
  });
  if (
    !isAddressEqual(loan.borrower, quote.borrower) ||
    loan.basketId !== quote.basketId ||
    loan.maturity !== quote.loan.maturity ||
    !sameAmounts(loan.principals, quote.loan.principals)
  )
    throw new Error("The loan changed. Review a new USDG quote.");
  if (quote.operation === "extend") {
    const [, fees] = await client.readContract({
      ...contract,
      functionName: "quoteExtension",
      args: [quote.loanId],
    });
    if (
      !sameAmounts(
        fees,
        quote.constituents.map((leg) => leg.amount)
      )
    ) {
      throw new Error("Extension fees changed. Review a new USDG quote.");
    }
  }
}

const settlementAction = {
  borrow: { kind: "borrow-loan", label: "Borrow to USDG" },
  repay: { kind: "repay-loan", label: "Repay with USDG" },
  extend: { kind: "extend-loan", label: "Extend with USDG" },
} as const;

export async function submitLoanCreditConversion({
  client,
  credit,
  review,
  step,
  assertCurrent,
  sendTransaction,
}: {
  client: PublicClient;
  credit: LoanCreditMarket;
  review: LoanCreditReview;
  step: "approve" | "execute";
  assertCurrent: () => void;
  sendTransaction: (request: ProtocolTransactionSendRequest) => Promise<`0x${string}`>;
}) {
  const { quote, quoteDecimals } = review;
  const { operation, approval, payer } = quote;
  const verifyReview = async () => {
    assertCurrent();
    const block = await client.getBlock({ blockTag: "latest" });
    if (block.timestamp >= quote.request.deadline) {
      throw new Error("The USDG quote expired. Review a new quote.");
    }
    await Promise.all([
      verifyLoanCreditMarket(client, credit, quote.basketToken, operation, block.number),
      verifyLoanCreditTerms(client, quote, block.number),
      ...quote.constituents.map(async ({ asset, impaired }) => {
        const current = await client.readContract({
          address: quote.transaction.to,
          abi: phaseTwoExitAbi,
          functionName: "isBasketAssetImpaired",
          args: [quote.basketId, asset],
          blockNumber: block.number,
        });
        if (current !== impaired)
          throw new Error("Asset impairment changed. Review a new USDG quote.");
      }),
    ]);
    assertCurrent();
    return block.number;
  };
  const blockNumber = await verifyReview();
  const limit = `${formatUnits(quote.request.limit, quoteDecimals)} USDG`;
  const common = {
    publicClient: client,
    wallet: payer,
    chainId: quote.chainId,
    describeError: describeLoanError,
    sendTransaction: async (request: ProtocolTransactionSendRequest) => {
      await verifyReview();
      assertCurrent();
      return sendTransaction(request);
    },
  };
  if (approval) {
    const { token, spender, requiredAllowance } = approval;
    const readAllowance = (atBlock?: bigint) =>
      client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "allowance",
        args: [payer, spender],
        blockNumber: atBlock,
      });
    const [balance, allowance] = await Promise.all([
      client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [payer],
        blockNumber,
      }),
      readAllowance(blockNumber),
    ]);
    if (balance < requiredAllowance)
      throw new Error("Your USDG balance is below the reviewed spending limit.");
    if (step === "approve") {
      if (allowance < requiredAllowance)
        await executeProtocolTransaction({
          ...common,
          kind: "approve-loan-asset",
          label: "Approve USDG for loan settlement",
          amount: limit,
          to: token,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [spender, requiredAllowance],
          }),
          presentation: {
            action: "Approve USDG",
            description: `Allow the conversion zap at ${spender} to spend up to ${limit}.`,
            buttonText: "Approve reviewed limit",
            contractName: "USDG approval",
          },
          validateSimulation: (data) => {
            if (!data || !decodeFunctionResult({ abi: erc20Abi, functionName: "approve", data })) {
              throw new Error("USDG did not approve the reviewed limit in simulation.");
            }
          },
          verifyConfirmation: async () => {
            if ((await readAllowance()) < requiredAllowance) {
              throw new Error("The confirmed USDG allowance is below the reviewed limit.");
            }
          },
        });
      assertCurrent();
      return { status: "approved", allowance: requiredAllowance } as const;
    }
    if (allowance < requiredAllowance)
      throw new Error("USDG approval is required. Review a new quote.");
  } else if (step === "approve") {
    throw new Error("This USDG conversion does not require approval.");
  }

  const action = settlementAction[operation];
  let settlement: ReturnType<typeof validateBasketCreditConversionReceipt> | undefined;
  await executeProtocolTransaction({
    ...common,
    ...quote.transaction,
    ...action,
    amount: `${operation === "borrow" ? "Min receive" : "Max spend"} ${limit}`,
    validateSimulation: (data) => void decodeBasketCreditConversionSimulationResult(data, quote),
    verifyConfirmation: async (receipt) => {
      settlement = validateBasketCreditConversionReceipt(receipt, quote);
    },
  });
  if (!settlement) throw new Error("The transaction receipt is unavailable.");
  return { status: "settled", settlement } as const;
}
