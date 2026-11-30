import { ACROSS_SOLANA_CHAIN_ID } from "@/lib/portal/across";

export const originToken = {
  chainId: 8_453,
  address: "0x1111111111111111111111111111111111111111",
  name: "Input",
  symbol: "USDC",
  decimals: 6,
};
export const destinationToken = {
  chainId: 4_663,
  address: "0x2222222222222222222222222222222222222222",
  name: "Output",
  symbol: "USDG",
  decimals: 6,
};
export const depositor = "0x3333333333333333333333333333333333333333";
export const recipient = "0x4444444444444444444444444444444444444444";
export const spender = "0x5555555555555555555555555555555555555555";
export const orderId = `0x${"ab".repeat(32)}`;
export const depositHash = `0x${"cd".repeat(32)}`;
export const solanaWallet = "11111111111111111111111111111111";
export const solanaMint = "So11111111111111111111111111111111111111112";
export const solanaTxnRef = "2".repeat(88);

export const evmTerms = {
  originChainId: originToken.chainId,
  destinationChainId: destinationToken.chainId,
  inputToken: originToken.address,
  outputToken: destinationToken.address,
  amount: "1000000",
  depositor,
  recipient,
};

export const solanaTerms = {
  ...evmTerms,
  originChainId: ACROSS_SOLANA_CHAIN_ID,
  inputToken: solanaMint,
  depositor: solanaWallet,
};

export const approval = {
  id: "approval",
  chainId: originToken.chainId,
  kind: "approve_token",
  ecosystem: "evm",
  tokenAddress: originToken.address,
  spender,
  amount: evmTerms.amount,
};

export const evmDeposit = {
  id: "prefunded-store",
  chainId: originToken.chainId,
  kind: "send_transaction",
  ecosystem: "evm",
  to: spender,
  data: "0x12345678",
  value: "0",
};

export function solanaActions() {
  return [
    {
      id: "spl-delegate-approve",
      chainId: ACROSS_SOLANA_CHAIN_ID,
      kind: "send_transaction",
      ecosystem: "solana",
      feePayer: solanaWallet,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      instructions: [
        {
          programId: solanaMint,
          accounts: [{ address: solanaWallet, role: "writable_signer" }],
          data: "AQA=",
        },
      ],
    },
    { kind: "submit_execution", id: "submit-execution", inputs: ["spl-delegate-approve"] },
  ];
}

export function providerQuote(terms = evmTerms) {
  const solana = terms.originChainId === ACROSS_SOLANA_CHAIN_ID;
  const originChain = { chainId: terms.originChainId, displayName: solana ? "Solana" : "Base" };
  const destinationChain = { chainId: terms.destinationChainId, displayName: "Robinhood" };
  const origin = { ...originToken, chainId: terms.originChainId, address: terms.inputToken };
  return {
    orderId,
    amountType: "exact_input",
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    originValidUntil: new Date(Date.now() + 900_000).toISOString(),
    expectedFillTimeMs: 2_500,
    origin: {
      token: origin,
      amount: terms.amount,
      maxAmount: terms.amount,
      depositor: { address: terms.depositor, chain: originChain },
    },
    destination: {
      token: { ...destinationToken, chainId: terms.destinationChainId, address: terms.outputToken },
      amount: "980000",
      minAmount: "970000",
      recipient: { address: terms.recipient, chain: destinationChain },
    },
    fee: { totalFee: { amount: "20000", amountUsd: "0.02" } },
    refundTo: [{ token: origin, refundAddress: { address: terms.depositor, chain: originChain } }],
    nextActions: solana ? solanaActions() : [approval, evmDeposit],
  };
}
