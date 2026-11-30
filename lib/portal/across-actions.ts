import { encodeFunctionData, erc20Abi, getAddress, isAddress, zeroAddress } from "viem";

import {
  ACROSS_SOLANA_CHAIN_ID,
  normalizeAcrossTransaction,
  type AcrossTransaction,
} from "@/lib/portal/across";
import {
  acrossRecord,
  isAcrossNativeEvmToken,
  sameAcrossAddress,
  type AcrossTransferTerms,
} from "@/lib/portal/across-v1";
import { isSolanaAddress } from "@/lib/portal/solana";

const SOLANA_ROLES = ["readonly", "writable", "readonly_signer", "writable_signer"] as const;
type SolanaAccountRole = (typeof SOLANA_ROLES)[number];

type SolanaInstruction = {
  programId: string;
  data: string;
  accounts: { address: string; role: SolanaAccountRole }[];
};

export type AcrossActionPlan =
  | { kind: "evm"; approvals: AcrossTransaction[]; deposit: AcrossTransaction }
  | { kind: "solana"; feePayer: string; instructions: SolanaInstruction[]; expiresAt: number };

function invalidActions(): never {
  throw new Error("Across returned an unsupported wallet action plan for this transfer.");
}

function readSolanaInstructions(value: unknown, depositor: string) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) invalidActions();
  return value.map((raw): SolanaInstruction => {
    const { programId, data, accounts } = acrossRecord(raw);
    if (
      !isSolanaAddress(programId) ||
      typeof data !== "string" ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data) ||
      data.length > 1644 ||
      !Array.isArray(accounts) ||
      accounts.length > 64
    )
      invalidActions();
    return {
      programId,
      data,
      accounts: accounts.map((rawAccount) => {
        const { address, role } = acrossRecord(rawAccount);
        if (
          !isSolanaAddress(address) ||
          !SOLANA_ROLES.includes(role as SolanaAccountRole) ||
          ((role === "readonly_signer" || role === "writable_signer") && address !== depositor)
        )
          invalidActions();
        return { address, role: role as SolanaAccountRole };
      }),
    };
  });
}

export function readAcrossActions(
  actions: readonly unknown[],
  terms: AcrossTransferTerms
): AcrossActionPlan {
  const rows = actions.map(acrossRecord);
  const { originChainId, depositor, inputToken } = terms;
  if (originChainId === ACROSS_SOLANA_CHAIN_ID) {
    const [send, submit] = rows;
    const expiresAt = typeof send?.expiresAt === "string" ? Date.parse(send.expiresAt) : NaN;
    if (
      rows.length !== 2 ||
      send?.kind !== "send_transaction" ||
      send.ecosystem !== "solana" ||
      send.chainId !== originChainId ||
      send.id !== "spl-delegate-approve" ||
      send.feePayer !== depositor ||
      send.sponsoredBy !== undefined ||
      !Number.isFinite(expiresAt) ||
      submit?.kind !== "submit_execution" ||
      submit.id !== "submit-execution" ||
      !Array.isArray(submit.inputs) ||
      submit.inputs.length !== 1 ||
      submit.inputs[0] !== send.id
    )
      invalidActions();
    return {
      kind: "solana",
      feePayer: depositor,
      expiresAt,
      instructions: readSolanaInstructions(send.instructions, depositor),
    };
  }

  const store = rows.at(-1);
  if (
    rows.length > 3 ||
    store?.kind !== "send_transaction" ||
    store.id !== "prefunded-store" ||
    store.ecosystem !== "evm" ||
    typeof store.value !== "string"
  )
    invalidActions();
  const deposit = normalizeAcrossTransaction(store, {
    chainId: originChainId,
    wallet: getAddress(depositor),
  });
  const native = isAcrossNativeEvmToken(inputToken);
  const amount = BigInt(terms.amount);
  if (
    deposit.to === zeroAddress ||
    deposit.data.length < 10 ||
    deposit.data.length % 2 !== 0 ||
    deposit.value !== (native ? amount : 0n)
  )
    invalidActions();

  const approvalRows = rows.slice(0, -1);
  if (native && approvalRows.length) invalidActions();
  const approvals = approvalRows.map((action, index) => {
    const reset = approvalRows.length === 2 && index === 0;
    if (
      action.kind !== "approve_token" ||
      action.ecosystem !== "evm" ||
      action.chainId !== originChainId ||
      action.id !== (reset ? "approval-reset" : "approval") ||
      typeof action.tokenAddress !== "string" ||
      !isAddress(action.tokenAddress) ||
      !sameAcrossAddress(action.tokenAddress, inputToken, originChainId) ||
      typeof action.spender !== "string" ||
      !isAddress(action.spender) ||
      action.spender.toLowerCase() === zeroAddress ||
      typeof action.amount !== "string" ||
      !/^\d{1,78}$/.test(action.amount) ||
      BigInt(action.amount) !== (reset ? 0n : amount)
    )
      invalidActions();
    return {
      to: getAddress(action.tokenAddress),
      chainId: originChainId,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [getAddress(action.spender), BigInt(action.amount)],
      }),
      value: 0n,
    };
  });
  if (
    approvalRows.length === 2 &&
    String(approvalRows[0]?.spender).toLowerCase() !==
      String(approvalRows[1]?.spender).toLowerCase()
  ) {
    invalidActions();
  }
  return { kind: "evm", approvals, deposit };
}
