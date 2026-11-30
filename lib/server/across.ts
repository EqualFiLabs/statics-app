const ACROSS_LEGACY_BASE = "https://app.across.to/api";
const ACROSS_V1_BASE = "https://api.across.to/v1";

type AcrossResult =
  { ok: true; status: number; payload: unknown } | { ok: false; status: number; payload: unknown };

async function requestAcross(
  url: URL,
  key: string | undefined,
  options: { body?: unknown; signal?: AbortSignal } = {}
): Promise<AcrossResult> {
  if (!key?.trim()) {
    return {
      ok: false,
      status: 503,
      payload: { error: "Across is not configured for this request." },
    };
  }
  try {
    const timeout = AbortSignal.timeout(12_000);
    const response = await fetch(url, {
      method: options.body === undefined ? "GET" : "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${key.trim()}`,
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    const payload: unknown = await response.json().catch(() => null);
    if (payload === null) {
      return {
        ok: false,
        status: response.ok ? 502 : response.status,
        payload: { error: "Across returned an invalid response." },
      };
    }
    return response.ok
      ? { ok: true, status: response.status, payload }
      : { ok: false, status: response.status, payload };
  } catch {
    return { ok: false, status: 502, payload: { error: "Could not reach Across." } };
  }
}

type V1Path = "/capabilities" | "/quotes" | `/quotes/${string}/executions` | `/transfers/${string}`;

export function callAcrossV1(
  path: V1Path,
  options: { params?: URLSearchParams; body?: unknown; signal?: AbortSignal } = {}
) {
  const url = new URL(`${ACROSS_V1_BASE}${path}`);
  if (options.params) url.search = options.params.toString();
  return requestAcross(url, process.env.ACROSS_V1_API_KEY, options);
}

export function getLegacyAcrossStatus(depositTxnRef: string, signal?: AbortSignal) {
  const url = new URL(`${ACROSS_LEGACY_BASE}/deposit/status`);
  url.searchParams.set("depositTxnRef", depositTxnRef);
  return requestAcross(url, process.env.ACROSS_API_KEY, { signal });
}
