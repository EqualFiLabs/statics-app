import { BasketStatus, staticsLendingErrorAbi } from "@statics-protocol/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ContractFunctionRevertedError,
  encodeErrorResult,
  type Address,
  type PublicClient,
} from "viem";

import type { BasketRecord } from "@/lib/baskets/baskets";
import type { DollarDeployment } from "@/lib/dollar/deployment";
import {
  deriveLoanActionAvailability,
  describeLoanError,
  hasExtensionExcess,
  isCurrentBorrowQuote,
  isCurrentExtensionQuote,
  loadBorrowQuote,
  loadExtensionQuote,
  loadLoanCatalog,
  loanTimeline,
  readBorrowDestination,
  validateExtensionGrossAmounts,
} from "@/lib/loans/loans";

const mocks = vi.hoisted(() => ({
  loadBasketCatalog: vi.fn(),
  loadRecoverableLoanIds: vi.fn(),
  loadWalletLoanIds: vi.fn(),
}));

vi.mock("@/lib/baskets/baskets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/baskets/baskets")>();
  return { ...actual, loadBasketCatalog: mocks.loadBasketCatalog };
});

vi.mock("@/lib/indexer/statics", () => ({
  loadRecoverableLoanIds: mocks.loadRecoverableLoanIds,
  loadWalletLoanIds: mocks.loadWalletLoanIds,
}));

const wallet = "0x0000000000000000000000000000000000000001" as Address;
const borrower = "0x0000000000000000000000000000000000000099" as Address;
const diamond = "0x0000000000000000000000000000000000000002" as Address;
const basketToken = "0x0000000000000000000000000000000000000003" as Address;
const asset = "0x0000000000000000000000000000000000000004" as Address;
const secondAsset = "0x1FBE1a0e43594b3455993B5dE5Fd0A7A266298d0" as Address;

const basket = {
  basketId: 0n,
  name: "Reserve Basket",
  symbol: "RSV",
  token: {
    address: basketToken,
    name: "Reserve Basket",
    symbol: "RSV",
    decimals: 18,
    metadataAvailable: true,
  },
  creator: wallet,
  status: BasketStatus.Active,
  totalSupply: 100n,
  walletBalance: 0n,
  spendableBalance: 0n,
  constituents: [
    {
      token: {
        address: asset,
        name: "Asset",
        symbol: "AST",
        decimals: 6,
        metadataAvailable: true,
      },
      impaired: false,
      bundleAmount: 1_000_000n,
      vaultBalance: 100_000_000n,
      walletBalance: 20_000_000n,
      allowance: 10_000_000n,
    },
    {
      token: {
        address: secondAsset,
        name: "Second Asset",
        symbol: "TWO",
        decimals: 18,
        metadataAvailable: true,
      },
      impaired: true,
      bundleAmount: 1n,
      vaultBalance: 100n,
      walletBalance: 20n,
      allowance: 10n,
    },
  ],
  mintFeeTiers: [],
  redemptionFeeTiers: [],
  flashFeeBps: 0,
  originationFeeBps: 100,
  extensionFeeBps: 25,
  ltvBps: 9_000,
  loanDuration: 86_400,
  recoveryPenaltyBps: 500,
} satisfies BasketRecord;

const deployment = {
  chainId: 31_337,
  deploymentStartBlock: 1n,
  protocolCommit: "a".repeat(40),
  source: "development-environment",
  wethProfileId: 1n,
  contracts: {
    diamond,
    core: diamond,
    gateway: diamond,
    dollar: diamond,
    risk: diamond,
    weth: diamond,
    oracle: diamond,
  },
  runtimeCodeHashes: {
    diamond: `0x${"11".repeat(32)}`,
    core: `0x${"11".repeat(32)}`,
    gateway: `0x${"11".repeat(32)}`,
    dollar: `0x${"11".repeat(32)}`,
    risk: `0x${"11".repeat(32)}`,
    weth: `0x${"11".repeat(32)}`,
    oracle: `0x${"11".repeat(32)}`,
  },
} satisfies DollarDeployment;

describe("loan lifecycle state", () => {
  it("explains the wallet borrower authorization error from revert data", () => {
    const data = encodeErrorResult({
      abi: staticsLendingErrorAbi,
      errorName: "UnauthorizedBorrower",
      args: [9n, wallet],
    });
    const error = new ContractFunctionRevertedError({ abi: [], data, functionName: "extend" });
    expect(describeLoanError(error)).toBe(
      "Only the borrowing wallet can extend this loan. (UnauthorizedBorrower)"
    );
  });

  it("explains invalid packed extension fees from revert data", () => {
    const data = encodeErrorResult({
      abi: staticsLendingErrorAbi,
      errorName: "InvalidPackedAmounts",
    });
    const error = new ContractFunctionRevertedError({ abi: [], data, functionName: "extend" });
    expect(describeLoanError(error)).toBe(
      "The extension requires a valid amount for each principal asset. Review a new quote. (InvalidPackedAmounts)"
    );
  });

  it("accepts only the supported borrow destination hint", () => {
    expect(readBorrowDestination("liquidity")).toBe("liquidity");
    expect(readBorrowDestination(["wallet", "liquidity"])).toBe("wallet");
    expect(readBorrowDestination("somewhere-else")).toBe("wallet");
  });
  beforeEach(() => {
    mocks.loadBasketCatalog.mockReset();
    mocks.loadRecoverableLoanIds.mockReset().mockResolvedValue([]);
    mocks.loadWalletLoanIds.mockReset().mockRejectedValue(new Error("Indexer unavailable"));
  });

  it("uses the protocol's strict maturity and recovery boundaries", () => {
    expect(loanTimeline(1_000n, 1_000n)).toBe("active");
    expect(loanTimeline(1_000n, 1_001n)).toBe("grace");
    expect(loanTimeline(1_000n, 4_600n)).toBe("grace");
    expect(loanTimeline(1_000n, 4_601n)).toBe("recoverable");
  });

  it("rejects placeholder quotes that belong to a previous selection", () => {
    const borrowQuote = {
      basketId: 1n,
      sharesIn: 10n,
      feeShares: 1n,
      collateralShares: 9n,
      debtShares: 8n,
      penaltyShares: 1n,
      assets: [asset],
      principals: [7n],
    };
    const extensionQuote = { loanId: 4n, assets: [asset], requiredFees: [2n] };

    expect(isCurrentBorrowQuote(borrowQuote, 1n, 10n)).toBe(true);
    expect(isCurrentBorrowQuote(borrowQuote, 2n, 10n)).toBe(false);
    expect(isCurrentExtensionQuote(extensionQuote, 4n)).toBe(true);
    expect(isCurrentExtensionQuote(extensionQuote, 5n)).toBe(false);
  });

  it("requires extension gross inputs to cover every exact quote amount", () => {
    expect(validateExtensionGrossAmounts([5n, 7n], [5n, 7n])).toBeNull();
    expect(validateExtensionGrossAmounts([0n], [0n])).toBeNull();
    expect(validateExtensionGrossAmounts([6n, 7n], [5n, 7n])).toBeNull();
    expect(hasExtensionExcess([6n, 7n], [5n, 7n])).toBe(true);
    expect(validateExtensionGrossAmounts([4n, 7n], [5n, 7n])).toContain(
      "below the current required fee"
    );
    expect(validateExtensionGrossAmounts([5n], [5n, 7n])).toContain("one gross");
  });

  it("sequences an exact asset approval and allows a third party to repay", () => {
    expect(
      deriveLoanActionAvailability({
        mode: "repay",
        quoteState: "ready",
        timeline: "active",
        walletOwned: false,
        requirements: [5n, 7n],
        balances: [10n, 10n],
        allowances: [5n, 6n],
      })
    ).toMatchObject({
      kind: "approve",
      approvalIndex: 1,
      label: "Repay loan",
    });
    expect(
      deriveLoanActionAvailability({
        mode: "repay",
        quoteState: "ready",
        timeline: "active",
        walletOwned: false,
        requirements: [5n, 7n],
        balances: [10n, 10n],
        allowances: [5n, 7n],
      })
    ).toMatchObject({ kind: "execute", label: "Repay loan" });
  });

  it("requires spendable wallet shares and only permits the borrower to extend", () => {
    const input = {
      mode: "borrow",
      amount: 11n,
      quoteState: "ready",
      basketStatus: BasketStatus.Active,
      availableCollateral: 10n,
    } as const;
    expect(deriveLoanActionAvailability(input).kind).toBe("blocked");
    expect(deriveLoanActionAvailability({ ...input, amount: 10n }).kind).toBe("execute");
    expect(
      deriveLoanActionAvailability({
        mode: "extend",
        quoteState: "ready",
        timeline: "active",
        walletOwned: false,
      }).kind
    ).toBe("blocked");
  });

  it("blocks premature recovery and extension after maturity", () => {
    expect(
      deriveLoanActionAvailability({
        mode: "recover",
        quoteState: "ready",
        timeline: "grace",
        walletOwned: false,
      })
    ).toMatchObject({ kind: "blocked", label: "Recovery unavailable" });
    expect(
      deriveLoanActionAvailability({
        mode: "extend",
        quoteState: "ready",
        timeline: "grace",
        walletOwned: true,
      })
    ).toMatchObject({ kind: "blocked", label: "Extension unavailable" });
  });

  it("loads loans with an impaired constituent whose token reads are unavailable", async () => {
    mocks.loadBasketCatalog.mockResolvedValue({ baskets: [basket], warning: null });
    mocks.loadRecoverableLoanIds.mockResolvedValue([3n]);

    const getContractEvents = vi.fn(async ({ eventName }) =>
      eventName === "LoanOriginated" ? [{ args: { loanId: 1n } }] : []
    );
    const readContract = vi.fn(
      async ({
        functionName,
        args,
        address,
      }: {
        functionName: string;
        args?: readonly unknown[];
        address: Address;
      }) => {
        if (address.toLowerCase() === secondAsset.toLowerCase())
          throw new Error("Impaired token read failed");
        if (functionName === "recoveryGracePeriod") return 3_600n;
        if (functionName === "loan") {
          const loanId = args?.[0] as bigint;
          return {
            borrower: loanId === 1n ? wallet : borrower,
            basketId: 0n,
            collateralShares: 90n,
            debtShares: 80n,
            penaltyShares: 5n,
            feeShares: 1n,
            maturity: loanId === 3n ? 1_000n : 6_000n,
            assets: [asset, secondAsset.toLowerCase()],
            principals: [75n, 65n],
          };
        }
        if (functionName === "balanceOf") return 100n;
        if (functionName === "allowance") return 50n;
        throw new Error(`Unexpected read ${functionName}`);
      }
    );
    const catalog = await loadLoanCatalog(
      {
        getContractEvents,
        readContract,
        getBlock: vi.fn().mockResolvedValue({ number: 100n, timestamp: 5_000n }),
      } as unknown as PublicClient,
      deployment,
      wallet,
      2n
    );

    expect(catalog.ownedLoans.map((loan) => loan.loanId)).toEqual([1n]);
    expect(catalog.ownedLoans[0]?.assets.map((loanAsset) => loanAsset.token.address)).toEqual([
      asset,
      secondAsset,
    ]);
    expect(catalog.publicRecoverableLoans.map((loan) => loan.loanId)).toEqual([3n]);
    expect(catalog.ownedLoans[0]?.assets.map((item) => item.repaymentAmount)).toEqual([75n, 0n]);
    expect(catalog.requestedLoan).toMatchObject({ loanId: 2n, borrower, walletOwned: false });
    expect(catalog.requestedLoan?.assets).toMatchObject([
      { principal: 75n, repaymentAmount: 75n, walletBalance: 100n, allowance: 50n },
      { principal: 65n, repaymentAmount: 0n, walletBalance: 0n, allowance: 0n },
    ]);
    expect(
      readContract.mock.calls.some(
        ([request]) => request.address.toLowerCase() === secondAsset.toLowerCase()
      )
    ).toBe(false);
    expect(getContractEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        address: diamond,
        args: { borrower: wallet },
        fromBlock: 1n,
        toBlock: 100n,
      })
    );
  });

  it("loads an explicit loan ID when log and indexer discovery are unavailable", async () => {
    mocks.loadBasketCatalog.mockResolvedValue({ baskets: [basket], warning: null });
    mocks.loadRecoverableLoanIds.mockRejectedValue(new Error("Recovery index unavailable"));
    const readContract = vi.fn(async ({ functionName, args, blockNumber }) => {
      expect(blockNumber).toBe(100n);
      if (functionName === "recoveryGracePeriod") return 3_600n;
      if (functionName === "loan") {
        expect(args).toEqual([9n]);
        return {
          borrower,
          basketId: 0n,
          collateralShares: 90n,
          debtShares: 80n,
          penaltyShares: 5n,
          feeShares: 1n,
          maturity: 6_000n,
          assets: [asset],
          principals: [75n],
        };
      }
      if (functionName === "balanceOf") return 100n;
      if (functionName === "allowance") return 50n;
      throw new Error(`Unexpected read ${functionName}`);
    });
    const catalog = await loadLoanCatalog(
      {
        getContractEvents: vi.fn().mockRejectedValue(new Error("Range unavailable")),
        readContract,
        getBlock: vi.fn().mockResolvedValue({ number: 100n, timestamp: 5_000n }),
      } as unknown as PublicClient,
      deployment,
      wallet,
      9n
    );
    expect(mocks.loadWalletLoanIds).toHaveBeenCalledWith(wallet);
    expect(catalog.requestedLoan).toMatchObject({ loanId: 9n, borrower, walletOwned: false });
    expect(catalog.warnings.join(" ")).toContain(
      "Wallet loan discovery is temporarily unavailable."
    );
  });

  it("preserves canonical addresses across multi-asset borrow and extension quotes", async () => {
    const publicClient = {
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "quoteBorrow") {
          return {
            feeShares: 1n,
            collateralShares: 99n,
            debtShares: 90n,
            penaltyShares: 5n,
            assets: [asset, secondAsset],
            principals: [45n, 45n],
          };
        }
        if (functionName === "quoteExtension") {
          return [
            [asset, secondAsset],
            [2n, 3n],
          ] as const;
        }
        throw new Error(`Unexpected read ${functionName}`);
      }),
    } as unknown as PublicClient;

    await expect(loadBorrowQuote(publicClient, deployment, 0n, 100n)).resolves.toMatchObject({
      assets: [asset, secondAsset],
    });
    await expect(loadExtensionQuote(publicClient, deployment, 1n)).resolves.toEqual({
      loanId: 1n,
      assets: [asset, secondAsset],
      requiredFees: [2n, 3n],
    });
  });

  it("fails closed when an active loan read fails for a reason other than closure", async () => {
    mocks.loadBasketCatalog.mockResolvedValue({ baskets: [basket], warning: null });
    const publicClient = {
      getContractEvents: vi.fn(async ({ eventName }: { eventName: string }) =>
        eventName === "LoanOriginated" ? [{ args: { loanId: 8n } }] : []
      ),
      getBlock: vi.fn().mockResolvedValue({ number: 100n, timestamp: 5_000n }),
      readContract: vi.fn().mockRejectedValue(new Error("RPC unavailable")),
    } as unknown as PublicClient;

    await expect(loadLoanCatalog(publicClient, deployment, wallet)).rejects.toThrow(
      "RPC unavailable"
    );
  });
});
