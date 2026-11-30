import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection } from "@solana/web3.js";

import { ACROSS_SOLANA_CHAIN_ID, normalizeAcrossTransaction } from "@/lib/portal/across";
import {
  acknowledgeAcrossRetry,
  bridgeActivityNeedsRefresh,
  readBridgeActivity,
  refreshBridgeActivity,
  updateBridgeActivity,
  writeBridgeActivity,
} from "@/lib/portal/bridge-activity";
import { orderId, solanaTxnRef, solanaWallet } from "@/test/portal/across-fixtures";

const wallet = "0x0000000000000000000000000000000000000001";
const target = "0x0000000000000000000000000000000000000002";
const hash = `0x${"ab".repeat(32)}`;

describe("Across bridge behavior", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("rejects transactions outside the reviewed wallet and origin chain", () => {
    expect(
      normalizeAcrossTransaction(
        { chainId: 8_453, from: wallet, to: target, data: "0x1234", value: "0" },
        { chainId: 8_453, wallet }
      )
    ).toMatchObject({ chainId: 8_453, to: target, value: 0n });
    expect(() =>
      normalizeAcrossTransaction(
        { chainId: 42_161, from: wallet, to: target, data: "0x", value: "0" },
        { chainId: 8_453, wallet }
      )
    ).toThrow(/different origin chain/);
  });

  it("persists a deposit and reconciles its Across lifecycle", async () => {
    const activity = {
      id: "bridge-1",
      wallet,
      originChainId: 8_453,
      destinationChainId: 4_663,
      inputSymbol: "USDC",
      outputSymbol: "USDG",
      amount: "1",
      depositTxnRef: hash,
      status: "submitted" as const,
      createdAt: 1,
    };
    writeBridgeActivity(activity);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ status: "filled", fillTxHash: "0xdestination" }), {
          status: 200,
        })
      )
    );
    await refreshBridgeActivity(activity);
    expect(readBridgeActivity(wallet)[0]).toMatchObject({
      status: "filled",
      fillTxnRef: "0xdestination",
    });
  });

  const v1Activity = {
    id: orderId,
    orderId,
    wallet,
    originChainId: 8_453,
    destinationChainId: 4_663,
    inputSymbol: "USDC",
    outputSymbol: "USDG",
    amount: "1",
    depositTxnRef: "",
    status: "submitted" as const,
    createdAt: 1,
  };

  it("recovers a v1 order by id after reload and tracks the actual refund chain", async () => {
    writeBridgeActivity(v1Activity);
    const restored = readBridgeActivity(wallet)[0]!;
    const network = vi.fn().mockImplementation(async () =>
      Response.json({
        status: { state: "refunded", reason: "refund_confirmed", isTerminal: true },
        transactions: [
          { type: "deposit", txnRef: hash, chainId: 8_453 },
          { type: "refund", txnRef: "0xrefund", chainId: 4_663 },
        ],
      })
    );
    vi.stubGlobal("fetch", network);

    const completed = await refreshBridgeActivity(restored);
    expect(network.mock.calls[0]?.[0]).toBe(`/api/across/status?orderId=${orderId}`);
    expect(completed).toMatchObject({
      status: "refunded",
      depositTxnRef: hash,
      refundChainId: 4_663,
    });
    expect(bridgeActivityNeedsRefresh(completed)).toBe(false);
    await refreshBridgeActivity(completed);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("pauses a missing order after the lookup window without declaring it failed", async () => {
    const activity = { ...v1Activity, lookupUntil: Date.now() - 1 };
    writeBridgeActivity(activity);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ error: { code: "not_found.transfer" } }, { status: 404 })
        )
    );
    const result = await refreshBridgeActivity(activity);
    expect(result).toMatchObject({ status: "attention", trackingPaused: true });
    expect(bridgeActivityNeedsRefresh(result)).toBe(false);
    expect(result.isTerminal).toBeUndefined();
    await acknowledgeAcrossRetry(result);
    expect(readBridgeActivity(wallet)[0]).toMatchObject({
      orderId,
      trackingPaused: true,
      retryAcknowledged: true,
    });
  });

  it("does not let a late pending response overwrite a terminal origin result", async () => {
    writeBridgeActivity(v1Activity);
    const delayed = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(delayed.promise));
    const refresh = refreshBridgeActivity(v1Activity);
    updateBridgeActivity(v1Activity.id, { status: "failed", isTerminal: true });
    delayed.resolve(Response.json({ status: { state: "pending", isTerminal: false } }));
    expect(await refresh).toMatchObject({ status: "failed", isTerminal: true });
  });

  it("reports the same confirmed Solana signature after an ambiguous execution response", async () => {
    const activity = {
      ...v1Activity,
      wallet: solanaWallet,
      originChainId: ACROSS_SOLANA_CHAIN_ID,
      depositTxnRef: solanaTxnRef,
      solanaExecutionToken: "fixture-token",
    };
    writeBridgeActivity(activity);
    const statuses = vi.spyOn(Connection.prototype, "getSignatureStatuses").mockResolvedValue({
      context: { slot: 1 },
      value: [{ slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" }],
    });
    const network = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: { code: "not_found.transfer" } }, { status: 404 })
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: "conflict.submission_state_unknown" } }, { status: 409 })
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: "not_found.transfer" } }, { status: 404 })
      )
      .mockResolvedValueOnce(Response.json({ orderId }));
    vi.stubGlobal("fetch", network);

    const uncertain = await refreshBridgeActivity(activity);
    expect(uncertain).toMatchObject({ status: "attention", solanaExecutionToken: "fixture-token" });
    const reported = await refreshBridgeActivity(readBridgeActivity(solanaWallet)[0]!);
    expect(reported).toMatchObject({ status: "pending", depositTxnRef: solanaTxnRef });
    expect(reported.solanaExecutionToken).toBeUndefined();
    expect(statuses).toHaveBeenCalledWith([solanaTxnRef], { searchTransactionHistory: true });
    expect(network.mock.calls[1]?.[0]).toBe("/api/across/execute");
    expect(network.mock.calls[3]?.[0]).toBe("/api/across/execute");
    expect(network.mock.calls[1]?.[1]?.body).toBe(network.mock.calls[3]?.[1]?.body);
    expect(JSON.parse(String(network.mock.calls[1]?.[1]?.body))).toEqual({
      orderId,
      txnRef: solanaTxnRef,
      executionToken: "fixture-token",
    });
  });

  it("reports a confirmed Solana signature while order tracking is unavailable", async () => {
    const activity = {
      ...v1Activity,
      wallet: solanaWallet,
      originChainId: ACROSS_SOLANA_CHAIN_ID,
      depositTxnRef: solanaTxnRef,
      solanaExecutionToken: "fixture-token",
    };
    writeBridgeActivity(activity);
    vi.spyOn(Connection.prototype, "getSignatureStatuses").mockResolvedValue({
      context: { slot: 1 },
      value: [{ slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" }],
    });
    const unavailable = Promise.withResolvers<Response>();
    const network = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(unavailable.promise)
      .mockResolvedValueOnce(Response.json({ orderId }));
    vi.stubGlobal("fetch", network);

    const refresh = refreshBridgeActivity(activity);
    await vi.waitFor(() => expect(network.mock.calls[1]?.[0]).toBe("/api/across/execute"));
    unavailable.resolve(Response.json({ error: "Temporarily unavailable." }, { status: 503 }));
    expect(await refresh).toMatchObject({ status: "pending", depositTxnRef: solanaTxnRef });
    expect(readBridgeActivity(solanaWallet)[0]?.solanaExecutionToken).toBeUndefined();
  });

  it("dispatches LayerZero activity to its status verifier", async () => {
    const activity = {
      id: "bridge-lz-1",
      provider: "layerzero" as const,
      wallet,
      recipient: wallet,
      originChainId: 8_453,
      destinationChainId: 4_663,
      inputSymbol: "EVE",
      outputSymbol: "EVE",
      amount: "0.000001",
      amountRaw: "1000000000000",
      depositTxnRef: hash,
      status: "submitted" as const,
      createdAt: 1,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: "filled",
            guid: `0x${"12".repeat(32)}`,
            destinationTxnRef: `0x${"34".repeat(32)}`,
          }),
          { status: 200 }
        )
      )
    );
    writeBridgeActivity(activity);
    await refreshBridgeActivity(activity);
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toContain("/api/layerzero/status?");
    expect(readBridgeActivity(wallet)[0]).toMatchObject({
      provider: "layerzero",
      status: "filled",
      guid: `0x${"12".repeat(32)}`,
      fillTxnRef: `0x${"34".repeat(32)}`,
    });
  });

  it("clears a prior delivery error after LayerZero verification recovers", async () => {
    const activity = {
      id: "bridge-lz-recovered",
      provider: "layerzero" as const,
      wallet,
      recipient: wallet,
      originChainId: 8_453,
      destinationChainId: 4_663,
      inputSymbol: "EVE",
      outputSymbol: "EVE",
      amount: "0.000001",
      amountRaw: "1000000000000",
      depositTxnRef: hash,
      status: "attention" as const,
      error: "Destination verification is temporarily unavailable.",
      createdAt: 1,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: "filled",
            destinationTxnRef: `0x${"34".repeat(32)}`,
          }),
          { status: 200 }
        )
      )
    );
    writeBridgeActivity(activity);

    await refreshBridgeActivity(activity);

    expect(readBridgeActivity(wallet)[0]).toMatchObject({ status: "filled" });
    expect(readBridgeActivity(wallet)[0]?.error).toBeUndefined();
  });
});
