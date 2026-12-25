import type { Hex } from "viem";
export declare const MAX_BASKET_CONSTITUENTS = 16;
/** One minimum width byte followed by raw unsigned big-endian amounts in constituent order. */
export declare function packBasketAmounts(amounts: readonly bigint[]): Hex;
/** Validate a canonical packed vector and optionally match the known constituent count. */
export declare function unpackBasketAmounts(packed: Hex, expectedCount?: number): bigint[];
