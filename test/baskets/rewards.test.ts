import { describe, expect, it, vi } from "vitest";

import {
  loadBasketRewardSummary,
  totalRewardsByAsset,
  type BasketRewardEntry,
} from "@/lib/baskets/rewards";

import type { PublicClient } from "viem";
import type { BasketRecord } from "@/lib/baskets/baskets";
import type { DollarDeployment } from "@/lib/dollar/deployment";

const mocks = vi.hoisted(() => ({ loadBasketCatalog: vi.fn() }));
vi.mock("@/lib/baskets/baskets", () => mocks);

const token = (address: string, symbol: string) => ({
  address: address as `0x${string}`,
  name: symbol,
  symbol,
  decimals: 18,
  metadataAvailable: true,
});

const weth = token("0x0000000000000000000000000000000000000001", "WETH");
const wbtc = token("0x0000000000000000000000000000000000000002", "WBTC");

const leg = (token: typeof weth, amount: bigint, position = 0) => ({
  token,
  amount,
  position,
  impaired: false,
});

function entry(overrides: Partial<BasketRewardEntry> = {}): BasketRewardEntry {
  return {
    basketId: 1n,
    basketName: "Majors",
    basketSymbol: "MAJ",
    decimals: 18,
    walletShares: 100n,
    eligibleShares: 85n,
    pendingShares: 15n,
    eligibleAt: 1_000n,
    amounts: [leg(weth, 5n), leg(wbtc, 0n, 1)],
    ...overrides,
  };
}

describe("basket rewards", () => {
  it("sums one asset across every wallet basket", () => {
    const totals = totalRewardsByAsset([
      entry(),
      entry({
        basketId: 2n,
        amounts: [leg(weth, 7n), leg(wbtc, 3n, 1)],
      }),
    ]);

    expect(totals).toEqual([
      { token: weth, amount: 12n },
      { token: wbtc, amount: 3n },
    ]);
  });

  it("keeps assets apart across baskets rather than merging by index", () => {
    // Reward asset lists are per basket, so two baskets can report different
    // assets in different orders. Summing positionally would cross the wires.
    const totals = totalRewardsByAsset([
      entry({ amounts: [leg(weth, 4n)] }),
      entry({ basketId: 2n, amounts: [leg(wbtc, 9n)] }),
    ]);

    expect(totals).toEqual([
      { token: weth, amount: 4n },
      { token: wbtc, amount: 9n },
    ]);
  });

  it("omits assets that have earned nothing", () => {
    const totals = totalRewardsByAsset([entry({ amounts: [leg(weth, 0n)] })]);

    expect(totals).toEqual([]);
  });

  it("loads eligible and pending wallet shares and preserves claimable rewards after full exit", async () => {
    const wallet = "0x0000000000000000000000000000000000000011";
    const diamond = "0x0000000000000000000000000000000000000012";
    const ledger = "0x0000000000000000000000000000000000000013";
    const first = {
      basketId: 1n,
      name: "First",
      symbol: "ONE",
      token: weth,
      walletBalance: 0n,
      constituents: [{ token: wbtc, impaired: true }],
    } as unknown as BasketRecord;
    mocks.loadBasketCatalog.mockResolvedValue({
      baskets: [
        first,
        { ...first, token: wbtc, basketId: 2n, walletBalance: 5n },
        { ...first, basketId: 3n },
      ],
    });
    const readContract = vi.fn(async ({ functionName, args, blockNumber, address }) => {
      expect(blockNumber).toBe(12n);
      switch (functionName) {
        case "rewardLedger":
          return ledger;
        case "walletEligibility":
          expect(address).toBe(ledger);
          expect(args).toEqual([wallet]);
          return [2n, 3n, 900, 1000];
        case "basketHolderEarned":
          expect(address).toBe(diamond);
          expect(args[1]).toBe(wallet);
          return args[0] === 1n ? 7n : 0n;
        case "basketHolderThirdPartyClaimsAllowed":
          return true;
        default:
          throw new Error(`Unexpected read ${functionName}`);
      }
    });
    const result = await loadBasketRewardSummary(
      { getBlockNumber: async () => 12n, readContract } as unknown as PublicClient,
      { contracts: { diamond } } as unknown as DollarDeployment,
      wallet
    );
    expect(result.thirdPartyClaimsAllowed).toBe(true);
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({
      basketId: 1n,
      walletShares: 0n,
      amounts: [
        { token: weth, amount: 7n, position: 0, impaired: false },
        { token: wbtc, amount: 7n, position: 1, impaired: true },
      ],
    });
    expect(result.entries[1]).toMatchObject({
      basketId: 2n,
      eligibleShares: 2n,
      pendingShares: 3n,
      eligibleAt: 1_000n,
    });
  });

  it("reports no totals when no rewards exist", () => {
    expect(totalRewardsByAsset([])).toEqual([]);
  });
});
