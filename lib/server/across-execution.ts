import { createHmac, timingSafeEqual } from "node:crypto";

function executionMac(orderId: string, expiresAt: number) {
  const apiKey = process.env.ACROSS_V1_API_KEY?.trim();
  if (!apiKey) return null;
  return createHmac("sha256", apiKey)
    .update(`statics:across:solana-execution:${orderId}:${expiresAt}`)
    .digest();
}

export function createAcrossExecutionToken(orderId: string, expiresAt: number) {
  const mac = executionMac(orderId, expiresAt);
  if (!mac) throw new Error("Across is not configured.");
  return `${expiresAt}.${mac.toString("hex")}`;
}

export function acceptsAcrossExecutionToken(orderId: string, token: unknown) {
  if (typeof token !== "string" || !/^\d{13}\.[\da-f]{64}$/.test(token)) return false;
  const [stamp, hex] = token.split(".");
  const expiresAt = Number(stamp);
  if (Date.now() > expiresAt) return false;
  const expected = executionMac(orderId, expiresAt);
  return expected !== null && timingSafeEqual(expected, Buffer.from(hex!, "hex"));
}
