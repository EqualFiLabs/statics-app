export const MAX_BASKET_CONSTITUENTS = 16;
const MAX_UINT256 = (1n << 256n) - 1n;
function validateCount(count) {
    if (!Number.isInteger(count) || count < 1 || count > MAX_BASKET_CONSTITUENTS) {
        throw new Error("invalid basket constituent count");
    }
}
/** One minimum width byte followed by raw unsigned big-endian amounts in constituent order. */
export function packBasketAmounts(amounts) {
    validateCount(amounts.length);
    const values = Array.from(amounts, amount => {
        if (typeof amount !== "bigint" || amount < 0n || amount > MAX_UINT256) {
            throw new Error("basket amount must be a uint256");
        }
        return amount.toString(16);
    });
    const width = Math.ceil(Math.max(...values.map(value => value.length)) / 2);
    return `0x${width.toString(16).padStart(2, "0")}${values.map(value => value.padStart(width * 2, "0")).join("")}`;
}
/** Validate a canonical packed vector and optionally match the known constituent count. */
export function unpackBasketAmounts(packed, expectedCount) {
    if (typeof packed !== "string" || packed.length > 2 + 2 * (1 + 32 * MAX_BASKET_CONSTITUENTS) ||
        !/^0x(?:[0-9a-fA-F]{2})+$/.test(packed)) {
        throw new Error("invalid packed basket amounts");
    }
    const width = Number.parseInt(packed.slice(2, 4), 16);
    if (width < 1 || width > 32)
        throw new Error("invalid packed basket amount width");
    const stride = width * 2;
    const count = (packed.length - 4) / stride;
    validateCount(count);
    if (expectedCount !== undefined && count !== expectedCount)
        throw new Error("packed basket amount count mismatch");
    const amounts = Array.from({ length: count }, (_, index) => {
        const offset = 4 + index * stride;
        return BigInt(`0x${packed.slice(offset, offset + stride)}`);
    });
    if (width > 1 && amounts.every(amount => amount < 1n << BigInt((width - 1) * 8))) {
        throw new Error("nonminimal packed basket amount width");
    }
    return amounts;
}
