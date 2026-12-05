/**
 * dsh-session-cost — OpenCode GO plan quota query.
 *
 * OpenCode GO (the subscription tier of OpenCode Zen) reports its rolling
 * 5-hour / weekly / monthly windows at `GET {base}/v1/usage`, bearer-
 * authenticated with the same key the `opencode-go` model route uses. The
 * endpoint is not in OpenCode's public docs: it landed upstream in
 * anomalyco/opencode#16513 and is what every community consumer reads. The
 * response carries a percentage only — the dollar caps live server-side — so
 * the window limits exported below are DISPLAY defaults a user can override,
 * never a billing fact.
 *
 * Parsing is deliberately tolerant the way `balance.js` is: an unusable field
 * drops that field, an unusable window drops that window, and only "no window
 * at all" fails the payload.
 *
 * @module dsh-session-cost/quota
 */

/** Gateway base used when neither the source nor the model route states one. */
export const OPENCODE_GO_DEFAULT_BASE_URL = "https://opencode.ai/zen/go";
/** The three windows the gateway reports, in display order. */
export const OPENCODE_GO_WINDOWS = ["rolling", "weekly", "monthly"];
/**
 * Display-only dollar caps for the three windows. They are the published plan
 * parameters; the API never returns them, and they may change without notice,
 * which is why every source can override them in config.
 */
export const OPENCODE_GO_WINDOW_LIMITS = { rolling: 12, weekly: 30, monthly: 60 };

/**
 * Turn a configured base URL into the usage endpoint.
 *
 * Accepts both shapes the ecosystem uses — the API base
 * (`https://opencode.ai/zen/go/v1`, what the pi-ai route stores) and the
 * gateway root (`https://opencode.ai/zen/go`) — because a trailing `/v1` is
 * easy to add or omit and neither is wrong.
 * @param baseURL - configured or default base URL.
 * @returns absolute usage URL.
 */
export function usageUrlOf(baseURL) {
	return `${gatewayRootOf(baseURL)}/v1/usage`;
}

/** Turn a configured base URL into the model-catalog endpoint. */
export function modelsUrlOf(baseURL) {
	return `${gatewayRootOf(baseURL)}/v1/models`;
}

/** Normalize any accepted base URL to the gateway root (no trailing `/`, no `/v1`). */
function gatewayRootOf(baseURL) {
	const raw = typeof baseURL === "string" && baseURL.trim() !== "" ? baseURL.trim() : OPENCODE_GO_DEFAULT_BASE_URL;
	return raw.replace(/\/+$/, "").replace(/\/v1$/, "");
}

function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Failure packet shared by the parser and the query wrapper. */
function failure(code, message, httpStatus) {
	const error = new Error(message);
	error.providerStatus = code;
	if (httpStatus !== void 0) error.httpStatus = httpStatus;
	return error;
}

/**
 * Parse one window (`{ status, percent, resetsAt }`).
 * @returns the window, or undefined when it carries no usable percentage.
 */
function windowOf(value) {
	if (!isRecord(value)) return void 0;
	const percent = value.percent;
	if (typeof percent !== "number" || !Number.isFinite(percent)) return void 0;
	const status = value.status === "ok" || value.status === "rate-limited" ? value.status : "unknown";
	const resetsAt = typeof value.resetsAt === "string" && Number.isFinite(Date.parse(value.resetsAt))
		? value.resetsAt
		: void 0;
	return {
		status,
		percent: Math.min(100, Math.max(0, percent)),
		...(resetsAt === void 0 ? {} : { resetsAt })
	};
}

/**
 * Normalize an HTTP status + JSON body into `{ windows }` or a thrown,
 * status-tagged error.
 *
 * Status mapping matches the ecosystem's reading of the gateway: 401 is a
 * missing/unknown key, 403 means the key has no GO subscription at all.
 * @param status - upstream HTTP status.
 * @param body - parsed JSON, or undefined when the body was not JSON.
 */
export function parseUsageResponse(status, body) {
	if (status === 401) throw failure("unauthorized", "usage API returned HTTP 401", status);
	if (status === 403) throw failure("no-subscription", "usage API returned HTTP 403", status);
	if (status === 429) throw failure("rate-limited", "usage API returned HTTP 429", status);
	if (status < 200 || status >= 300) {
		throw failure(status >= 500 ? "unavailable" : "invalid-response", `usage API returned HTTP ${status}`, status);
	}
	if (!isRecord(body) || !isRecord(body.usage)) {
		throw failure("invalid-response", "usage response has no usage object", status);
	}
	const windows = {};
	for (const key of OPENCODE_GO_WINDOWS) {
		const window = windowOf(body.usage[key]);
		if (window !== void 0) windows[key] = window;
	}
	if (Object.keys(windows).length === 0) {
		throw failure("invalid-response", "usage response has no usable window", status);
	}
	return { windows };
}

/**
 * Query the GO plan quota. Throws an error tagged with `providerStatus` on
 * transport, HTTP, or shape problems; the caller decides what to show.
 * @param options - `baseURL`, `apiKey`, timeout and a fetch override for tests.
 */
export async function queryOpencodeGoUsage({ baseURL, apiKey, timeoutMs = 15000, fetchImpl = fetch }) {
	const response = await fetchImpl(usageUrlOf(baseURL), {
		headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
		signal: AbortSignal.timeout(timeoutMs)
	});
	let body;
	try {
		body = await response.json();
	} catch {
		body = void 0;
	}
	return parseUsageResponse(response.status, body);
}

/**
 * Attach the configured dollar caps to the parsed windows.
 *
 * `usedUsd` is `percent × limit`, i.e. the spend the gateway is metering — the
 * number the panel shows in its "dollar" display mode. It is a derived display
 * value: the authoritative figure stays `percent`.
 * @param windows - parsed windows.
 * @param limits - per-window caps, may be partial.
 */
export function withWindowLimits(windows, limits) {
	const out = {};
	for (const key of OPENCODE_GO_WINDOWS) {
		const window = windows?.[key];
		if (window === void 0) continue;
		const limit = typeof limits?.[key] === "number" && Number.isFinite(limits[key]) && limits[key] > 0
			? limits[key]
			: OPENCODE_GO_WINDOW_LIMITS[key];
		const used = Math.round((window.percent / 100) * limit * 100) / 100;
		out[key] = { ...window, limitUsd: limit, usedUsd: used, remainingUsd: Math.round((limit - used) * 100) / 100 };
	}
	return out;
}

/** Map any thrown error to a stable provider status string (mirrors balance.js). */
export function quotaStatusOf(error) {
	if (error?.providerStatus !== void 0) return error.providerStatus;
	if (error?.name === "TimeoutError" || error?.name === "AbortError") return "unavailable";
	return "unavailable";
}
