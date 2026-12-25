import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
} from "viem";

import { staticsBasketHolderRewardsAbi } from "@statics-protocol/sdk/basket-wallet";

import { BasketWalletRewards } from "@/components/rewards/BasketWalletRewards";
import type { ProtocolTransactionRequest } from "@/lib/protocol/transactions";
import { fireEvent, render, screen, waitFor } from "@/test/render";

const mocks = vi.hoisted(() => ({
  wallet: "0x1000000000000000000000000000000000000000",
  diamond: "0x2000000000000000000000000000000000000000",
  asset: "0x3000000000000000000000000000000000000000",
  send: vi.fn(),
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
    sendEvmTransaction: mocks.send,
  }),
}));
vi.mock("wagmi", () => ({
  usePublicClient: () => ({ getBlockNumber: async () => 21n, readContract: mocks.read }),
  useWalletClient: () => ({ data: {} }),
}));
vi.mock("@/lib/baskets/rewards", () => ({ loadBasketRewardSummary: mocks.load }));
vi.mock("@/lib/dollar/deployment", () => ({ verifyDollarDeployment: mocks.verify }));
vi.mock("@/lib/protocol/transactions", () => ({ executeProtocolTransaction: mocks.execute }));

const earned = 7_500_000n;
const amount = (position: number, symbol: string, value: bigint, impaired = false) => ({
  token: {
    address: `0x${(position + 32).toString(16).padStart(40, "0")}`,
    symbol,
    decimals: 6,
    metadataAvailable: !impaired,
  },
  position,
  impaired,
  amount: value,
});
const share = amount(0, "BASK", 0n);
const usdG = {
  ...amount(1, "USDG", earned),
  token: { ...amount(1, "USDG", earned).token, address: mocks.asset },
};
const rewardEntry = {
  basketId: 3n,
  basketName: "Example Basket",
  basketSymbol: "BASK",
  decimals: 18,
  walletShares: 0n,
  eligibleShares: 0n,
  pendingShares: 0n,
  eligibleAt: 0n,
};

function payout(values: readonly bigint[]) {
  return encodeFunctionResult({
    abi: staticsBasketHolderRewardsAbi,
    functionName: "claimBasketHolderRewards",
    result: values,
  });
}

describe("wallet BasketToken rewards", () => {
  beforeEach(() => {
    mocks.execute.mockReset().mockResolvedValue(undefined);
    mocks.verify.mockReset().mockResolvedValue(undefined);
    mocks.read.mockReset().mockResolvedValue(earned);
    mocks.send.mockReset().mockResolvedValue(`0x${"1".repeat(64)}`);
    mocks.load.mockReset().mockResolvedValue({
      thirdPartyClaimsAllowed: true,
      entries: [{ ...rewardEntry, amounts: [share, usdG] }],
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
      functionName: "claimBasketHolderRewards",
      args: [3n, 2],
    });

    expect(() => request.validateSimulation?.(payout([0n, earned]))).not.toThrow();
    expect(() => request.validateSimulation?.(payout([earned, 0n]))).toThrow("payouts changed");
    expect(() => request.validateSimulation?.(payout([0n, earned, 0n]))).toThrow("payouts changed");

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

  it("claims healthy assets through bit 16 with separate payouts, omitting frozen and zero-amount positions", async () => {
    const frozen = amount(1, "FROZEN", 900n, true);
    const last = amount(16, "ALT", 4_000_000n);
    const earningShare = { ...share, amount: 2_000_000n };
    const amounts = [
      earningShare,
      frozen,
      ...Array.from({ length: 14 }, (_, index) => amount(index + 2, "IDLE", 0n)),
      last,
    ];
    mocks.load.mockResolvedValue({
      thirdPartyClaimsAllowed: true,
      entries: [{ ...rewardEntry, amounts }],
    });
    mocks.read.mockImplementation(async ({ functionName, args }) =>
      functionName === "isBasketAssetImpaired"
        ? false
        : amounts.find(({ token }) => token.address === args[2])?.amount
    );
    const selected = amounts.map(({ position, amount }) =>
      position === 0 || position === 16 ? amount : 0n
    );
    mocks.execute.mockImplementation(async (request) => {
      request.validateSimulation?.(payout(selected));
      await request.sendTransaction({
        wallet: request.wallet,
        chainId: request.chainId,
        to: request.to,
        data: request.data,
        gasLimit: 1n,
        presentation: {
          action: request.label,
          description: request.amount,
          buttonText: "Claim",
          contractName: "Statics protocol",
        },
      });
    });
    render(<BasketWalletRewards />);
    const all = await screen.findByRole("button", { name: "Claim all eligible rewards" });
    expect(screen.getByText("Impaired asset. You can retry this claim separately.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry FROZEN claim" })).toBeEnabled();
    fireEvent.click(all);
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    const request = mocks.execute.mock.calls[0][0];
    expect(request.amount).toBe("2 BASK, 4 ALT");
    expect(decodeFunctionData({ abi: staticsBasketHolderRewardsAbi, data: request.data })).toEqual({
      functionName: "claimBasketHolderRewards",
      args: [3n, 65_537],
    });
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ data: request.data }));
    expect(() =>
      request.validateSimulation?.(payout([selected[0], 1n, ...selected.slice(2)]))
    ).toThrow("payouts changed");
    expect(mocks.read).not.toHaveBeenCalledWith(
      expect.objectContaining({
        functionName: "basketHolderEarned",
        args: [3n, mocks.wallet, frozen.token.address],
      })
    );
  });

  it("stops an atomic grouped claim on simulation failure and lets the wallet retry one position", async () => {
    const second = amount(2, "ALT", 4_000_000n);
    mocks.load.mockResolvedValue({
      thirdPartyClaimsAllowed: true,
      entries: [{ ...rewardEntry, amounts: [share, usdG, second] }],
    });
    mocks.read.mockImplementation(async ({ functionName, args }) =>
      functionName === "isBasketAssetImpaired"
        ? false
        : args[2] === usdG.token.address
          ? earned
          : second.amount
    );
    mocks.execute.mockRejectedValueOnce(new Error("A payout could not be transferred."));
    render(<BasketWalletRewards />);
    fireEvent.click(await screen.findByRole("button", { name: "Claim all eligible rewards" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A payout could not be transferred."
    );
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.execute.mock.calls[0][0].data.slice(0, 10)).toBe("0x14fdd1c8");
    fireEvent.click(screen.getByRole("button", { name: "Claim USDG" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(2));
    const individual = mocks.execute.mock.calls[1][0];
    expect(
      decodeFunctionData({ abi: staticsBasketHolderRewardsAbi, data: individual.data }).args
    ).toEqual([3n, 2]);
    expect(() => individual.validateSimulation?.(payout([0n, earned, 0n]))).not.toThrow();
  });

  it("allows an individually simulated retry of prior credit for an impaired asset", async () => {
    const frozen = amount(2, "FROZEN", 900n, true);
    mocks.load.mockResolvedValue({
      thirdPartyClaimsAllowed: true,
      entries: [{ ...rewardEntry, amounts: [share, usdG, frozen] }],
    });
    mocks.read.mockResolvedValue(frozen.amount);
    render(<BasketWalletRewards />);
    const retry = await screen.findByRole("button", { name: "Retry FROZEN claim" });
    expect(
      screen.queryByRole("button", { name: "Claim all eligible rewards" })
    ).not.toBeInTheDocument();
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(1));
    const request = mocks.execute.mock.calls[0][0];
    expect(
      decodeFunctionData({ abi: staticsBasketHolderRewardsAbi, data: request.data }).args
    ).toEqual([3n, 4]);
    expect(request.amount).toBe("900 base units of FROZEN");
    expect(() => request.validateSimulation?.(payout([0n, 0n, frozen.amount]))).not.toThrow();
  });
});
