import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { Buffer } from "buffer";

import type { AcrossActionPlan } from "@/lib/portal/across-actions";

export function buildAcrossSolanaTransaction(
  plan: Extract<AcrossActionPlan, { kind: "solana" }>,
  recentBlockhash: string
) {
  const instructions = plan.instructions.map(
    (instruction) =>
      new TransactionInstruction({
        programId: new PublicKey(instruction.programId),
        data: Buffer.from(instruction.data, "base64"),
        keys: instruction.accounts.map(({ address, role }) => ({
          pubkey: new PublicKey(address),
          isSigner: role.endsWith("_signer"),
          isWritable: role.startsWith("writable"),
        })),
      })
  );
  const message = new TransactionMessage({
    payerKey: new PublicKey(plan.feePayer),
    recentBlockhash,
    instructions,
  }).compileToV0Message();
  return new VersionedTransaction(message);
}

export function readAcrossSolanaSignature(unsigned: VersionedTransaction, signedBytes: Uint8Array) {
  const signed = VersionedTransaction.deserialize(signedBytes);
  const signature = signed.signatures[0];
  if (
    !Buffer.from(unsigned.message.serialize()).equals(Buffer.from(signed.message.serialize())) ||
    signed.signatures.length !== 1 ||
    !signature?.some((byte) => byte !== 0)
  )
    throw new Error("The Solana wallet returned a different or unsigned bridge transaction.");
  return bs58.encode(signature);
}
