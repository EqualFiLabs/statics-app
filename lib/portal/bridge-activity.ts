"use client";

import { Connection } from "@solana/web3.js";

import { ACROSS_SOLANA_CHAIN_ID, acrossError } from "@/lib/portal/across";
import { acrossErrorCode, acrossRecord, sameAcrossAddress } from "@/lib/portal/across-v1";
import { SOLANA_MAINNET_RPC_URL } from "@/lib/solana-wallet";

export type BridgeActivityStatus =
  "submitted" | "pending" | "received" | "filled" | "attention" | "expired" | "refunded" | "failed";

export type BridgeProvider = "across" | "layerzero";

export type BridgeActivity = Readonly<{
  id: string;
  wallet: string;
  originChainId: number;
  destinationChainId: number;
  inputSymbol: string;
  outputSymbol: string;
  amount: string;
  depositTxnRef: string;
  status: BridgeActivityStatus;
  createdAt: number;
  provider?: BridgeProvider;
  recipient?: string;
  amountRaw?: string;
  inputToken?: string;
  outputToken?: string;
  guid?: string;
  orderId?: string;
  lookupUntil?: number;
  isTerminal?: boolean;
  trackingPaused?: boolean;
  retryAcknowledged?: boolean;
  solanaExecutionToken?: string;
  fillTxnRef?: string;
  fillChainId?: number;
  refundTxnRef?: string;
  refundChainId?: number;
  error?: string;
}>;

const storageKey = "statics:portal:bridge-activity";
const activityEvent = "statics-bridge-activity-changed";
let activityCache: { raw: string; value: BridgeActivity[] } | null = null;
const statuses = new Set<BridgeActivityStatus>([
  "submitted",
  "pending",
  "received",
  "filled",
  "attention",
  "expired",
  "refunded",
  "failed",
]);

export function readBridgeActivity(wallet?: string): BridgeActivity[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(storageKey) ?? "[]";
  let all = activityCache?.raw === raw ? activityCache.value : null;
  try {
    if (!all) {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      all = parsed
        .filter((item): item is BridgeActivity => {
          if (!item || typeof item !== "object") return false;
          const record = item as Record<string, unknown>;
          return (
            typeof record.id === "string" &&
            typeof record.wallet === "string" &&
            Number.isSafeInteger(record.originChainId) &&
            Number.isSafeInteger(record.destinationChainId) &&
            typeof record.depositTxnRef === "string" &&
            statuses.has(record.status as BridgeActivityStatus)
          );
        })
        .sort((left, right) => right.createdAt - left.createdAt)
        .slice(0, 50);
      activityCache = { raw, value: all };
    }
    return wallet
      ? all.filter((item) => sameAcrossAddress(item.wallet, wallet, item.originChainId))
      : all;
  } catch {
    return [];
  }
}

export function writeBridgeActivity(activity: BridgeActivity) {
  const current = readBridgeActivity();
  const next = [activity, ...current.filter((item) => item.id !== activity.id)].slice(0, 50);
  window.localStorage.setItem(storageKey, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent(activityEvent));
}

export function updateBridgeActivity(id: string, update: Partial<BridgeActivity>) {
  const current = readBridgeActivity();
  const item = current.find((activity) => activity.id === id);
  if (item) writeBridgeActivity({ ...item, ...update });
}

export function subscribeBridgeActivity(listener: () => void) {
  window.addEventListener(activityEvent, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(activityEvent, listener);
    window.removeEventListener("storage", listener);
  };
}

const terminalStatuses = new Set<BridgeActivityStatus>(["filled", "expired", "refunded", "failed"]);
const refreshes = new Map<string, Promise<BridgeActivity>>();
let solanaConnection: Connection | undefined;

export function bridgeActivityNeedsRefresh(activity: BridgeActivity) {
  return activity.orderId
    ? !activity.isTerminal && !activity.trackingPaused
    : !terminalStatuses.has(activity.status);
}

function saveBridgeUpdate(activity: BridgeActivity, update: Partial<BridgeActivity>) {
  const current = readBridgeActivity().find((item) => item.id === activity.id) ?? activity;
  if (current.orderId && current.isTerminal) return current;
  if (
    Object.entries(update).every(([key, value]) => current[key as keyof BridgeActivity] === value)
  ) {
    return current;
  }
  const next = { ...current, ...update };
  writeBridgeActivity(next);
  return next;
}

async function recoverSolanaExecution(activity: BridgeActivity): Promise<Partial<BridgeActivity>> {
  const { orderId, solanaExecutionToken, depositTxnRef, originChainId } = activity;
  if (!solanaExecutionToken || !depositTxnRef || originChainId !== ACROSS_SOLANA_CHAIN_ID)
    return {};
  solanaConnection ??= new Connection(SOLANA_MAINNET_RPC_URL, "confirmed");
  const {
    value: [signature],
  } = await solanaConnection.getSignatureStatuses([depositTxnRef], {
    searchTransactionHistory: true,
  });
  if (!signature) return {};
  if (signature.err) {
    return {
      status: "failed",
      isTerminal: true,
      solanaExecutionToken: undefined,
      error: "The Across transaction reverted on Solana.",
    };
  }
  if (
    signature.confirmationStatus !== "confirmed" &&
    signature.confirmationStatus !== "finalized"
  ) {
    return {};
  }

  // A retry reports the same confirmed signature. It never sends the transaction again.
  const response = await fetch("/api/across/execute", {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ orderId, txnRef: depositTxnRef, executionToken: solanaExecutionToken }),
  });
  if (response.ok)
    return {
      status: "pending",
      solanaExecutionToken: undefined,
      trackingPaused: false,
      error: undefined,
    };
  const body: unknown = await response.json().catch(() => null);
  const code = acrossErrorCode(body);
  const retryable =
    response.status >= 500 ||
    response.status === 429 ||
    code === "conflict.submission_state_unknown" ||
    code === "execution.tx_report_unverified";
  return {
    status: "attention",
    error: acrossError(body, "Across has not accepted the Solana transaction reference."),
    ...(retryable ? {} : { solanaExecutionToken: undefined }),
  };
}

async function refreshAcrossOrder(activity: BridgeActivity) {
  const lookupExpired = activity.lookupUntil !== undefined && Date.now() > activity.lookupUntil;
  const [response, recovery] = await Promise.all([
    fetch(`/api/across/status?orderId=${encodeURIComponent(activity.orderId!)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null),
    lookupExpired ? Promise.resolve({}) : recoverSolanaExecution(activity).catch(() => ({})),
  ]);
  const body = acrossRecord(await response?.json().catch(() => null));
  if (response?.status === 404 && acrossErrorCode(body) === "not_found.transfer" && lookupExpired) {
    return saveBridgeUpdate(activity, {
      status: "attention",
      trackingPaused: true,
      error:
        "Across has not indexed this order. Check the transaction reference or order ID before retrying.",
    });
  }
  if (!response?.ok) return saveBridgeUpdate(activity, recovery);

  const state = acrossRecord(body.status);
  const status: BridgeActivityStatus | undefined =
    state.state === "completed"
      ? "filled"
      : state.state === "refunded"
        ? "refunded"
        : state.state === "failed"
          ? state.reason === "expired"
            ? "expired"
            : "failed"
          : state.state === "pending"
            ? "pending"
            : undefined;
  if (!status || typeof state.isTerminal !== "boolean") return activity;

  const entries = Array.isArray(body.transactions) ? body.transactions.map(acrossRecord) : [];
  const deposit = entries.find(
    (entry) => entry.type === "deposit" && entry.chainId === activity.originChainId
  );
  const fill = entries.find((entry) => entry.type === "fill");
  const refund = entries.find((entry) => entry.type === "refund");
  const update: Partial<BridgeActivity> = {
    status,
    isTerminal: state.isTerminal,
    trackingPaused: false,
    retryAcknowledged: undefined,
    error:
      (status === "failed" || status === "expired" || status === "refunded") &&
      typeof state.description === "string"
        ? state.description
        : undefined,
    ...(typeof deposit?.txnRef === "string" ? { depositTxnRef: deposit.txnRef } : {}),
    ...(typeof fill?.txnRef === "string" && typeof fill.chainId === "number"
      ? { fillTxnRef: fill.txnRef, fillChainId: fill.chainId }
      : {}),
    ...(typeof refund?.txnRef === "string" && typeof refund.chainId === "number"
      ? { refundTxnRef: refund.txnRef, refundChainId: refund.chainId }
      : {}),
    ...(state.isTerminal ? { solanaExecutionToken: undefined } : {}),
  };
  return saveBridgeUpdate(activity, {
    ...update,
    ...(!state.isTerminal && status === "pending" ? recovery : {}),
  });
}

export function refreshBridgeActivity(activity: BridgeActivity): Promise<BridgeActivity> {
  const inFlight = refreshes.get(activity.id);
  if (inFlight) return inFlight;

  const current = readBridgeActivity().find((item) => item.id === activity.id) ?? activity;
  if (current.orderId ? current.isTerminal : terminalStatuses.has(current.status)) {
    return Promise.resolve(current);
  }
  const refresh = (current.orderId ? refreshAcrossOrder(current) : refreshLegacyBridge(current))
    .catch(() => current)
    .finally(() => refreshes.delete(activity.id));
  refreshes.set(activity.id, refresh);
  return refresh;
}

export async function acknowledgeAcrossRetry(activity: BridgeActivity) {
  if (!activity.orderId || !activity.trackingPaused || activity.isTerminal) return;
  const current = await refreshBridgeActivity(activity);
  if (current.trackingPaused && !current.isTerminal) {
    saveBridgeUpdate(current, { retryAcknowledged: true });
  }
}

async function refreshLegacyBridge(activity: BridgeActivity) {
  const layerZero = activity.provider === "layerzero";
  if (layerZero && (!activity.recipient || !activity.amountRaw)) return activity;
  const response = await fetch(
    layerZero
      ? `/api/layerzero/status?${new URLSearchParams({
          txHash: activity.depositTxnRef,
          originChainId: String(activity.originChainId),
          destinationChainId: String(activity.destinationChainId),
          recipient: activity.recipient!,
          amountRaw: activity.amountRaw!,
        })}`
      : `/api/across/status?depositTxnRef=${encodeURIComponent(activity.depositTxnRef)}`,
    { cache: "no-store" }
  );
  const payload: unknown = await response.json().catch(() => ({}));
  if (!response.ok || !payload || typeof payload !== "object") return activity;
  const record = payload as Record<string, unknown>;
  const rawStatus = typeof record.status === "string" ? record.status.toLowerCase() : "";
  const status = statuses.has(rawStatus as BridgeActivityStatus)
    ? (rawStatus as BridgeActivityStatus)
    : activity.status;
  const fillTxnRef = [record.fillTxnRef, record.fillTxHash, record.destinationTxnRef].find(
    (value): value is string => typeof value === "string" && value.length > 0
  );
  const guid = typeof record.guid === "string" ? record.guid : undefined;
  const error = typeof record.error === "string" ? record.error : undefined;
  return saveBridgeUpdate(activity, {
    status,
    error,
    ...(fillTxnRef ? { fillTxnRef } : {}),
    ...(guid ? { guid } : {}),
  });
}
