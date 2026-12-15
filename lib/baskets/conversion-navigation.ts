export type BasketConversionAction = "mint" | "redeem";

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function readBasketConversionAction(
  value: string | string[] | undefined
): BasketConversionAction {
  return firstValue(value) === "redeem" ? "redeem" : "mint";
}
