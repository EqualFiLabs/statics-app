import { NextResponse } from "next/server";

import { readAcrossDestination } from "@/lib/portal/across";
import { readAcrossActions } from "@/lib/portal/across-actions";
import {
  ACROSS_MAX_FEE_BPS,
  ACROSS_TRACKING_GRACE_MS,
  acrossOriginOperations,
  acrossRecord,
  isAcrossAddress,
  isAcrossChainId,
  readAcrossV1Quote,
} from "@/lib/portal/across-v1";
import { callAcrossV1 } from "@/lib/server/across";
import { createAcrossExecutionToken } from "@/lib/server/across-execution";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = acrossRecord(await request.json().catch(() => null));
  const { originChainId, inputToken, amount, depositor, recipient } = body;
  const fallback = readAcrossDestination();
  const destinationChainId = body.destinationChainId ?? fallback.chainId;
  const outputToken =
    body.outputToken ?? (fallback.status === "configured" ? fallback.token : null);
  if (
    !isAcrossChainId(originChainId) ||
    !isAcrossChainId(destinationChainId) ||
    originChainId === destinationChainId ||
    !isAcrossAddress(inputToken, originChainId) ||
    !isAcrossAddress(depositor, originChainId) ||
    !isAcrossAddress(outputToken, destinationChainId) ||
    !isAcrossAddress(recipient, destinationChainId) ||
    typeof amount !== "string" ||
    !/^[1-9]\d{0,77}$/.test(amount) ||
    BigInt(amount) >= 2n ** 256n
  ) {
    return NextResponse.json({ error: "Invalid Across quote parameters." }, { status: 400 });
  }

  const operations = acrossOriginOperations(originChainId);
  const evmOrigin = operations[0].ecosystem === "evm";
  const result = await callAcrossV1("/quotes", {
    signal: request.signal,
    body: {
      origin: { token: { chainId: originChainId, address: inputToken }, amount, depositor },
      destination: { token: { chainId: destinationChainId, address: outputToken }, recipient },
      amountType: "exact_input",
      maxFee: { bps: ACROSS_MAX_FEE_BPS, fixedUsd: "0" },
      capabilities: { operations },
      authorizationPolicy: evmOrigin
        ? { allowedTypes: ["approval"], approvalAmount: "exact" }
        : { allowedTypes: ["spl_delegate"] },
    },
  });
  if (!result.ok) return NextResponse.json(result.payload, { status: result.status });

  try {
    const terms = {
      originChainId,
      destinationChainId,
      inputToken,
      outputToken,
      amount,
      depositor,
      recipient,
    };
    const quote = readAcrossV1Quote(result.payload, terms);
    const plan = readAcrossActions(quote.nextActions, terms);
    return NextResponse.json(
      {
        quote,
        ...(plan.kind === "solana"
          ? {
              executionToken: createAcrossExecutionToken(
                quote.orderId,
                quote.originValidUntil + ACROSS_TRACKING_GRACE_MS
              ),
            }
          : {}),
      },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Across returned an invalid quote." },
      { status: 502 }
    );
  }
}
