import { describe, expect, it } from "vitest";

import { readBasketConversionAction } from "@/lib/baskets/conversion-navigation";

describe("basket conversion navigation", () => {
  it("accepts only supported conversion actions", () => {
    expect(readBasketConversionAction("redeem")).toBe("redeem");
    expect(readBasketConversionAction(["mint", "redeem"])).toBe("mint");
    expect(readBasketConversionAction("swap")).toBe("mint");
    expect(readBasketConversionAction(undefined)).toBe("mint");
  });
});
