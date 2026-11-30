import { NextResponse } from "next/server";

import { acrossRecord, isAcrossOrderId } from "@/lib/portal/across-v1";
import { callAcrossV1 } from "@/lib/server/across";
import { acceptsAcrossExecutionToken } from "@/lib/server/across-execution";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return NextResponse.json({ error: "JSON is required." }, { status: 415 });
  }
  const { orderId, txnRef, executionToken } = acrossRecord(await request.json().catch(() => null));
  if (
    !isAcrossOrderId(orderId) ||
    typeof txnRef !== "string" ||
    !/^[1-9A-HJ-NP-Za-km-z]{86,88}$/.test(txnRef)
  ) {
    return NextResponse.json({ error: "Invalid Across execution parameters." }, { status: 400 });
  }
  if (!acceptsAcrossExecutionToken(orderId, executionToken)) {
    return NextResponse.json(
      { error: "Across execution authorization is invalid or expired." },
      { status: 403 }
    );
  }
  const result = await callAcrossV1(`/quotes/${orderId}/executions`, {
    body: { authorization: { txnRef } },
    signal: request.signal,
  });
  if (result.ok && acrossRecord(result.payload).orderId !== orderId) {
    return NextResponse.json({ error: "Across returned a different order." }, { status: 502 });
  }
  return NextResponse.json(result.payload, { status: result.status });
}
