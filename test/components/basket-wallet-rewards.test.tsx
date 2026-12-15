import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics } from "viem";

import { staticsBasketHolderRewardsAbi } from "@statics-protocol/sdk/basket-wallet";

import { BasketWalletRewards } from "@/components/rewards/BasketWalletRewards";
import type { ProtocolTransactionRequest } from "@/lib/protocol/transactions";
import { fireEvent, render, screen, waitFor } from "@/test/render";

const mocks = vi.hoisted(() => ({
  wallet: "0x1000000000000000000000000000000000000000",
  diamond: "0x2000000000000000000000000000000000000000",
  asset: "0x3000000000000000000000000000000000000000",
  load: vi.fn(),
  verify: vi.fn(),
  execute: vi.fn<(_: ProtocolTransactionRequest) => Promise<void>>(),
  read: vi.fn(),
}));

vi.mock("@/components/protocol/ProtocolAvailability", () => ({
  useProtocolSurface: () => ({
    available: true,
    deployment: {
      chainId: 4663,
      protocolCommit: "a".repeat(40),
      contracts: { diamond: mocks.diamond },
    },
  }),
}));
vi.mock("@/providers/wallet-context", () => ({
  useWalletState: () => ({
    status: "ready",
    address: mocks.wallet,
    isTargetChain: true,
    sendEvmTransaction: vi.fn(),
  }),
}));
vi.mock("wagmi", () => ({
  usePublicClient: () => ({ readContract: mocks.read }),
  useWalletClient: () => ({ data: {} }),
}));
vi.mock("@/lib/baskets/rewards", () => ({ loadBasketRewardSummary: mocks.load }));
vi.mock("@/lib/dollar/deployment", () => ({ verifyDollarDeployment: mocks.verify }));
vi.mock("@/lib/protocol/transactions", () => ({ executeProtocolTransaction: mocks.execute }));

const earned = 7_500_000n;

describe("wallet BasketToken rewards", () => {
  beforeEach(() => {
    mocks.execute.mockReset().mockResolvedValue(undefined);
    mocks.verify.mockReset().mockResolvedValue(undefined);
    mocks.read.mockReset().mockResolvedValue(earned);
    mocks.load.mockReset().mockResolvedValue({
      thirdPartyClaimsAllowed: true,
      entries: [
        {
          basketId: 3n,
          basketName: "Example Basket",
          basketSymbol: "BASK",
          decimals: 18,
          walletShares: 0n,
          eligibleShares: 0n,
          pendingShares: 0n,
          eligibleAt: 0n,
          amounts: [
            {
              token: { address: mocks.asset, symbol: "USDG", decimals: 6, metadataAvailable: true },
              amount: earned,
            },
          ],
        },
      ],
    });
  });

  it("offers historical credit at zero balance and binds the claim to one asset and the wallet", async () => {
    render(<BasketWalletRewards />);
    expect(await screen.findByText("7.5")).toBeVisible();
    expect(screen.getByText("Eligible 0 BASK")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Claim USDG" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(1));
    const request = mocks.execute.mock.calls[0][0];
    expect(request.wallet).toBe(mocks.wallet);
    expect(request.to).toBe(mocks.diamond);
    expect(decodeFunctionData({ abi: staticsBasketHolderRewardsAbi, data: request.data })).toEqual({
      functionName: "claimBasketHolderReward",
      args: [3n, mocks.asset],
    });

    const receiptFrom = (account: `0x${string}`) =>
      ({
        logs: [
          {
            address: mocks.diamond,
            topics: encodeEventTopics({
              abi: staticsBasketHolderRewardsAbi,
              eventName: "BasketHolderRewardClaimed",
              args: { basketId: 3n, asset: mocks.asset as `0x${string}`, account },
            }),
            data: encodeAbiParameters([{ type: "uint256" }], [earned]),
          },
        ],
      }) as Parameters<NonNullable<ProtocolTransactionRequest["verifyConfirmation"]>>[0];
    await expect(
      request.verifyConfirmation?.(receiptFrom("0x4000000000000000000000000000000000000000"))
    ).rejects.toThrow("reviewed basket reward claim");
    await expect(
      request.verifyConfirmation?.(receiptFrom(mocks.wallet as `0x${string}`))
    ).resolves.toBeUndefined();
  });

  it("rechecks claimable credit and suppresses the transaction when already paid", async () => {
    mocks.read.mockResolvedValue(0n);
    render(<BasketWalletRewards />);
    fireEvent.click(await screen.findByRole("button", { name: "Claim USDG" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("nothing to claim");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("encodes the wallet-level third-party opt-out independently from claims", async () => {
    render(<BasketWalletRewards />);
    fireEvent.click(await screen.findByRole("button", { name: "Disable third-party claims" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(1));
    expect(
      decodeFunctionData({
        abi: staticsBasketHolderRewardsAbi,
        data: mocks.execute.mock.calls[0][0].data,
      })
    ).toEqual({
      functionName: "setBasketHolderThirdPartyClaimsAllowed",
      args: [false],
    });
  });
});
