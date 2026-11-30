import { NextResponse } from "next/server";

import {
  acrossErrorCode,
  acrossOriginOperations,
  acrossRecord,
  isAcrossAddress,
  isAcrossChainId,
  readV1Token,
} from "@/lib/portal/across-v1";
import { ACROSS_SOLANA_CHAIN_ID, type AcrossToken } from "@/lib/portal/across";
import { callAcrossV1 } from "@/lib/server/across";

export const runtime = "nodejs";

async function tokenCatalog(
  side: "origin" | "destination",
  params: URLSearchParams,
  chainId: number,
  signal: AbortSignal
) {
  const tokens = new Map<string, AcrossToken>();
  const cursors = new Set<string>();
  for (let index = 0; index < 20; index++) {
    const result = await callAcrossV1("/capabilities", { params, signal });
    if (!result.ok) return result;
    const page = acrossRecord(result.payload);
    const rows = page[`${side}Tokens`];
    if (!Array.isArray(rows)) break;
    for (const row of rows) {
      const status = acrossRecord(acrossRecord(row).availability).status;
      if (status !== "available" && status !== "degraded") continue;
      const token = readV1Token(row);
      if (token?.chainId === chainId) {
        const identity =
          chainId === ACROSS_SOLANA_CHAIN_ID ? token.address : token.address.toLowerCase();
        tokens.set(identity, token);
      }
    }
    const { nextCursor } = acrossRecord(acrossRecord(page.pagination)[side]);
    if (nextCursor === undefined) return { ok: true, status: 200, payload: [...tokens.values()] };
    if (typeof nextCursor !== "string" || !nextCursor || cursors.has(nextCursor)) break;
    cursors.add(nextCursor);
    params.set(`${side}Cursor`, nextCursor);
  }
  return {
    ok: false,
    status: 502,
    payload: { error: "Across returned an incomplete token catalog." },
  };
}

export async function GET(request: Request) {
  const input = new URL(request.url).searchParams;
  const side = input.get("side");
  const originChainId = Number(input.get("originChainId"));
  const destinationChainId = Number(input.get("destinationChainId"));
  const originToken = input.get("originToken");
  if (
    (side !== "origin" && side !== "destination") ||
    !isAcrossChainId(originChainId) ||
    !isAcrossChainId(destinationChainId) ||
    originChainId === destinationChainId ||
    (originToken !== null &&
      (side !== "destination" || !isAcrossAddress(originToken, originChainId)))
  ) {
    return NextResponse.json({ error: "Invalid Across discovery parameters." }, { status: 400 });
  }
  const params = new URLSearchParams({
    include: "tokens",
    originChainId: String(originChainId),
    destinationChainId: String(destinationChainId),
    reachableOnly: "true",
    limit: "100",
  });
  if (originToken !== null) params.set("originToken", originToken);
  for (const operation of acrossOriginOperations(originChainId)) {
    params.append(
      "capabilities.operations",
      "ecosystem" in operation ? `${operation.kind}:${operation.ecosystem}` : operation.kind
    );
  }
  const chainId = side === "origin" ? originChainId : destinationChainId;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]);
  let result = await tokenCatalog(side, new URLSearchParams(params), chainId, signal);
  if (result.status === 409 && acrossErrorCode(result.payload) === "conflict.cursor_expired") {
    result = await tokenCatalog(side, params, chainId, signal);
  }
  return NextResponse.json(result.payload, { status: result.status });
}
