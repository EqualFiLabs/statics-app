// @vitest-environment node

import { Keypair, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { decodeFunctionData, erc20Abi } from "viem";

import { readAcrossActions } from "@/lib/portal/across-actions";
import {
  buildAcrossSolanaTransaction,
  readAcrossSolanaSignature,
} from "@/lib/portal/across-solana";
import { isWorseAcrossQuote, readAcrossV1Quote } from "@/lib/portal/across-v1";
import {
  approval,
  evmDeposit,
  evmTerms,
  providerQuote,
  solanaActions,
  solanaTerms,
  spender,
} from "@/test/portal/across-fixtures";

describe("Across v1 pricing and execution", () => {
  it("requires a new review for a reduced floor, higher fee or changed refund path", () => {
    const price = readAcrossV1Quote(providerQuote(), evmTerms);
    expect(isWorseAcrossQuote(price, { ...price, minimumAmount: "969999" })).toBe(true);
    expect(isWorseAcrossQuote(price, { ...price, feeAmount: "20001" })).toBe(true);
    expect(isWorseAcrossQuote(price, { ...price, refunds: [] })).toBe(true);
    expect(isWorseAcrossQuote(price, { ...price, outputAmount: "980001" })).toBe(false);
  });

  it("constructs only exact approvals and preserves the ordered reset and deposit", () => {
    const plan = readAcrossActions(
      [{ ...approval, id: "approval-reset", amount: "0" }, approval, evmDeposit],
      evmTerms
    );
    expect(plan.kind).toBe("evm");
    if (plan.kind !== "evm") return;
    expect(
      plan.approvals.map(({ data }) => decodeFunctionData({ abi: erc20Abi, data }).args)
    ).toEqual([
      [spender, 0n],
      [spender, 1_000_000n],
    ]);
    expect(plan.deposit).toMatchObject({ to: spender, data: evmDeposit.data, value: 0n });
  });

  it("rejects excess allowances and unexpected native token value", () => {
    expect(() =>
      readAcrossActions([{ ...approval, amount: "1000001" }, evmDeposit], evmTerms)
    ).toThrow(/action plan/);
    expect(() => readAcrossActions([{ ...evmDeposit, value: "1" }], evmTerms)).toThrow(
      /action plan/
    );
  });

  it("requires a valid Solana wallet-paid action and reporting step", () => {
    const [send, submit] = solanaActions();
    expect(readAcrossActions([send, submit], solanaTerms)).toMatchObject({ kind: "solana" });
    expect(() => readAcrossActions([send], solanaTerms)).toThrow(/action plan/);
    expect(() =>
      readAcrossActions([send, { ...submit, inputs: ["wrong-action"] }], solanaTerms)
    ).toThrow(/action plan/);
    expect(() =>
      readAcrossActions([{ ...send, feePayer: solanaTerms.inputToken }, submit], solanaTerms)
    ).toThrow(/action plan/);
  });

  it("builds the wallet-paid Solana message and verifies the returned signed message", () => {
    const wallet = Keypair.generate();
    const payer = wallet.publicKey.toBase58();
    const [send, submit] = solanaActions();
    const plan = readAcrossActions(
      [
        {
          ...send,
          feePayer: payer,
          instructions: [
            {
              programId: solanaTerms.inputToken,
              accounts: [{ address: payer, role: "writable_signer" }],
              data: "AQA=",
            },
          ],
        },
        submit,
      ],
      { ...solanaTerms, depositor: payer }
    );
    if (plan.kind !== "solana") throw new Error("Expected a Solana action.");
    const unsigned = buildAcrossSolanaTransaction(plan, Keypair.generate().publicKey.toBase58());
    expect(unsigned.message.staticAccountKeys[0]?.toBase58()).toBe(payer);
    const signed = VersionedTransaction.deserialize(unsigned.serialize());
    signed.sign([wallet]);
    expect(readAcrossSolanaSignature(unsigned, signed.serialize())).toMatch(
      /^[1-9A-HJ-NP-Za-km-z]{86,88}$/
    );
    expect(() => readAcrossSolanaSignature(unsigned, unsigned.serialize())).toThrow(/unsigned/);
  });
});
