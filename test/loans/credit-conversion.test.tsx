import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  erc20Abi,
  formatUnits,
  getAbiItem,
  keccak256,
  toFunctionSelector,
  zeroHash,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { BasketStatus, robinhoodChain, v4PoolId } from "@statics-protocol/sdk";
import { staticsBasketConversionAbi } from "@statics-protocol/sdk/basket-conversion";
import { staticsBasketCreditConversionAbi } from "@statics-protocol/sdk/basket-credit-conversion";
import { staticsWalletCreditAbi } from "@statics-protocol/sdk/basket-wallet";

import { LoansPage } from "@/components/loans/LoansPage";
import type { BasketRecord } from "@/lib/baskets/baskets";
import type { PhaseTwoManifest } from "@/lib/baskets/phase-two";
import type { DeploymentOption } from "@/lib/deployments/types";
import type { DollarDeployment } from "@/lib/dollar/deployment";
import type { LoanRecord } from "@/lib/loans/loans";
import type { ProtocolTransactionSendRequest } from "@/lib/protocol/transactions";
import { DeploymentContext } from "@/providers/deployment-context";
import { defaultWalletState, WalletContext } from "@/providers/wallet-context";
import { act, fireEvent, render, screen, waitFor } from "@/test/render";

const mocks = vi.hoisted(() => ({ catalog: vi.fn(), directBorrow: vi.fn(), client: vi.fn() }));
vi.mock("wagmi", () => ({ usePublicClient: mocks.client, useWalletClient: () => ({ data: {} }) }));
vi.mock("@/lib/dollar/deployment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dollar/deployment")>()),
  verifyDollarDeployment: vi.fn(),
}));
vi.mock("@/lib/loans/loans", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/loans/loans")>()),
  loadLoanCatalog: mocks.catalog,
  loadBorrowQuote: mocks.directBorrow,
  loadExtensionQuote: vi.fn().mockResolvedValue({ loanId: 17n, assets: [], requiredFees: [] }),
}));

const addr = (digit: string) => `0x${digit.repeat(40)}` as Address;
const borrower = addr("1");
const thirdParty = addr("2");
const diamond = addr("3");
const hook = addr("4");
const zap = addr("5");
const basketToken = addr("6");
const usdG = robinhoodChain.contracts.usdg.address;
const chainId = robinhoodChain.chainId;
const key = { currency0: usdG, currency1: basketToken, fee: 0, tickSpacing: 1, hooks: hook };
const poolId = v4PoolId(key);
const blockNumber = 99n;
const timestamp = 2_000n;
const code = "0x0102";
const identity = (address: Address) => ({ address, runtimeCodeHash: keccak256(code) });
const manifest: PhaseTwoManifest = {
  version: 1,
  chainId,
  protocolCommit: "3".repeat(40),
  deploymentBlock: "42",
  diamond: identity(diamond),
  conversionFacet: identity(addr("7")),
  creditFacet: identity(addr("8")),
  basketViewFacet: identity(addr("9")),
  redemptionFacet: identity(addr("a")),
  hook: identity(hook),
  zap: identity(zap),
  router: identity(addr("b")),
  poolManager: identity(addr("c")),
  quoter: identity(addr("d")),
  quote: identity(usdG),
  markets: [
    {
      basketId: "1",
      name: "Basket",
      symbol: "BASK",
      poolId,
      quote: usdG,
      assets: [usdG],
      pools: [null],
    },
  ],
};
const deployment = {
  chainId,
  protocolCommit: manifest.protocolCommit,
  contracts: { diamond },
  liquidity: {},
} as DollarDeployment;
const basketTokenMeta = {
  address: basketToken,
  name: "Basket",
  symbol: "BASK",
  decimals: 18,
  metadataAvailable: true,
};
const usdGMeta = {
  address: usdG,
  name: "Global Dollar",
  symbol: "USDG",
  decimals: 6,
  metadataAvailable: true,
};
const sharesIn = 10n ** 18n;
const borrowTerms = {
  feeShares: 3n,
  collateralShares: sharesIn - 3n,
  debtShares: 7n,
  penaltyShares: 1n,
  assets: [usdG],
  principals: [1_234_567n],
};
const loanId = 17n;
const loanTerm = 600;
const maturity = Number(timestamp) + loanTerm;
const onchainLoan = { ...borrowTerms, borrower, basketId: 1n, maturity };

const receipts = vi.fn();
const call = vi.fn();
const send = vi.fn();
const getBlock = vi.fn();
const readContract = vi.fn();
let approval = 0n;
let blocked = false;
let missingSelector = false;
let impaired = false;
let basketStatus: number = BasketStatus.Active;
let settlementLogs: ReturnType<typeof eventLog>[];

function view(
  address = borrower,
  phaseTwo: PhaseTwoManifest = manifest,
  walletChainId: number = chainId
) {
  return (
    <DeploymentContext.Provider
      value={{
        active: {
          phaseTwo,
          protocol: { protocol: deployment },
          descriptor: { network: "Test" },
        } as DeploymentOption,
        options: [],
        selectNetwork: () => undefined,
      }}
    >
      <WalletContext.Provider
        value={{
          ...defaultWalletState,
          status: "ready",
          address,
          chainId: walletChainId,
          isTargetChain: walletChainId === chainId,
          sendEvmTransaction: send,
        }}
      >
        <LoansPage />
      </WalletContext.Provider>
    </DeploymentContext.Provider>
  );
}

function eventLog(abi: Abi, eventName: string, args: Record<string, unknown>, address = diamond) {
  const event = getAbiItem({ abi, name: eventName });
  if (event?.type !== "event") throw new Error("Invalid event fixture.");
  const data = event.inputs.filter((item) => !item.indexed);
  return {
    address,
    topics: encodeEventTopics({ abi, eventName, args }),
    data: encodeAbiParameters(
      data,
      data.map((item) => args[item.name!])
    ),
  };
}

function getSentCall(index: number) {
  return send.mock.calls[index]?.[0] as ProtocolTransactionSendRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  approval = 0n;
  blocked = false;
  missingSelector = false;
  impaired = false;
  basketStatus = BasketStatus.Active;
  settlementLogs = [];

  getBlock.mockImplementation(async () => ({ number: blockNumber, timestamp }));
  readContract.mockImplementation(
    async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      switch (functionName) {
        case "basketConversionMarket":
          return { key, basketId: 1n, basketToken, quote: usdG, active: true };
        case "basketConversionConfiguration":
          return {
            hook,
            zap,
            router: manifest.router.address,
            poolManager: manifest.poolManager.address,
          };
        case "basket":
          return {
            status: basketStatus,
            assets: [usdG],
            token: basketToken,
            loanDuration: loanTerm,
          };
        case "facetAddress": {
          const credit = staticsBasketCreditConversionAbi.some(
            (item) => item.type === "function" && toFunctionSelector(item) === args[0]
          );
          if (credit) return missingSelector ? diamond : manifest.creditFacet!.address;
          if (
            staticsBasketConversionAbi.some(
              (item) => item.type === "function" && toFunctionSelector(item) === args[0]
            )
          )
            return manifest.conversionFacet.address;
          throw new Error("Unexpected facet lookup.");
        }
        case "protocolPoolSwapsBlocked":
          return blocked;
        case "isBasketAssetImpaired":
          return impaired;
        case "isBasketToken":
          return false;
        case "pausedActions":
          return 0n;
        case "lockedBalanceOf":
          return 0n;
        case "spendableBalanceOf":
          return sharesIn;
        case "quoteBorrow":
          return borrowTerms;
        case "quoteExtension":
          return [[usdG], [10_123n]];
        case "loan":
          return onchainLoan;
        case "decimals":
          return 6;
        case "allowance":
          return approval;
        case "balanceOf":
          return 2_000_000n;
        default:
          throw new Error(`Unexpected read ${functionName}.`);
      }
    }
  );
  mocks.client.mockReturnValue({
    getChainId: async () => chainId,
    getCode: async () => code,
    getBlock,
    getBlockNumber: async () => blockNumber,
    readContract,
    call,
    waitForTransactionReceipt: receipts,
    estimateGas: async () => 70_000n,
  });
  mocks.catalog.mockImplementation(async (_client, _deployment, payer, requestedId) => {
    const basket: BasketRecord = {
      basketId: 1n,
      name: "Basket",
      symbol: "BASK",
      token: basketTokenMeta,
      creator: borrower,
      status: basketStatus,
      loanDuration: loanTerm,
      totalSupply: sharesIn,
      spendableBalance: sharesIn,
      walletBalance: sharesIn,
      constituents: [
        {
          token: usdGMeta,
          impaired,
          bundleAmount: 1n,
          vaultBalance: 3_000_000n,
          walletBalance: 2_000_000n,
          allowance: 2_000_000n,
        },
      ],
      mintFeeTiers: [],
      redemptionFeeTiers: [],
      flashFeeBps: 0,
      originationFeeBps: 10,
      extensionFeeBps: 30,
      ltvBps: 3_000,
      recoveryPenaltyBps: 10,
    };
    const owned = payer === borrower;
    const loan: LoanRecord = {
      loanId,
      basket,
      borrower,
      collateralShares: borrowTerms.collateralShares,
      debtShares: borrowTerms.debtShares,
      feeShares: borrowTerms.feeShares,
      penaltyShares: borrowTerms.penaltyShares,
      maturity: BigInt(maturity),
      recoverableAt: BigInt(maturity) + 3_600n,
      walletOwned: owned,
      timeline: "active",
      assets: [
        {
          token: usdGMeta,
          principal: borrowTerms.principals[0],
          repaymentAmount: impaired ? 0n : borrowTerms.principals[0],
          walletBalance: 2_000_000n,
          allowance: 2_000_000n,
        },
      ],
    };
    return {
      baskets: [basket],
      ownedLoans: owned ? [loan] : [],
      publicRecoverableLoans: [],
      requestedLoan: requestedId === loanId ? loan : undefined,
      currentTimestamp: timestamp,
      currentBlock: blockNumber,
      warnings: [],
    };
  });
  mocks.directBorrow.mockResolvedValue({ ...borrowTerms, basketId: 1n, sharesIn });
  call.mockImplementation(async ({ to, data }: { to: Address; data: Hex }) => {
    if (to === usdG)
      return {
        data: encodeFunctionResult({ abi: erc20Abi, functionName: "approve", result: true }),
      };
    const decoded = decodeFunctionData({ abi: staticsBasketCreditConversionAbi, data });
    const result =
      decoded.functionName === "borrowToQuote"
        ? ([loanId, borrowTerms.principals[0]] as const)
        : decoded.functionName === "extendWithQuote"
          ? 10_123n
          : impaired
            ? 0n
            : borrowTerms.principals[0];
    return {
      data: encodeFunctionResult({
        abi: staticsBasketCreditConversionAbi,
        functionName: decoded.functionName,
        result,
      }),
    };
  });
  send.mockImplementation(async ({ to, data }: ProtocolTransactionSendRequest) => {
    if (to === usdG) {
      const decoded = decodeFunctionData({ abi: erc20Abi, data });
      if (decoded.functionName !== "approve") throw new Error("Unexpected USDG request.");
      const [spender, amount] = decoded.args;
      expect(spender).toBe(zap);
      approval = amount;
    }
    return zeroHash;
  });
  receipts.mockImplementation(async () => ({
    status: "success",
    transactionHash: zeroHash,
    blockNumber,
    logs: settlementLogs,
  }));
});

afterEach(() => vi.useRealTimers());

async function reviewBorrow() {
  await screen.findByRole("option", { name: "As USDG" });
  fireEvent.change(screen.getByLabelText("Receive borrowed liquidity"), {
    target: { value: "usdg" },
  });
  fireEvent.change(screen.getByLabelText(/Use as collateral/), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review USDG quote" }));
  return screen.findByRole("button", { name: "Borrow to USDG" });
}

function loanSettlement(name: string, args: Record<string, unknown>) {
  return eventLog(staticsBasketCreditConversionAbi, name, { loanId, poolId, quote: usdG, ...args });
}

describe("USDG credit on Loans", () => {
  it("keeps direct and liquidity borrowing and requires a reviewed credit facet", async () => {
    render(view(borrower, { ...manifest, creditFacet: undefined }));
    await screen.findByRole("option", { name: /BASK/ });
    expect(screen.getByRole("option", { name: "In my wallet" })).toBeVisible();
    expect(screen.getByRole("option", { name: /canonical Uniswap v4 liquidity/ })).toBeVisible();
    expect(screen.queryByRole("option", { name: "As USDG" })).toBeNull();
  });

  it("submits the exact reviewed borrow and displays the mined USDG amount", async () => {
    render(view());
    const submit = await reviewBorrow();
    expect(screen.getByText("1.234567 USDG", { selector: "dd" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Approve USDG limit" })).toBeNull();
    settlementLogs = [
      eventLog(staticsWalletCreditAbi, "LoanOriginated", {
        ...borrowTerms,
        loanId,
        borrower,
        receiver: borrower,
        basketId: 1n,
        sharesIn,
        maturity,
      }),
      loanSettlement("LoanBorrowedToQuote", { borrower, quoteAmount: 1_234_500n }),
    ];
    fireEvent.click(submit);
    expect(await screen.findByText("Received 1.2345 USDG for loan #17.")).toBeVisible();
    expect(send).toHaveBeenCalledTimes(1);
    const sent = getSentCall(0);
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ to: diamond, account: borrower, data: sent.data })
    );
    const prepared = decodeFunctionData({ abi: staticsBasketCreditConversionAbi, data: sent.data });
    expect(prepared).toMatchObject({
      functionName: "borrowToQuote",
      args: [poolId, sharesIn, expect.objectContaining({ deadline: 2_120n })],
    });
    expect(sent.presentation.description).toContain(
      `${formatUnits(prepared.args[2].limit, 6)} USDG`
    );
  });

  it("allows a third party to repay an entire loan with a capped USDG approval", async () => {
    render(view(thirdParty));
    fireEvent.click(screen.getByRole("button", { name: "repay" }));
    fireEvent.change(screen.getByLabelText("Find an open loan by ID"), { target: { value: "17" } });
    fireEvent.click(screen.getByRole("button", { name: "Find loan" }));
    fireEvent.change(await screen.findByLabelText("Repay with"), { target: { value: "usdg" } });
    fireEvent.click(screen.getByRole("button", { name: "Review USDG quote" }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve USDG limit" }));
    const submit = await screen.findByRole("button", { name: "Repay with USDG" });
    expect(send).toHaveBeenCalledTimes(1);
    const approvalCall = getSentCall(0);
    expect(approvalCall).toMatchObject({ to: usdG, wallet: thirdParty });
    expect(decodeFunctionData({ abi: erc20Abi, data: approvalCall.data })).toEqual({
      functionName: "approve",
      args: [zap, approval],
    });
    settlementLogs = [
      eventLog(staticsWalletCreditAbi, "LoanRepaid", { loanId, payer: thirdParty, borrower }),
      loanSettlement("LoanRepaidWithQuote", { payer: thirdParty, quoteAmount: 1_234_567n }),
    ];
    fireEvent.click(submit);
    expect(await screen.findByText("Paid 1.234567 USDG for loan #17.")).toBeVisible();
    const repayment = getSentCall(1);
    expect(repayment).toMatchObject({ wallet: thirdParty, to: diamond });
    expect(
      decodeFunctionData({ abi: staticsBasketCreditConversionAbi, data: repayment.data })
    ).toMatchObject({
      functionName: "repayWithQuote",
      args: [poolId, loanId, expect.objectContaining({ limit: approval })],
    });
  });

  it("shows extension only for the borrower and validates the mined maturity", async () => {
    approval = 2_000_000n;
    const { rerender } = render(view(thirdParty));
    fireEvent.click(screen.getByRole("button", { name: "extend" }));
    fireEvent.change(screen.getByLabelText("Find an open loan by ID"), { target: { value: "17" } });
    fireEvent.click(screen.getByRole("button", { name: "Find loan" }));
    expect(
      await screen.findByText("This loan is unavailable for the selected action.")
    ).toBeVisible();
    expect(screen.queryByLabelText("Pay extension fee with")).toBeNull();
    rerender(view());
    fireEvent.change(await screen.findByLabelText("Pay extension fee with"), {
      target: { value: "usdg" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review USDG quote" }));
    settlementLogs = [
      eventLog(staticsWalletCreditAbi, "LoanExtended", { loanId, maturity: maturity + loanTerm }),
      loanSettlement("LoanExtendedWithQuote", { payer: borrower, quoteAmount: 10_123n }),
    ];
    fireEvent.click(await screen.findByRole("button", { name: "Extend with USDG" }));
    expect(await screen.findByText("Paid 0.010123 USDG for loan #17.")).toBeVisible();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps direct impaired repayment available when USDG conversion is blocked", async () => {
    blocked = true;
    basketStatus = BasketStatus.Quarantined;
    impaired = true;
    render(view());
    fireEvent.click(screen.getByRole("button", { name: "repay" }));
    expect(await screen.findByText("Impaired asset · no payment required")).toBeVisible();
    expect(screen.getByRole("button", { name: "Repay loan" })).toBeEnabled();
    expect(screen.queryByLabelText("Repay with")).toBeNull();
  });

  it("rejects a changed runtime selector and ignores receipts without matching settlement", async () => {
    render(view());
    const submit = await reviewBorrow();
    missingSelector = true;
    fireEvent.click(submit);
    expect(
      await screen.findByText("USDG credit selectors differ from the reviewed release.")
    ).toBeVisible();
    expect(send).not.toHaveBeenCalled();
    missingSelector = false;
    fireEvent.click(screen.getByRole("button", { name: "Review USDG quote" }));
    const confirm = await screen.findByRole("button", { name: "Borrow to USDG" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(confirm);
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(screen.getByRole("button", { name: "Refresh protocol state" })).toBeVisible();
    expect(screen.queryByText(/Received .* USDG for loan/)).toBeNull();
  });

  it("drops a stale review on amount, account, or network changes", async () => {
    const { rerender } = render(view());
    await reviewBorrow();
    fireEvent.change(screen.getByLabelText(/Use as collateral/), { target: { value: "0.5" } });
    expect(screen.queryByRole("button", { name: "Borrow to USDG" })).toBeNull();
    await reviewBorrow();
    rerender(view(thirdParty));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Borrow to USDG" })).toBeNull()
    );
    await reviewBorrow();
    rerender(view(thirdParty, manifest, 31_337));
    expect(screen.queryByRole("button", { name: "Borrow to USDG" })).toBeNull();
  });

  it("counts quote latency and retains the original expiry after USDG approval", async () => {
    render(view());
    fireEvent.click(screen.getByRole("button", { name: "repay" }));
    fireEvent.change(await screen.findByLabelText("Repay with"), { target: { value: "usdg" } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    getBlock.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20_000));
      return { number: blockNumber, timestamp };
    });
    fireEvent.click(screen.getByRole("button", { name: "Review USDG quote" }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    const approve = screen.getByRole("button", { name: "Approve USDG limit" });
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    fireEvent.click(approve);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const submit = screen.getByRole("button", { name: "Repay with USDG" });
    expect(submit).toBeEnabled();
    await act(() => vi.advanceTimersByTimeAsync(10_001));
    expect(submit).toBeDisabled();
    expect(screen.getByText("The quote expired. Review a new USDG quote.")).toBeVisible();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
