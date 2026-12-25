import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BaseError,
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  keccak256,
  parseAbiParameters,
  zeroAddress,
  zeroHash,
  toFunctionSelector,
  type PublicClient,
} from "viem";
import { v4PoolId } from "@statics-protocol/sdk";
import {
  hashBasketConversionRoutes,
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

const mocks = vi.hoisted(() => ({ usePublicClient: vi.fn(), execute: vi.fn(), send: vi.fn() }));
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

const preset = [{ currencies: [usdG], pools: [], hookData: [] }];
const presetHash = hashBasketConversionRoutes(preset);
const market = {
  poolId,
  basketId: "1",
  name: "Example Basket",
  symbol: "BASK",
  quote: usdG,
  assets: [usdG],
  presetHashes: { buy: presetHash, sell: presetHash },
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
const onchainPreset = vi.fn();
const basketRecord = vi.fn();
const redemption = vi.fn();
const mintQuote = vi.fn();
const impairment = vi.fn();
const blocked = vi.fn();
const routerRequest = parseAbiParameters(
  "(uint256 deadline,uint256 limit,bytes routeLimits,bytes32 expectedPresetHash,(address[] currencies,(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)[] pools,bytes[] hookData)[] routes)"
);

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
          sendEvmTransaction: mocks.send,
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
  simulateContract: vi.fn(),
  readContract: vi.fn(
    async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
      switch (functionName) {
        case "protocolPoolSwapsBlocked":
          return blocked();
        case "isBasketToken":
          return false;
        case "isBasketAssetImpaired":
          return impairment(args?.[1]);
        case "isBasketDistributor":
          return true;
        case "basketConversionConfiguration":
          return { hook, zap, router, poolManager };
        case "basketConversionMarket":
          return conversionMarket();
        case "basket":
          return basketRecord();
        case "preset":
          return onchainPreset(args?.[0], args?.[1]);
        case "facetAddress":
          return facetAddresses.get(args?.[0] as `0x${string}`);
        case "quoteMint":
          return mintQuote();
        case "quoteRedeem":
        case "quoteRedeemImpaired":
          return redemption();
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
  client.simulateContract.mockReset();
  mocks.send.mockReset().mockResolvedValue(`0x${"1".repeat(64)}`);
  basketRecord.mockReset().mockReturnValue({
    token: basketToken,
    status: 0,
    assets: [usdG],
    bundleAmounts: [1_000_000n],
  });
  onchainPreset.mockReset().mockReturnValue(preset);
  redemption.mockReset().mockReturnValue([900_000n]);
  mintQuote.mockReset().mockReturnValue([1_100_000n]);
  blocked.mockReset().mockReturnValue(false);
  impairment.mockReset().mockReturnValue(false);
  allowance.mockReset().mockReturnValue(0n);
  spendable.mockReset().mockReturnValue(oneShare);
  conversionMarket
    .mockReset()
    .mockReturnValue({ active: true, basketId: 1n, basketToken, key, quote: usdG });
  mocks.usePublicClient.mockReset().mockReturnValue(client);
  mocks.execute.mockReset().mockImplementation(async (request: ProtocolTransactionRequest) => {
    if (request.validateSimulation) {
      const functionName = decodeFunctionData({
        abi: phaseTwoExitAbi,
        data: request.data,
      }).functionName;
      if (functionName === "redeem" || functionName === "redeemImpaired")
        request.validateSimulation(
          encodeFunctionResult({ abi: phaseTwoExitAbi, functionName, result: redemption() })
        );
    }
    await request.sendTransaction({
      wallet: request.wallet,
      chainId: request.chainId,
      to: request.to,
      data: request.data,
      gasLimit: 1n,
      presentation: request.presentation!,
    });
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
    const decoded = decodeFunctionData({ abi: staticsBasketConversionRouterAbi, data: trade.data });
    expect(decoded).toMatchObject({
      functionName: "execute",
      args: [
        poolId,
        [{ params: { amountSpecified: -oneShare } }],
        oneShare,
        { minQuoteOut: 895_500n, maxQuoteIn: 0n },
      ],
    });
    expect(decodeAbiParameters(routerRequest, decoded.args[1][0].data)[0]).toMatchObject({
      expectedPresetHash: presetHash,
      routeLimits: "0x030daa0c",
      routes: [],
    });
    expect(mocks.send).toHaveBeenLastCalledWith(expect.objectContaining({ data: trade.data }));
  });

  it("buys through the direct zap using a reviewed zero-hop route and existing allowance", async () => {
    allowance.mockReturnValue(2_000_000n);
    render(view({ ...manifest, markets: [{ ...market, presetHashes: undefined, pools: [null] }] }));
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
      args: [
        poolId,
        oneShare,
        wallet,
        {
          limit: 1_105_500n,
          routeLimits: "0x0310de5c",
          expectedPresetHash: zeroHash,
          routes: [{ currencies: [usdG] }],
        },
      ],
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
      args: [1n, oneShare, wallet, "0x030dbba0"],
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
  it.each([
    ["buy", "zap"],
    ["buy", "router"],
    ["sell", "zap"],
    ["sell", "router"],
  ] as const)("reviews and sends the exact committed %s through %s", async (mode, execution) => {
    const underlying = address("e");
    const routeKey = {
      currency0: usdG,
      currency1: underlying,
      fee: 500,
      tickSpacing: 10,
      hooks: zeroAddress,
    };
    const paths = [
      ...preset,
      { currencies: [usdG, underlying], pools: [routeKey], hookData: ["0x1234" as const] },
    ];
    const hash = hashBasketConversionRoutes(paths);
    const config = {
      ...manifest,
      markets: [{ ...market, assets: [usdG, underlying], presetHashes: { [mode]: hash } }],
    };
    basketRecord.mockReturnValue({
      token: basketToken,
      status: 0,
      assets: [usdG, underlying],
      bundleAmounts: [1_000_000n, 2_000_000n],
    });
    redemption.mockReturnValue([900_000n, 1_800_000n]);
    mintQuote.mockReturnValue([1_100_000n, 2_200_000n]);
    allowance.mockReturnValue(oneShare);
    onchainPreset.mockImplementation((id, buying) =>
      id === poolId && buying === (mode === "buy") ? paths : []
    );
    client.simulateContract.mockResolvedValue({ result: [1_300_000n, 1000n] });
    render(view(config));
    enterAmount(mode, execution);
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    const submit = await screen.findByRole("button", {
      name: mode === "buy" ? "Buy basket" : "Sell basket",
    });
    expect(screen.getByText(hash)).toBeInTheDocument();
    expect(screen.getByText("0x1234")).toBeInTheDocument();
    expect(screen.getByText("Direct USDG leg (no swap).")).toBeInTheDocument();
    expect(client.simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({
        functionName: mode === "buy" ? "quoteExactOutputSingle" : "quoteExactInputSingle",
        args: [expect.objectContaining({ hookData: "0x1234", zeroForOne: mode === "buy" })],
        blockNumber,
      })
    );
    fireEvent.click(submit);
    await screen.findByText("Conversion confirmed.");
    const trade = mocks.execute.mock.calls[0][0];
    const request =
      execution === "zap"
        ? decodeFunctionData({ abi: staticsBasketConversionZapAbi, data: trade.data }).args[3]
        : decodeAbiParameters(
            routerRequest,
            decodeFunctionData({ abi: staticsBasketConversionRouterAbi, data: trade.data })
              .args[1][0].data
          )[0];
    expect(trade.to).toBe(execution === "zap" ? zap : router);
    expect(request).toMatchObject({ expectedPresetHash: hash, routes: [] });
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ data: trade.data }));
  });

  it("rejects a cleared preset before prompting for approval and never falls back to reviewed pools", async () => {
    render(view({ ...manifest, markets: [{ ...market, pools: [null] }] }));
    enterAmount("buy", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    const approve = await screen.findByRole("button", { name: "Approve 1.1055 USDG" });
    onchainPreset.mockReturnValue([]);
    fireEvent.click(approve);
    await screen.findByText("The conversion preset changed. Request a new quote.");
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    await screen.findByText("The reviewed conversion preset is unavailable.");
    expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
  });

  it("rechecks a committed preset after preparation and before invoking the wallet", async () => {
    mocks.execute.mockImplementation(async (request: ProtocolTransactionRequest) => {
      onchainPreset.mockReturnValue([]);
      await request.sendTransaction({
        wallet: request.wallet,
        chainId: request.chainId,
        to: request.to,
        data: request.data,
        gasLimit: 1n,
        presentation: request.presentation!,
      });
    });
    render(view());
    enterAmount("buy", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve 1.1055 USDG" }));
    await screen.findByText("The conversion preset changed. Request a new quote.");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("withholds approval for a market paused after its quote", async () => {
    render(view());
    enterAmount("buy", "router");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    const approve = await screen.findByRole("button", { name: "Approve 1.1055 USDG" });
    blocked.mockReturnValue(true);
    fireEvent.click(approve);
    await screen.findByText("The conversion market differs from the reviewed release.");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("rejects unreviewed and mixed routing directions even if the hook returns paths", async () => {
    const noReviewedRoutes = { ...manifest, markets: [{ ...market, presetHashes: undefined }] };
    const mixedRoutes = { ...manifest, markets: [{ ...market, routes: { buy: preset } }] };
    const { rerender } = render(view(noReviewedRoutes));
    enterAmount("buy", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    await screen.findByText("This conversion direction has no complete reviewed route.");
    rerender(view(mixedRoutes));
    enterAmount("buy", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    await screen.findByText("Use one reviewed route source for this conversion direction.");
    expect(client.readContract).not.toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "preset" })
    );
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("displays safe feedback when viem includes transport details and calldata", async () => {
    allowance.mockReturnValue(oneShare);
    mocks.execute.mockRejectedValueOnce(
      new BaseError("Execution reverted", {
        details: "Request failed at a private endpoint",
        metaMessages: ["data: 0xabcdef"],
      })
    );
    render(view());
    enterAmount("sell", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sell basket" }));
    await screen.findByText(
      "The transaction could not execute at the reviewed terms. Request a new quote."
    );
    expect(screen.queryByText(/private endpoint|0xabcdef/)).not.toBeInTheDocument();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("packs an impaired redemption without filtering or reordering the bounds", async () => {
    const frozen = address("f");
    basketRecord.mockReturnValue({
      token: basketToken,
      status: 2,
      assets: [frozen, usdG],
      bundleAmounts: [1n, 1n],
    });
    impairment.mockImplementation((asset) => asset === frozen);
    redemption.mockReturnValue([0n, 900_000n]);
    render(view({ ...manifest, markets: [{ ...market, assets: [frozen, usdG] }] }));
    enterAmount("sell", "zap");
    fireEvent.click(screen.getByRole("button", { name: "Review constituent redemption" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm forfeiture and redeem" }));
    await screen.findByText("Redemption confirmed.");
    const sent = mocks.send.mock.calls[0][0];
    expect(decodeFunctionData({ abi: phaseTwoExitAbi, data: sent.data })).toEqual({
      functionName: "redeemImpaired",
      args: [1n, oneShare, wallet, "0x030000000dbba0"],
    });
    expect(mocks.execute.mock.calls[0][0].data).toBe(sent.data);
  });
});
