import { afterEach, expect, it, vi } from "vitest";
import type { Hex } from "viem";

import { ACROSS_SOLANA_CHAIN_ID } from "@/lib/portal/across";
import { AcrossBridgePanel } from "@/components/portal/AcrossBridgePanel";
import { readAcrossV1Quote, type AcrossTransferTerms } from "@/lib/portal/across-v1";
import { readBridgeActivity, writeBridgeActivity } from "@/lib/portal/bridge-activity";
import type { ProtocolTransactionRequest } from "@/lib/protocol/transactions";
import { defaultWalletState, WalletContext } from "@/providers/wallet-context";
import {
  depositHash,
  depositor,
  destinationToken,
  originToken,
  orderId,
  providerQuote,
  solanaWallet,
} from "@/test/portal/across-fixtures";
import { fireEvent, render, screen, waitFor, within } from "@/test/render";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  solanaAddress: undefined as string | undefined,
}));
vi.mock("@/lib/protocol/transactions", () => ({ executeProtocolTransaction: mocks.execute }));
vi.mock("@/hooks/useSolanaAssets", () => ({
  useSolanaAssets: () => ({
    wallet: mocks.solanaAddress ? { address: mocks.solanaAddress } : undefined,
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  mocks.solanaAddress = undefined;
  window.localStorage.clear();
});

function renderPanel() {
  render(
    <WalletContext.Provider
      value={{
        ...defaultWalletState,
        status: "ready",
        authenticated: true,
        address: depositor,
        chainId: originToken.chainId,
        fundingWalletOnSelectedChain: true,
        fundingNetworks: [
          {
            chainId: originToken.chainId,
            label: "Base",
            nativeSymbol: "ETH",
            supportsUniswap: true,
          },
        ],
        getEthereumProvider: async () => ({
          request: vi.fn(),
          on: vi.fn(),
          removeListener: vi.fn(),
        }),
      }}
    >
      <AcrossBridgePanel />
    </WalletContext.Provider>
  );
}

it("re-reviews a worse quote and records the order before the deposit wallet prompt", async () => {
  const quoteRequests: AcrossTransferTerms[] = [];
  const quoteFor = (terms: AcrossTransferTerms) => {
    const priced = providerQuote(terms);
    if (quoteRequests.length === 1) {
      priced.expiresAt = new Date(Date.now() + 10_000).toISOString();
    } else {
      priced.destination.minAmount = "965000";
    }
    return readAcrossV1Quote(priced, terms);
  };
  const network = vi.fn<typeof fetch>().mockImplementation(async (input, options) => {
    const url = new URL(String(input), "https://example.test");
    if (url.pathname.endsWith("/chains")) {
      return Response.json([
        { chainId: 8_453, name: "Base", canBeOrigin: true, canBeDestination: true },
        { chainId: 4_663, name: "Robinhood", canBeOrigin: true, canBeDestination: true },
      ]);
    }
    if (url.pathname.endsWith("/tokens")) {
      return Response.json(
        url.searchParams.get("side") === "origin" ? [originToken] : [destinationToken]
      );
    }
    if (url.pathname.endsWith("/quote")) {
      const terms = JSON.parse(String(options?.body)) as AcrossTransferTerms;
      quoteRequests.push(terms);
      return Response.json({ quote: quoteFor(terms) });
    }
    if (url.pathname.endsWith("/status")) {
      return Response.json({ status: { state: "pending", isTerminal: false }, transactions: [] });
    }
    throw new Error("Unexpected fixture request.");
  });
  vi.stubGlobal("fetch", network);

  mocks.execute.mockImplementation(async (request: ProtocolTransactionRequest) => {
    request.onSigning?.();
    if (request.kind === "bridge") {
      expect(readBridgeActivity(depositor)[0]).toMatchObject({ orderId, depositTxnRef: "" });
      request.onSubmitted?.(depositHash as Hex);
    }
    return depositHash;
  });

  renderPanel();

  await screen.findByRole("option", { name: "USDC" });
  await waitFor(() =>
    expect(
      within(screen.getByRole("combobox", { name: "Destination asset" })).getByRole("option", {
        name: "USDG",
      })
    ).toBeInTheDocument()
  );
  fireEvent.change(screen.getByRole("textbox", { name: "You send amount" }), {
    target: { value: "1" },
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Review bridge" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Review bridge" }));
  expect(screen.getByText("Minimum received: 0.97 USDG")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Confirm bridge" }));

  expect(await screen.findByText("Minimum received: 0.965 USDG")).toBeInTheDocument();
  expect(mocks.execute).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm bridge" }));
  await waitFor(() =>
    expect(readBridgeActivity(depositor)[0]).toMatchObject({ orderId, depositTxnRef: depositHash })
  );
  expect(mocks.execute.mock.calls.map(([request]) => request.kind)).toEqual([
    "approve-bridge",
    "bridge",
  ]);
  expect(quoteRequests).toHaveLength(2);
});

it("keeps the LayerZero EVE route selectable when Across discovery is unavailable", async () => {
  const network = vi
    .fn<typeof fetch>()
    .mockImplementation(async () =>
      Response.json({ error: "Across is not configured." }, { status: 503 })
    );
  vi.stubGlobal("fetch", network);
  renderPanel();

  const assets = screen.getByRole("combobox", { name: "Bridge asset" });
  expect(within(assets).getByRole("option", { name: "EVE" })).toBeInTheDocument();
  await waitFor(() =>
    expect(
      within(screen.getByRole("combobox", { name: "Destination asset" })).getByRole("option", {
        name: "EVE",
      })
    ).toBeInTheDocument()
  );
  expect(screen.getAllByText("LayerZero OFT").length).toBeGreaterThan(0);
  expect(network.mock.calls.some(([url]) => String(url).endsWith("/quote"))).toBe(false);
});

it("polls both connected wallets even when the Bridge tab selects an EVM origin", async () => {
  mocks.solanaAddress = solanaWallet;
  for (const [index, id] of [orderId, depositHash].entries()) {
    writeBridgeActivity({
      id,
      orderId: id,
      wallet: index === 0 ? depositor : solanaWallet,
      originChainId: index === 0 ? 8_453 : ACROSS_SOLANA_CHAIN_ID,
      destinationChainId: 4_663,
      inputSymbol: "USDC",
      outputSymbol: "USDG",
      amount: "1",
      depositTxnRef: "",
      status: "submitted",
      createdAt: index,
    });
  }
  const network = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    return Response.json(
      String(url).includes("/status?") ? { status: { state: "pending", isTerminal: false } } : [],
      { status: 200 }
    );
  });
  vi.stubGlobal("fetch", network);
  renderPanel();

  await waitFor(() => {
    expect(network.mock.calls.map(([url]) => String(url))).toEqual(
      expect.arrayContaining([
        `/api/across/status?orderId=${orderId}`,
        `/api/across/status?orderId=${depositHash}`,
      ])
    );
  });
});
