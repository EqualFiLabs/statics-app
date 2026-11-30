import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as chains } from "@/app/api/across/chains/route";
import { GET as tokens } from "@/app/api/across/tokens/route";
import { POST as quote } from "@/app/api/across/quote/route";
import { POST as execute } from "@/app/api/across/execute/route";
import { GET as status } from "@/app/api/across/status/route";
import {
  depositHash,
  destinationToken,
  evmTerms,
  orderId,
  originToken,
  providerQuote,
  solanaTerms,
  solanaTxnRef,
} from "@/test/portal/across-fixtures";

const network = vi.fn<typeof fetch>();

function get(path: string) {
  return new Request(`http://localhost/api/across/${path}`);
}

function post(path: string, body: unknown) {
  return new Request(`http://localhost/api/across/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function upstream(index = 0) {
  const [url, options] = network.mock.calls[index]!;
  return {
    url: new URL(String(url)),
    method: options?.method,
    headers: new Headers(options?.headers),
    body: options?.body ? JSON.parse(String(options.body)) : undefined,
  };
}

beforeEach(() => {
  network.mockReset();
  vi.stubGlobal("fetch", network);
  vi.stubEnv("ACROSS_V1_API_KEY", "test-v1-key");
  vi.stubEnv("ACROSS_API_KEY", "test-legacy-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Across API routes", () => {
  it("discovers chains through v1 using the v1 bearer key", async () => {
    network.mockResolvedValueOnce(
      Response.json({
        chains: [
          {
            chainId: 4_663,
            displayName: "Robinhood",
            namespace: "evm",
            canBeOrigin: true,
            canBeDestination: true,
          },
          {
            chainId: 34_268_394_551_451,
            displayName: "Solana",
            namespace: "solana",
            canBeOrigin: true,
            canBeDestination: false,
          },
          {
            chainId: 728_126_428,
            displayName: "Tron",
            namespace: "tron",
            canBeOrigin: true,
            canBeDestination: true,
          },
        ],
      })
    );
    const response = await chains(get("chains"));
    expect(await response.json()).toEqual([
      { chainId: 4_663, name: "Robinhood", canBeOrigin: true, canBeDestination: true },
      { chainId: 34_268_394_551_451, name: "Solana", canBeOrigin: true, canBeDestination: false },
    ]);
    const request = upstream();
    expect(request.url.href).toBe("https://api.across.to/v1/capabilities?include=chains");
    expect(request.headers.get("authorization")).toBe("Bearer test-v1-key");
  });

  it("paginates the selected side and filters unavailable and wrong-chain assets", async () => {
    const available = { status: "available" };
    network
      .mockResolvedValueOnce(
        Response.json({
          destinationTokens: [
            { ...destinationToken, availability: { status: "unavailable" } },
            { ...originToken, availability: available },
          ],
          pagination: { destination: { nextCursor: "next-page" } },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          destinationTokens: [{ ...destinationToken, availability: { status: "degraded" } }],
          pagination: { destination: {} },
        })
      );
    const response = await tokens(
      get(
        `tokens?side=destination&originChainId=8453&destinationChainId=4663&originToken=${originToken.address}`
      )
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([destinationToken]);
    const query = upstream().url.searchParams;
    expect(query.get("originToken")).toBe(originToken.address);
    expect(query.get("reachableOnly")).toBe("true");
    expect(query.getAll("capabilities.operations")).toEqual([
      "approve_token:evm",
      "send_transaction:evm",
    ]);
    expect(upstream(1).url.searchParams.get("destinationCursor")).toBe("next-page");
  });

  it("starts discovery again once if the cursor expires", async () => {
    network
      .mockResolvedValueOnce(
        Response.json({
          originTokens: [],
          pagination: { origin: { nextCursor: "before-catalog-update" } },
        })
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: "conflict.cursor_expired" } }, { status: 409 })
      )
      .mockResolvedValueOnce(
        Response.json({ originTokens: [{ ...originToken, availability: { status: "available" } }] })
      );
    const response = await tokens(
      get("tokens?side=origin&originChainId=8453&destinationChainId=4663")
    );
    expect(await response.json()).toEqual([originToken]);
    expect(upstream(2).url.searchParams.has("originCursor")).toBe(false);
  });

  it("quotes exact input, exact approvals and a fixed fee limit without legacy fields", async () => {
    network.mockResolvedValueOnce(Response.json(providerQuote()));
    const response = await quote(post("quote", { ...evmTerms, slippage: 5 }));
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.quote).toMatchObject({
      orderId,
      outputAmount: "980000",
      minimumAmount: "970000",
      feeAmount: "20000",
      refunds: [{ token: originToken, chainName: "Base", address: evmTerms.depositor }],
    });
    expect(result.executionToken).toBeUndefined();
    expect(upstream().url.pathname).toBe("/v1/quotes");
    expect(upstream().method).toBe("POST");
    expect(upstream().body).toEqual({
      amountType: "exact_input",
      maxFee: { bps: 500, fixedUsd: "0" },
      origin: {
        token: { chainId: 8_453, address: originToken.address },
        amount: "1000000",
        depositor: evmTerms.depositor,
      },
      destination: {
        token: { chainId: 4_663, address: destinationToken.address },
        recipient: evmTerms.recipient,
      },
      authorizationPolicy: { allowedTypes: ["approval"], approvalAmount: "exact" },
      capabilities: {
        operations: [
          { kind: "approve_token", ecosystem: "evm" },
          { kind: "send_transaction", ecosystem: "evm" },
        ],
      },
    });
  });

  it("rejects mismatched economics and unknown actions before returning a quote", async () => {
    const price = providerQuote();
    network.mockResolvedValueOnce(
      Response.json({ ...price, origin: { ...price.origin, maxAmount: "1000001" } })
    );
    expect((await quote(post("quote", evmTerms))).status).toBe(502);
    network.mockResolvedValueOnce(
      Response.json({ ...price, nextActions: [...price.nextActions, { kind: "other" }] })
    );
    expect((await quote(post("quote", evmTerms))).status).toBe(502);
  });

  it("authorizes only a quoted Solana order for transaction-reference execution", async () => {
    network.mockResolvedValueOnce(Response.json(providerQuote(solanaTerms)));
    const response = await quote(post("quote", solanaTerms));
    expect(response.status).toBe(200);
    const { executionToken } = await response.json();
    expect(upstream().body.capabilities.operations).toEqual([
      { kind: "send_transaction", ecosystem: "solana" },
      { kind: "submit_execution" },
    ]);
    expect(upstream().body.authorizationPolicy).toEqual({ allowedTypes: ["spl_delegate"] });

    const body = { orderId, txnRef: solanaTxnRef, executionToken };
    expect((await execute(post("execute", { ...body, orderId: depositHash }))).status).toBe(403);
    expect(network).toHaveBeenCalledTimes(1);

    network.mockResolvedValueOnce(Response.json({ orderId }));
    expect((await execute(post("execute", body))).status).toBe(200);
    expect(upstream(1).url.pathname).toBe(`/v1/quotes/${orderId}/executions`);
    expect(upstream(1).body).toEqual({ authorization: { txnRef: solanaTxnRef } });
  });

  it("tracks v1 orders and keeps the legacy transaction-reference lookup", async () => {
    network.mockResolvedValueOnce(
      Response.json({
        orderId,
        status: { state: "refunded", isTerminal: true, reason: "refund_confirmed" },
        transactions: [{ type: "refund", transaction: { txnRef: depositHash, chainId: 8_453 } }],
      })
    );
    const v1 = await status(get(`status?orderId=${orderId}`));
    expect(await v1.json()).toEqual({
      status: { state: "refunded", isTerminal: true, reason: "refund_confirmed" },
      transactions: [{ type: "refund", txnRef: depositHash, chainId: 8_453 }],
    });
    expect(upstream().url.pathname).toBe(`/v1/transfers/${orderId}`);
    expect(upstream().headers.get("authorization")).toBe("Bearer test-v1-key");

    network.mockResolvedValueOnce(Response.json({ status: "filled" }));
    const legacy = await status(get(`status?depositTxnRef=${depositHash}&integratorId=0x1234`));
    expect(await legacy.json()).toEqual({ status: "filled" });
    expect(upstream(1).url.search).toBe(`?depositTxnRef=${depositHash}`);
    expect(upstream(1).headers.get("authorization")).toBe("Bearer test-legacy-key");
  });

  it("requires a v1 key independently of the legacy key", async () => {
    vi.stubEnv("ACROSS_V1_API_KEY", undefined);
    expect((await chains(get("chains"))).status).toBe(503);
    expect(network).not.toHaveBeenCalled();
  });
});
