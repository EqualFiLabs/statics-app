import { isAddress, zeroAddress } from "viem";

import { ACROSS_SOLANA_CHAIN_ID, type AcrossToken } from "@/lib/portal/across";
import { isSolanaAddress } from "@/lib/portal/solana";

export const ACROSS_MAX_FEE_BPS = 500;
export const ACROSS_TRACKING_GRACE_MS = 10 * 60_000;

export type AcrossTransferTerms = {
  originChainId: number;
  destinationChainId: number;
  inputToken: string;
  outputToken: string;
  amount: string;
  depositor: string;
  recipient: string;
};

export function acrossRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function acrossErrorCode(payload: unknown) {
  const body = acrossRecord(payload);
  return acrossRecord(body.error).code ?? body.code;
}

export function isAcrossChainId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isAcrossOrderId(value: unknown): value is string {
  return typeof value === "string" && /^0x[\da-fA-F]{64}$/.test(value);
}

export function isAcrossAddress(value: unknown, chainId: number): value is string {
  return chainId === ACROSS_SOLANA_CHAIN_ID
    ? isSolanaAddress(value)
    : typeof value === "string" && isAddress(value, { strict: false });
}

export function sameAcrossAddress(left: string, right: string, chainId: number) {
  return chainId === ACROSS_SOLANA_CHAIN_ID
    ? left === right
    : left.toLowerCase() === right.toLowerCase();
}

export function acrossOriginOperations(chainId: number) {
  return chainId === ACROSS_SOLANA_CHAIN_ID
    ? ([{ kind: "send_transaction", ecosystem: "solana" }, { kind: "submit_execution" }] as const)
    : ([
        { kind: "approve_token", ecosystem: "evm" },
        { kind: "send_transaction", ecosystem: "evm" },
      ] as const);
}

export function readV1Token(value: unknown): AcrossToken | null {
  const token = acrossRecord(value);
  const { chainId, address, name, symbol, decimals, logoUrl, priceUsd } = token;
  if (
    !isAcrossChainId(chainId) ||
    !isAcrossAddress(address, chainId) ||
    typeof name !== "string" ||
    typeof symbol !== "string" ||
    typeof decimals !== "number" ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 255
  )
    return null;
  return {
    chainId,
    address,
    name,
    symbol,
    decimals,
    ...(typeof logoUrl === "string" ? { logoUrl } : {}),
    ...(typeof priceUsd === "number" && Number.isFinite(priceUsd)
      ? { priceUsd: String(priceUsd) }
      : {}),
  };
}

function units(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,78}$/.test(value) && BigInt(value) < 2n ** 256n;
}

function accountMatches(account: unknown, address: string, chainId: number) {
  const row = acrossRecord(account);
  return (
    acrossRecord(row.chain).chainId === chainId &&
    isAcrossAddress(row.address, chainId) &&
    sameAcrossAddress(row.address, address, chainId)
  );
}

export function readAcrossV1Quote(value: unknown, terms: AcrossTransferTerms) {
  const quote = acrossRecord(value);
  const origin = acrossRecord(quote.origin);
  const destination = acrossRecord(quote.destination);
  const originToken = readV1Token(origin.token);
  const destinationToken = readV1Token(destination.token);
  const fee = acrossRecord(acrossRecord(quote.fee).totalFee);
  const expiresAt = typeof quote.expiresAt === "string" ? Date.parse(quote.expiresAt) : NaN;
  const originValidUntil =
    typeof quote.originValidUntil === "string" ? Date.parse(quote.originValidUntil) : NaN;
  if (
    !isAcrossOrderId(quote.orderId) ||
    quote.amountType !== "exact_input" ||
    !Number.isFinite(expiresAt) ||
    !Number.isFinite(originValidUntil) ||
    originValidUntil < expiresAt ||
    originToken?.chainId !== terms.originChainId ||
    destinationToken?.chainId !== terms.destinationChainId ||
    !sameAcrossAddress(originToken.address, terms.inputToken, terms.originChainId) ||
    !sameAcrossAddress(destinationToken.address, terms.outputToken, terms.destinationChainId) ||
    !accountMatches(origin.depositor, terms.depositor, terms.originChainId) ||
    !accountMatches(destination.recipient, terms.recipient, terms.destinationChainId) ||
    !units(origin.amount) ||
    !units(origin.maxAmount) ||
    BigInt(origin.amount) !== BigInt(terms.amount) ||
    BigInt(origin.maxAmount) !== BigInt(terms.amount) ||
    !units(destination.amount) ||
    !units(destination.minAmount) ||
    BigInt(destination.minAmount) === 0n ||
    BigInt(destination.amount) < BigInt(destination.minAmount) ||
    (fee.amount !== undefined && !units(fee.amount)) ||
    !Array.isArray(quote.refundTo) ||
    !Array.isArray(quote.nextActions)
  )
    throw new Error("Across returned a quote that does not match this transfer.");

  const refunds = quote.refundTo.map((value: unknown) => {
    const { token, refundAddress } = acrossRecord(value);
    const asset = readV1Token(token);
    const account = acrossRecord(refundAddress);
    const chain = acrossRecord(account.chain);
    if (
      !asset ||
      chain.chainId !== asset.chainId ||
      !isAcrossAddress(account.address, asset.chainId) ||
      typeof chain.displayName !== "string"
    )
      throw new Error("Across returned invalid refund details.");
    return { token: asset, chainName: chain.displayName, address: account.address };
  });

  return {
    orderId: quote.orderId,
    expiresAt,
    originValidUntil,
    originToken,
    destinationToken,
    outputAmount: destination.amount,
    minimumAmount: destination.minAmount,
    feeAmount: units(fee.amount) ? fee.amount : null,
    expectedFillTimeMs:
      typeof quote.expectedFillTimeMs === "number" &&
      Number.isFinite(quote.expectedFillTimeMs) &&
      quote.expectedFillTimeMs >= 0
        ? quote.expectedFillTimeMs
        : null,
    refunds,
    nextActions: quote.nextActions as unknown[],
  };
}

export type AcrossV1Quote = ReturnType<typeof readAcrossV1Quote>;

export function isWorseAcrossQuote(previous: AcrossV1Quote, next: AcrossV1Quote) {
  const refundTerms = (quote: AcrossV1Quote) =>
    quote.refunds
      .map(({ token, address }) => `${token.chainId}:${token.address}:${address}`)
      .sort()
      .join(",");
  return (
    BigInt(next.outputAmount) < BigInt(previous.outputAmount) ||
    BigInt(next.minimumAmount) < BigInt(previous.minimumAmount) ||
    (previous.feeAmount !== null &&
      (next.feeAmount === null || BigInt(next.feeAmount) > BigInt(previous.feeAmount))) ||
    refundTerms(previous) !== refundTerms(next)
  );
}

export function isAcrossNativeEvmToken(address: string) {
  return address.toLowerCase() === zeroAddress;
}
