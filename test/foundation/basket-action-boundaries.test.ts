import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = process.cwd();

function read(relativePath: string): string {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

describe("basket action ownership", () => {
  it("keeps mint and redemption builders on Basket detail only", () => {
    const basketDetail = read("components/baskets/BasketDetailPage.tsx");
    const positionDetail = read("components/positions/PositionDetailPage.tsx");

    expect(basketDetail).toContain("buildMintCall(basketId, amount, wallet, bounds)");
    expect(basketDetail).toContain("buildRedeemCall(basketId, amount, wallet, bounds)");
    expect(basketDetail).toContain("currentBasket.spendableBalance < amount");
    expect(positionDetail).not.toContain("buildMintCall");
    expect(positionDetail).not.toContain("buildRedeemCall");
  });

  it("describes basket creation as minting to the wallet in transaction activity", () => {
    const basketDetail = read("components/baskets/BasketDetailPage.tsx");
    expect(basketDetail).toContain("`Mint ${basket.symbol}`");
  });

  it("refreshes the balance-bearing basket catalog after a swap", () => {
    const basketSwap = read("components/baskets/BasketSwapPanel.tsx");

    expect(basketSwap).toContain("protocolQueryKeys.basketCatalog(");
    expect(basketSwap).toContain("queryClient.refetchQueries({");
  });
});
