import { NextResponse } from "next/server";

import { acrossRecord, isAcrossChainId, isAcrossOrderId } from "@/lib/portal/across-v1";
import { callAcrossV1, getLegacyAcrossStatus } from "@/lib/server/across";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const orderId = params.get("orderId");
  if (orderId !== null) {
    if (!isAcrossOrderId(orderId) || params.has("depositTxnRef")) {
      return NextResponse.json({ error: "A valid Across order ID is required." }, { status: 400 });
    }

    const result = await callAcrossV1(`/transfers/${orderId}`, { signal: request.signal });
    if (!result.ok) return NextResponse.json(result.payload, { status: result.status });

    const transfer = acrossRecord(result.payload);
    const { state, reason, isTerminal, description } = acrossRecord(transfer.status);
    if (
      transfer.orderId !== orderId ||
      (state !== "pending" &&
        state !== "completed" &&
        state !== "refunded" &&
        state !== "failed") ||
      typeof isTerminal !== "boolean" ||
      !Array.isArray(transfer.transactions)
    ) {
      return NextResponse.json({ error: "Across returned an invalid transfer." }, { status: 502 });
    }

    const transactions = transfer.transactions.flatMap((raw: unknown) => {
      const entry = acrossRecord(raw);
      const { txnRef, chainId } = acrossRecord(entry.transaction);
      return (entry.type === "deposit" || entry.type === "fill" || entry.type === "refund") &&
        isAcrossChainId(chainId) &&
        typeof txnRef === "string" &&
        /^(?:0x[\da-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{86,88})$/.test(txnRef)
        ? [{ type: entry.type, txnRef, chainId }]
        : [];
    });

    return NextResponse.json(
      {
        status: { state, reason, isTerminal, description },
        transactions,
      },
      { headers: { "cache-control": "no-store" } }
    );
  }

  const depositTxnRef = params.get("depositTxnRef")?.trim();
  if (
    !depositTxnRef ||
    depositTxnRef.length > 128 ||
    !/^(0x[0-9a-fA-F]+|[1-9A-HJ-NP-Za-km-z]+)$/.test(depositTxnRef)
  ) {
    return NextResponse.json(
      { error: "A valid deposit transaction reference is required." },
      { status: 400 }
    );
  }

  const result = await getLegacyAcrossStatus(depositTxnRef, request.signal);
  return NextResponse.json(result.payload, { status: result.status });
}
