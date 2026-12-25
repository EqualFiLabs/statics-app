import { describe, expect, it, vi } from "vitest";

import {
  deriveBasketActionAvailability,
  describeBasketError,
  loadBasketCatalog,
  maximumWithSlippage,
  minimumWithSlippage,
  parseSlippageBps,
  validateBasketSimulation,
} from "@/lib/baskets/baskets";
import { BasketStatus, staticsAbi } from "@statics-protocol/sdk";
import { staticsBasketWalletTokenAbi } from "@statics-protocol/sdk/basket-wallet";
import {
  ContractFunctionRevertedError,
  encodeErrorResult,
  encodeFunctionResult,
  type Address,
  type PublicClient,
} from "viem";
import type { DollarDeployment } from "@/lib/dollar/deployment";

const constituent = (walletBalance: bigint, allowance: bigint) => ({
  walletBalance,
  allowance,
});
const diamond = "0x0000000000000000000000000000000000000010";
const basketToken = "0x0000000000000000000000000000000000000020";
const asset = "0x0000000000000000000000000000000000000030";
const hash = `0x${"11".repeat(32)}` as const;

describe("basket action safety", () => {
  it("reports a wallet share lock that changed before redemption", () => {
    const data = encodeErrorResult({
      abi: staticsBasketWalletTokenAbi,
      errorName: "InsufficientSpendableBalance",
      args: [basketToken, 8n, 4n],
    });
    const error = new ContractFunctionRevertedError({
      abi: staticsAbi,
      data,
      functionName: "redeem",
    });
    expect(describeBasketError(error)).toBe(
      "This wallet no longer has enough spendable BasketToken shares. (InsufficientSpendableBalance)"
    );
  });

  it("applies rounded receiver and caller bounds", () => {
    expect(maximumWithSlippage(101n, 50)).toBe(102n);
    expect(minimumWithSlippage(101n, 50)).toBe(100n);
    expect(parseSlippageBps("0.50")).toBe(50);
    expect(parseSlippageBps("5.01")).toBeNull();
  });

  it("presents underlying approvals sequentially", () => {
    const availability = deriveBasketActionAvailability({
      mode: "mint",
      amount: 1n,
      status: BasketStatus.Active,
      quoteState: "ready",
      slippageBps: 50,
      walletBalance: 0n,
      spendableBalance: 0n,
      constituents: [constituent(200n, 200n), constituent(300n, 0n)],
      quoteAmounts: [100n, 200n],
    });
    expect(availability).toMatchObject({
      kind: "approve",
      approvalIndex: 1,
      executable: true,
    });
  });

  it("blocks exposure increases outside active lifecycle", () => {
    expect(
      deriveBasketActionAvailability({
        mode: "mint",
        amount: 1n,
        status: BasketStatus.ExitOnly,
        quoteState: "ready",
        slippageBps: 50,
        walletBalance: 0n,
        spendableBalance: 0n,
        constituents: [constituent(200n, 200n)],
        quoteAmounts: [100n],
      })
    ).toMatchObject({ kind: "blocked", label: "Mint unavailable" });
  });

  it("allows bounded redemptions from non-active states", () => {
    expect(
      deriveBasketActionAvailability({
        mode: "redeem",
        amount: 1n,
        status: BasketStatus.Quarantined,
        quoteState: "ready",
        slippageBps: 50,
        walletBalance: 1n,
        spendableBalance: 1n,
        constituents: [],
        quoteAmounts: [100n],
      })
    ).toMatchObject({ kind: "execute", label: "Redeem basket" });
  });

  it("rejects successful simulations with zero underlying results", () => {
    const result = encodeFunctionResult({
      abi: staticsAbi,
      functionName: "redeem",
      result: [0n],
    });
    expect(() => validateBasketSimulation("redeem", result, 1)).toThrow(
      "invalid underlying amounts"
    );
  });

  it("blocks locked shares and accepts exactly the spendable wallet balance", () => {
    const input = {
      mode: "redeem",
      status: BasketStatus.Active,
      quoteState: "ready",
      slippageBps: 50,
      walletBalance: 10n,
      spendableBalance: 3n,
      constituents: [],
      quoteAmounts: [10n],
    } as const;
    expect(deriveBasketActionAvailability({ ...input, amount: 4n })).toMatchObject({
      kind: "blocked",
      executable: false,
    });
    expect(deriveBasketActionAvailability({ ...input, amount: 3n })).toMatchObject({
      kind: "execute",
      executable: true,
    });
  });

  it("accepts zero outputs only for marked impaired constituents", () => {
    const input = {
      mode: "redeem",
      amount: 1n,
      status: BasketStatus.ExitOnly,
      quoteState: "ready",
      slippageBps: 50,
      walletBalance: 1n,
      spendableBalance: 1n,
      constituents: [],
      quoteAmounts: [10n, 0n],
    } as const;
    expect(deriveBasketActionAvailability(input).kind).toBe("blocked");
    expect(deriveBasketActionAvailability({ ...input, impairedLegs: [false, true] }).kind).toBe(
      "execute"
    );
  });

  it("loads basket exits without event history or impaired token wallet reads", async () => {
    const deployment = {
      chainId: 31_337,
      deploymentStartBlock: 1n,
      wethProfileId: 1n,
      protocolCommit: "a".repeat(40),
      source: "development-environment",
      contracts: {
        diamond,
        core: diamond,
        gateway: diamond,
        dollar: asset,
        risk: diamond,
        weth: diamond,
        oracle: diamond,
      },
      runtimeCodeHashes: {
        diamond: hash,
        core: hash,
        gateway: hash,
        dollar: hash,
        risk: hash,
        weth: hash,
        oracle: hash,
      },
    } satisfies DollarDeployment;
    const impairment = vi.fn().mockReturnValue(true);
    const wallet = "0x0000000000000000000000000000000000000040";
    const publicClient = {
      getBlockNumber: async () => 100n,
      getContractEvents: vi.fn(),
      readContract: vi.fn(
        async ({ address, functionName }: { address: Address; functionName: string }) => {
          if (functionName === "basketCount") return 1n;
          if (functionName === "basket") {
            return {
              token: basketToken,
              creator: diamond,
              status: BasketStatus.Active,
              assets: [asset],
              bundleAmounts: [1n],
              mintFeeTiers: [],
              redemptionFeeTiers: [],
              flashFeeBps: 0,
              originationFeeBps: 0,
              extensionFeeBps: 0,
              ltvBps: 0,
              loanDuration: 1,
            };
          }
          if (functionName === "name") {
            if (address === asset) throw new Error("missing");
            return "Local Basket";
          }
          if (functionName === "symbol") {
            if (address === asset) throw new Error("missing");
            return "LOCAL";
          }
          if (functionName === "decimals") {
            if (address === asset) throw new Error("missing");
            return 18;
          }
          if (functionName === "totalSupply") return 10n;
          if (functionName === "isBasketAssetImpaired") return impairment();
          if (functionName === "vaultBalance") return 5n;
          if (functionName === "balanceOf" && address === basketToken) return 3n;
          if (functionName === "spendableBalanceOf" && address === basketToken) return 3n;
          if (address === asset && ["balanceOf", "allowance"].includes(functionName))
            throw new Error("Token wallet reads reverted");
          throw new Error(`Unexpected read ${functionName}`);
        }
      ),
    } as unknown as PublicClient;

    const catalog = await loadBasketCatalog(publicClient, deployment, wallet);
    expect(catalog.warning).toBeNull();
    expect(publicClient.getContractEvents).not.toHaveBeenCalled();
    expect(catalog.baskets[0].name).toBe("Local Basket");
    expect(catalog.baskets[0].constituents[0]).toMatchObject({
      vaultBalance: 5n,
      impaired: true,
      walletBalance: null,
      allowance: null,
      token: { address: asset, metadataAvailable: false, decimals: 18 },
    });
    expect(publicClient.readContract).not.toHaveBeenCalledWith(
      expect.objectContaining({ address: asset, functionName: "balanceOf" })
    );
    expect(publicClient.readContract).not.toHaveBeenCalledWith(
      expect.objectContaining({ address: asset, functionName: "allowance" })
    );
    impairment.mockReturnValue(false);
    await expect(loadBasketCatalog(publicClient, deployment, wallet)).rejects.toThrow(
      "Token wallet reads reverted"
    );
  });
});
