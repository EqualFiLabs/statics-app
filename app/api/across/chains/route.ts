import { NextResponse } from "next/server";

import { acrossRecord, isAcrossChainId } from "@/lib/portal/across-v1";
import { callAcrossV1 } from "@/lib/server/across";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const result = await callAcrossV1("/capabilities", {
    params: new URLSearchParams({ include: "chains" }),
    signal: request.signal,
  });
  if (!result.ok) return NextResponse.json(result.payload, { status: result.status });

  const { chains } = acrossRecord(result.payload);
  if (!Array.isArray(chains)) {
    return NextResponse.json(
      { error: "Across returned an invalid chain catalog." },
      { status: 502 }
    );
  }
  return NextResponse.json(
    chains.flatMap((item: unknown) => {
      const chain = acrossRecord(item);
      return isAcrossChainId(chain.chainId) &&
        (chain.namespace === "evm" || chain.namespace === "solana") &&
        typeof chain.displayName === "string"
        ? [
            {
              chainId: chain.chainId,
              name: chain.displayName,
              canBeOrigin: chain.canBeOrigin === true,
              canBeDestination: chain.canBeDestination === true,
            },
          ]
        : [];
    })
  );
}
