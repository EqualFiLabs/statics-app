import {
  BaseError,
  ContractFunctionRevertedError,
  RawContractError,
  decodeErrorResult,
  decodeFunctionResult,
  getAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

import {
  BasketStatus,
  basketTokenAbi,
  staticsAbi,
  staticsBasketErrorAbi,
  type BasketConfiguration,
  type FeeTier,
} from "@statics-protocol/sdk";

import { staticsBasketWalletTokenAbi } from "@statics-protocol/sdk/basket-wallet";
import { staticsBasketConversionErrorAbi } from "@statics-protocol/sdk/basket-conversion";

import type { DollarDeployment } from "@/lib/dollar/deployment";
import { describeTransportFailure } from "@/lib/protocol/errors";

const BPS = 10_000n;
import { phaseTwoExitAbi } from "@/lib/baskets/phase-two";

export const DEFAULT_BASKET_SLIPPAGE_BPS = 50;
export const MAX_BASKET_SLIPPAGE_BPS = 500;

export type TokenMetadata = Readonly<{
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
  metadataAvailable: boolean;
}>;

export type BasketConstituent = Readonly<{
  token: TokenMetadata;
  impaired: boolean;
  bundleAmount: bigint;
  vaultBalance: bigint;
  walletBalance: bigint | null;
  allowance: bigint | null;
}>;

export type BasketRecord = Readonly<{
  basketId: bigint;
  name: string;
  symbol: string;
  token: TokenMetadata;
  creator: Address;
  status: number;
  totalSupply: bigint;
  walletBalance: bigint;
  spendableBalance: bigint;
  constituents: readonly BasketConstituent[];
  mintFeeTiers: readonly FeeTier[];
  redemptionFeeTiers: readonly FeeTier[];
  flashFeeBps: number;
  originationFeeBps: number;
  extensionFeeBps: number;
  ltvBps: number;
  loanDuration: number;
  /** Creator-set penalty charged only when a loan is recovered after expiry. */
  recoveryPenaltyBps: number;
}>;

export type BasketCatalog = Readonly<{
  baskets: readonly BasketRecord[];
  warning: string | null;
}>;

export async function loadTokenMetadata(
  publicClient: PublicClient,
  address: Address,
  fallback?: Readonly<{ name?: string; symbol?: string }>,
  blockNumber?: bigint
): Promise<TokenMetadata> {
  const [name, symbol, decimals] = await Promise.all([
    publicClient
      .readContract({ address, abi: basketTokenAbi, functionName: "name", blockNumber })
      .catch(() => null),
    publicClient
      .readContract({ address, abi: basketTokenAbi, functionName: "symbol", blockNumber })
      .catch(() => null),
    publicClient
      .readContract({ address, abi: basketTokenAbi, functionName: "decimals", blockNumber })
      .catch(() => null),
  ]);
  const metadataAvailable =
    typeof name === "string" &&
    name.length > 0 &&
    typeof symbol === "string" &&
    symbol.length > 0 &&
    typeof decimals === "number";
  return {
    address,
    name:
      typeof name === "string" && name.length > 0
        ? name
        : fallback?.name || `Token ${address.slice(0, 6)}…${address.slice(-4)}`,
    symbol:
      typeof symbol === "string" && symbol.length > 0
        ? symbol
        : fallback?.symbol || `${address.slice(0, 6)}…${address.slice(-4)}`,
    decimals: typeof decimals === "number" ? decimals : 18,
    metadataAvailable,
  };
}

async function loadBasket(
  publicClient: PublicClient,
  deployment: DollarDeployment,
  basketId: bigint,
  wallet: Address | null,
  blockNumber: bigint
): Promise<BasketRecord> {
  const configured = (await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "basket",
    args: [basketId],
    blockNumber,
  })) as BasketConfiguration;
  const token = getAddress(configured.token);
  const [tokenMetadata, totalSupply, walletBalance, spendableBalance] = await Promise.all([
    loadTokenMetadata(publicClient, token, undefined, blockNumber),
    publicClient.readContract({
      address: token,
      abi: basketTokenAbi,
      functionName: "totalSupply",
      blockNumber,
    }),
    wallet
      ? publicClient.readContract({
          address: token,
          abi: basketTokenAbi,
          functionName: "balanceOf",
          args: [wallet],
          blockNumber,
        })
      : 0n,
    wallet
      ? publicClient.readContract({
          address: token,
          abi: staticsBasketWalletTokenAbi,
          functionName: "spendableBalanceOf",
          args: [wallet],
          blockNumber,
        })
      : 0n,
  ]);
  const constituents = await Promise.all(
    configured.assets.map(async (asset, index): Promise<BasketConstituent> => {
      const address = getAddress(asset);
      const impaired = await publicClient.readContract({
        address: deployment.contracts.diamond,
        abi: phaseTwoExitAbi,
        functionName: "isBasketAssetImpaired",
        args: [basketId, address],
        blockNumber,
      });
      const [metadata, vaultBalance, constituentBalance, allowance] = await Promise.all([
        loadTokenMetadata(publicClient, address, undefined, blockNumber),
        publicClient.readContract({
          address: deployment.contracts.diamond,
          abi: staticsAbi,
          functionName: "vaultBalance",
          args: [basketId, address],
          blockNumber,
        }),
        wallet && !impaired
          ? publicClient.readContract({
              address,
              abi: basketTokenAbi,
              functionName: "balanceOf",
              args: [wallet],
              blockNumber,
            })
          : null,
        wallet && !impaired
          ? publicClient.readContract({
              address,
              abi: basketTokenAbi,
              functionName: "allowance",
              args: [wallet, deployment.contracts.diamond],
              blockNumber,
            })
          : null,
      ]);
      return {
        token: metadata,
        impaired,
        bundleAmount: configured.bundleAmounts[index] ?? 0n,
        vaultBalance,
        walletBalance: constituentBalance,
        allowance,
      };
    })
  );
  return {
    basketId,
    name: tokenMetadata.name,
    symbol: tokenMetadata.symbol,
    token: tokenMetadata,
    creator: getAddress(configured.creator),
    status: Number(configured.status),
    totalSupply,
    walletBalance,
    spendableBalance,
    constituents,
    mintFeeTiers: configured.mintFeeTiers,
    redemptionFeeTiers: configured.redemptionFeeTiers,
    flashFeeBps: Number(configured.flashFeeBps),
    originationFeeBps: Number(configured.originationFeeBps),
    extensionFeeBps: Number(configured.extensionFeeBps),
    ltvBps: Number(configured.ltvBps),
    loanDuration: Number(configured.loanDuration),
    recoveryPenaltyBps: Number(configured.recoveryPenaltyBps),
  };
}

export async function loadBasketCatalog(
  publicClient: PublicClient,
  deployment: DollarDeployment,
  wallet: Address | null,
  atBlock?: bigint
): Promise<BasketCatalog> {
  const blockNumber = atBlock ?? (await publicClient.getBlockNumber());
  const count = await publicClient.readContract({
    address: deployment.contracts.diamond,
    abi: staticsAbi,
    functionName: "basketCount",
    blockNumber,
  });
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("The basket registry is too large for this client.");
  }
  const baskets = await Promise.all(
    Array.from({ length: Number(count) }, (_, index) => {
      const basketId = BigInt(index);
      return loadBasket(publicClient, deployment, basketId, wallet, blockNumber);
    })
  );
  return { baskets, warning: null };
}

export function basketStatusLabel(status: number): string {
  if (status === BasketStatus.Active) return "Active";
  if (status === BasketStatus.Quarantined) return "Quarantined";
  if (status === BasketStatus.ExitOnly) return "Exit only";
  return `Unknown (${status})`;
}

export function maximumWithSlippage(amount: bigint, slippageBps: number): bigint {
  const bps = BigInt(slippageBps);
  return amount === 0n ? 0n : (amount * (BPS + bps) + BPS - 1n) / BPS;
}

export function minimumWithSlippage(amount: bigint, slippageBps: number): bigint {
  return (amount * (BPS - BigInt(slippageBps))) / BPS;
}

export function parseSlippageBps(value: string): number | null {
  if (!/^\d+(?:\.\d{0,2})?$/.test(value)) return null;
  const bps = Math.round(Number(value) * 100);
  return Number.isInteger(bps) && bps >= 0 && bps <= MAX_BASKET_SLIPPAGE_BPS ? bps : null;
}

export type BasketQuoteState = "idle" | "refreshing" | "ready" | "error";
export type BasketActionAvailability = Readonly<{
  kind: "needs-input" | "blocked" | "refreshing" | "approve" | "execute";
  label: string;
  reason: string | null;
  approvalIndex?: number;
  executable: boolean;
}>;

export function deriveBasketActionAvailability(input: {
  mode: "mint" | "redeem";
  amount: bigint;
  status: number;
  quoteState: BasketQuoteState;
  slippageBps: number | null;
  walletBalance: bigint;
  spendableBalance: bigint;
  constituents: readonly Pick<BasketConstituent, "walletBalance" | "allowance">[];
  quoteAmounts: readonly bigint[] | null;
  impairedLegs?: readonly boolean[];
}): BasketActionAvailability {
  if (input.amount <= 0n) {
    return { kind: "needs-input", label: "Enter basket amount", reason: null, executable: false };
  }
  if (input.slippageBps === null) {
    return {
      kind: "blocked",
      label: "Review slippage",
      reason: "Slippage must be between 0% and 5%.",
      executable: false,
    };
  }
  if (input.mode === "mint" && input.status !== BasketStatus.Active) {
    return {
      kind: "blocked",
      label: "Mint unavailable",
      reason: "Only active baskets can increase exposure.",
      executable: false,
    };
  }
  if (input.mode === "redeem" && input.amount > input.spendableBalance) {
    return {
      kind: "blocked",
      label: "Redeem unavailable",
      reason: "The wallet does not have enough spendable BasketToken shares.",
      executable: false,
    };
  }
  if (input.quoteState === "error") {
    return {
      kind: "blocked",
      label: `${input.mode === "mint" ? "Mint" : "Redeem"} unavailable`,
      reason: "The protocol could not produce a current quote.",
      executable: false,
    };
  }
  if (input.quoteState !== "ready" || !input.quoteAmounts) {
    return {
      kind: "refreshing",
      label: input.quoteState === "idle" ? "Load quote" : "Refreshing quote…",
      reason: "Wait for a current onchain quote.",
      executable: false,
    };
  }
  if (
    input.quoteAmounts.some((amount, index) =>
      input.impairedLegs?.[index] ? amount !== 0n : amount <= 0n
    )
  ) {
    return {
      kind: "blocked",
      label: `${input.mode === "mint" ? "Mint" : "Redeem"} unavailable`,
      reason: "The current quote contains a zero-value underlying.",
      executable: false,
    };
  }
  if (input.mode === "mint") {
    for (let index = 0; index < input.constituents.length; index += 1) {
      const maximum = maximumWithSlippage(input.quoteAmounts[index] ?? 0n, input.slippageBps);
      const constituent = input.constituents[index];
      if (
        !constituent ||
        constituent.walletBalance === null ||
        constituent.walletBalance < maximum
      ) {
        return {
          kind: "blocked",
          label: "Mint unavailable",
          reason: "This wallet does not have enough of every underlying.",
          executable: false,
        };
      }
      if (constituent.allowance === null || constituent.allowance < maximum) {
        return {
          kind: "approve",
          label: "Mint basket",
          reason: null,
          approvalIndex: index,
          executable: true,
        };
      }
    }
  }
  return {
    kind: "execute",
    label: input.mode === "mint" ? "Mint basket" : "Redeem basket",
    reason: null,
    executable: true,
  };
}

const basketErrorMessages: Readonly<Record<string, string>> = {
  BasketNotFound: "This basket no longer exists.",
  InvalidShares: "Enter a valid BasketToken amount.",
  InvalidConversionPreset: "The conversion preset changed. Request a new quote.",
  InvalidPackedAmounts:
    "The basket requires a valid amount for each constituent. Review a new quote.",
  InsufficientSpendableBalance: "This wallet no longer has enough spendable BasketToken shares.",
  MaximumInputExceeded: "An underlying input moved above your selected slippage limit.",
  MinimumOutputNotMet: "An underlying output moved below your selected slippage limit.",
  ActionPaused: "This basket operation is currently paused.",
  InsufficientVaultBalance: "The basket vault cannot satisfy the requested redemption.",
  InsufficientTransferReceived: "An underlying transferred less than the protocol required.",
  BasketNotActive: "This basket cannot currently increase exposure.",
};

function findHexData(error: unknown): Hex | null {
  if (!(error instanceof BaseError)) return null;
  const revert = error.walk(
    (candidate) =>
      candidate instanceof ContractFunctionRevertedError || candidate instanceof RawContractError
  );
  if (revert instanceof ContractFunctionRevertedError) return revert.raw ?? null;
  if (revert instanceof RawContractError) {
    return (typeof revert.data === "string" ? revert.data : revert.data?.data) ?? null;
  }
  return null;
}

export function describeBasketError(error: unknown): string {
  const data = findHexData(error);
  if (data) {
    for (const abi of [
      staticsBasketErrorAbi,
      staticsBasketWalletTokenAbi,
      staticsBasketConversionErrorAbi,
    ]) {
      try {
        const decoded = decodeErrorResult({ abi, data });
        const message =
          basketErrorMessages[decoded.errorName] ?? "The protocol rejected this action.";
        return `${message} (${decoded.errorName})`;
      } catch {
        // Try the next protocol error ABI.
      }
    }
  }
  const message = error instanceof Error ? error.message : "The wallet request failed.";
  const transportFailure = describeTransportFailure(message);
  if (transportFailure) return transportFailure;
  const known = Object.entries(basketErrorMessages).find(([name]) => message.includes(name));
  if (known) return `${known[1]} (${known[0]})`;
  if (/rejected|denied|4001/i.test(message)) return "The wallet request was rejected.";
  return message;
}

export function validateBasketSimulation(
  functionName: "mint" | "redeem" | "redeemImpaired",
  result: Hex | undefined,
  expectedLegs: number,
  impairedLegs?: readonly boolean[]
): readonly bigint[] {
  if (!result) throw new Error(`The basket ${functionName} simulation returned no result.`);
  const amounts =
    functionName === "redeemImpaired"
      ? decodeFunctionResult({ abi: phaseTwoExitAbi, functionName, data: result })
      : decodeFunctionResult({ abi: staticsAbi, functionName, data: result });
  if (
    amounts.length !== expectedLegs ||
    amounts.some((amount, index) => (impairedLegs?.[index] ? amount !== 0n : amount <= 0n))
  ) {
    throw new Error(`The basket ${functionName} simulation returned invalid underlying amounts.`);
  }
  return amounts;
}
