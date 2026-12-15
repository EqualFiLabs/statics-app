import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  erc20Abi,
  getAddress,
  keccak256,
  toFunctionSelector,
  type PublicClient,
} from "viem";
import { v4PoolId } from "@statics-protocol/sdk";
import {
  staticsBasketConversionAbi,
  staticsBasketConversionRouterAbi,
  staticsBasketConversionZapAbi,
} from "@statics-protocol/sdk/basket-conversion";
import { PhaseTwoConversion } from "@/components/baskets/PhaseTwoConversion";
import { phaseTwoBasketAbi, phaseTwoExitAbi, type PhaseTwoManifest } from "@/lib/baskets/phase-two";
import { type ProtocolTransactionRequest } from "@/lib/protocol/transactions";
import type { DeploymentOption } from "@/lib/deployments/types";
import { DeploymentContext } from "@/providers/deployment-context";
import { WalletContext, defaultWalletState } from "@/providers/wallet-context";
import { fireEvent, render, screen } from "@/test/render";

const mocks = vi.hoisted(() => ({ usePublicClient: vi.fn(), execute: vi.fn() }));
vi.mock("wagmi", () => ({ usePublicClient: mocks.usePublicClient }));
vi.mock("@/lib/protocol/transactions", () => ({ executeProtocolTransaction: mocks.execute }));
vi.mock("@/components/baskets/BasketListPage", () => ({ BasketListPage: () => null }));

const address = (digit: string) => getAddress(`0x${digit.repeat(40)}`);
const wallet = address("1");
const usdG = address("2");
const diamond = address("3");
const hook = address("4");
const zap = address("5");
const router = address("6");
const poolManager = address("7");
const quoter = address("8");
const basketToken = address("9");
const key = { currency0: usdG, currency1: basketToken, fee: 0, tickSpacing: 1, hooks: hook };
const poolId = v4PoolId(key);
const blockNumber = 100n;
const oneShare = 10n ** 18n;
const code = "0x0102";
const contract = (address: `0x${string}`) => ({ address, runtimeCodeHash: keccak256(code) });

const market = {
  poolId,
  basketId: "1",
  name: "Example Basket",
  symbol: "BASK",
  quote: usdG,
  assets: [usdG],
};
const manifest: PhaseTwoManifest = {
  version: 1,
  chainId: 4663,
  protocolCommit: "1".repeat(40),
  deploymentBlock: "90",
  diamond: contract(diamond),
  conversionFacet: contract(address("a")),
  basketViewFacet: contract(address("b")),
  redemptionFacet: contract(address("c")),
  hook: contract(hook),
  zap: contract(zap),
  router: contract(router),
  poolManager: contract(poolManager),
  quoter: contract(quoter),
  quote: contract(usdG),
  markets: [market],
};
const allowance = vi.fn();
const spendable = vi.fn();
const conversionMarket = vi.fn();

function view(config = manifest, account = wallet, chainId = 4663) {
  return (
    <DeploymentContext.Provider
      value={{
        active: { phaseTwo: config } as DeploymentOption,
        options: [],
        selectNetwork: () => undefined,
      }}
    >
      <WalletContext.Provider
        value={{
          ...defaultWalletState,
          status: "ready",
          address: account,
          chainId,
          isTargetChain: chainId === 4663,
        }}
      >
        <PhaseTwoConversion />
      </WalletContext.Provider>
    </DeploymentContext.Provider>
  );
}

const facetAddresses = new Map([
  ...staticsBasketConversionAbi
    .filter((item) => item.type === "function")
    .map((item) => [toFunctionSelector(item), manifest.conversionFacet.address] as const),
  ...[...phaseTwoBasketAbi, ...phaseTwoExitAbi].map(
    (item) =>
      [
        toFunctionSelector(item),
        item.name === "basket" || item.name === "isBasketAssetImpaired"
          ? manifest.basketViewFacet.address
          : manifest.redemptionFacet.address,
      ] as const
  ),
]);

function enterAmount(mode: "buy" | "sell", execution: "zap" | "router") {
  fireEvent.change(screen.getByLabelText("Action"), { target: { value: mode } });
  fireEvent.change(screen.getByLabelText("Execution"), { target: { value: execution } });
  fireEvent.change(screen.getByLabelText("Basket amount (BASK)"), { target: { value: "1" } });
}

const client = {
  getChainId: () => 4663,
  getBlock: () => ({ number: blockNumber, timestamp: 1000n }),
  getBlockNumber: () => blockNumber,
  getCode: vi.fn(async () => code),
  readContract: vi.fn(
    async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
      switch (functionName) {
        case "protocolPoolSwapsBlocked":
        case "isBasketToken":
        case "isBasketAssetImpaired":
          return false;
        case "isBasketDistributor":
          return true;
        case "basketConversionConfiguration":
          return { hook, zap, router, poolManager };
        case "basketConversionMarket":
          return conversionMarket();
        case "basket":
          return { token: basketToken, status: 0, assets: [usdG], bundleAmounts: [1_000_000n] };
        case "preset":
          return [{ currencies: [usdG], pools: [], hookData: [] }];
        case "facetAddress":
          return facetAddresses.get(args?.[0] as `0x${string}`);
        case "quoteMint":
          return [1_100_000n];
        case "quoteRedeem":
          return [900_000n];
        case "totalSupply":
        case "lockedBalanceOf":
          return oneShare;
        case "spendableBalanceOf":
          return spendable();
        case "balanceOf":
          return 10_000_000n;
        case "allowance":
          return allowance();
        case "name":
          return "Global Dollar";
        case "symbol":
          return "USDG";
        case "decimals":
          return 6;
        default:
          throw new Error(`Unexpected read: ${functionName}`);
      }
    }
  ),
} satisfies Partial<Record<keyof PublicClient, unknown>>;

beforeEach(() => {
  client.getCode.mockReset().mockResolvedValue(code);
  client.readContract.mockClear();
  allowance.mockReset().mockReturnValue(0n);
  spendable.mockReset().mockReturnValue(oneShare);
  conversionMarket
    .mockReset()
    .mockReturnValue({ active: true, basketId: 1n, basketToken, key, quote: usdG });
  mocks.usePublicClient.mockReset().mockReturnValue(client);
  mocks.execute.mockReset().mockImplementation(async (request: ProtocolTransactionRequest) => {
    if (request.kind === "approve-basket-token" || request.kind === "approve-basket-asset") {
      const call = decodeFunctionData({ abi: erc20Abi, data: request.data });
      if (call.functionName !== "approve") throw new Error("Unexpected token call");
      allowance.mockReturnValue(call.args[1]);
    }
    return `0x${"f".repeat(64)}`;
  });
});

describe("wallet basket conversion", () => {
  it("quotes a router sale from its preset and approves only the exact shares to the Diamond", async () => {
    render(view());
    enterAmount("sell", "router");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    expect(await screen.findByText(/Estimated 0.9 USDG/)).toHaveTextContent(
      "Minimum receipt 0.8955 USDG"
    );
    expect(screen.getByText(/Fee 0.1 USDG/)).toBeInTheDocument();
    expect(screen.getByText(/Spendable 1 BASK/)).toHaveTextContent("Locked 1 BASK");
    expect(client.readContract).toHaveBeenCalledWith(
      expect.objectContaining({
        functionName: "preset",
        args: [poolId, false],
        blockNumber,
      })
    );
    expect(mocks.execute).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Approve 1 BASK" }));
    await screen.findByText("Approval confirmed.");
    const approval = mocks.execute.mock.calls[0][0];
    expect(approval).toMatchObject({
      to: basketToken,
      amount: "1 BASK",
      presentation: { buttonText: "Approve reviewed amount" },
    });
    expect(decodeFunctionData({ abi: erc20Abi, data: approval.data })).toEqual({
      functionName: "approve",
      args: [diamond, oneShare],
    });

    fireEvent.click(screen.getByRole("button", { name: "Sell basket" }));
    await screen.findByText("Conversion confirmed.");
    const trade = mocks.execute.mock.calls[1][0];
    expect(trade).toMatchObject({ to: router, wallet, chainId: 4663 });
    expect(
      decodeFunctionData({ abi: staticsBasketConversionRouterAbi, data: trade.data })
    ).toMatchObject({
      functionName: "execute",
      args: [
        poolId,
        [{ params: { amountSpecified: -oneShare } }],
        oneShare,
        { minQuoteOut: 895_500n, maxQuoteIn: 0n },
      ],
    });
  });

  it("buys through the direct zap using a reviewed zero-hop route and existing allowance", async () => {
    allowance.mockReturnValue(2_000_000n);
    render(view({ ...manifest, markets: [{ ...market, pools: [null] }] }));
    enterAmount("buy", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    fireEvent.click(await screen.findByRole("button", { name: "Buy basket" }));
    await screen.findByText("Conversion confirmed.");
    expect(client.readContract).not.toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "preset" })
    );
    const trade = mocks.execute.mock.calls[0][0];
    expect(trade).toMatchObject({ to: zap });
    expect(
      decodeFunctionData({ abi: staticsBasketConversionZapAbi, data: trade.data })
    ).toMatchObject({
      functionName: "buy",
      args: [poolId, oneShare, wallet, { limit: 1_105_500n, routes: [{ currencies: [usdG] }] }],
    });
  });

  it("checks current spendability again before a swap or direct constituent redemption", async () => {
    allowance.mockReturnValue(oneShare);
    render(view());
    enterAmount("sell", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    await screen.findByRole("button", { name: "Sell basket" });
    spendable.mockReturnValue(0n);
    fireEvent.click(screen.getByRole("button", { name: "Sell basket" }));
    await screen.findByText("You have 0 spendable BASK.");
    fireEvent.click(screen.getByRole("button", { name: "Review constituent redemption" }));
    await screen.findByText("You have 0 spendable BASK.");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("keeps direct constituent redemption available if conversion is retired", async () => {
    conversionMarket.mockReturnValue({
      active: false,
      basketId: 1n,
      basketToken,
      key,
      quote: usdG,
    });
    render(view());
    enterAmount("sell", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Review constituent redemption" }));
    expect(await screen.findByText("0.9 USDG")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Redeem constituents" }));
    await screen.findByText("Redemption confirmed.");
    expect(conversionMarket).not.toHaveBeenCalled();
    const trade = mocks.execute.mock.calls[0][0];
    expect(trade).toMatchObject({ to: diamond, wallet });
    expect(decodeFunctionData({ abi: phaseTwoExitAbi, data: trade.data })).toEqual({
      functionName: "redeem",
      args: [1n, oneShare, wallet, [900_000n]],
    });
  });

  it("discards prepared actions after the wallet or execution route changes", async () => {
    allowance.mockReturnValue(2_000_000n);
    const { rerender } = render(view());
    enterAmount("buy", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    await screen.findByRole("button", { name: "Buy basket" });
    fireEvent.change(screen.getByLabelText("Execution"), { target: { value: "router" } });
    expect(screen.queryByRole("button", { name: "Buy basket" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    await screen.findByRole("button", { name: "Buy basket" });
    rerender(view(manifest, address("d")));
    expect(screen.queryByRole("button", { name: "Buy basket" })).not.toBeInTheDocument();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("withholds prepared actions when the runtime differs from the reviewed deployment", async () => {
    client.getCode.mockResolvedValue("0x99");
    render(view());
    enterAmount("buy", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    await screen.findByText("Phase 2 runtime differs from the reviewed release.");
    expect(screen.queryByRole("button", { name: "Buy basket" })).not.toBeInTheDocument();
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
