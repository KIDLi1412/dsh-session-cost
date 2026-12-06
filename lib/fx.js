/**
 * dsh-session-cost — USD/CNY display rate.
 *
 * The panel can show its totals in one currency; converting a list-price
 * estimate needs a rate. This module asks two keyless public endpoints (ECB
 * data first, then er-api) and hands back the first plausible answer. It is a
 * DISPLAY convenience: nothing is billed at this rate, and the plugin keeps the
 * user's manually configured rate as the fallback when both endpoints fail.
 *
 * @module dsh-session-cost/fx
 */

/** How long one fetched rate is trusted. */
export const FX_TTL_MS = 6 * 60 * 60 * 1000;

/** Sanity band for USD/CNY; anything outside it is treated as garbage. */
const RATE_MIN = 4;
const RATE_MAX = 12;

/** Keyless sources, in preference order. */
const SOURCES = [
	{
		name: "frankfurter",
		url: "https://api.frankfurter.app/latest?from=USD&to=CNY",
		parse: (body) => body?.rates?.CNY
	},
	{
		name: "er-api",
		url: "https://open.er-api.com/v6/latest/USD",
		parse: (body) => body?.rates?.CNY
	}
];

function taggedError(status, message) {
	const error = new Error(message);
	error.providerStatus = status;
	return error;
}

/**
 * Pull a plausible USD/CNY rate out of one payload.
 * @returns the number, or null when the payload has no usable rate.
 */
export function parseFxRate(name, body) {
	const source = SOURCES.find((candidate) => candidate.name === name);
	const value = source === void 0 ? void 0 : source.parse(body);
	return typeof value === "number" && Number.isFinite(value) && value >= RATE_MIN && value <= RATE_MAX ? value : null;
}

/**
 * Query the rate from the first endpoint that answers usefully.
 * @param options - `{ fetchImpl, timeoutMs }` (tests inject both).
 * @returns `{ rate, source }`.
 * @throws a tagged error when every endpoint fails.
 */
export async function queryUsdCnyRate({ fetchImpl = fetch, timeoutMs = 8000 } = {}) {
	let lastError = null;
	for (const source of SOURCES) {
		try {
			const response = await fetchImpl(source.url, {
				headers: { accept: "application/json" },
				signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
					? AbortSignal.timeout(timeoutMs)
					: void 0
			});
			if (response?.ok !== true) {
				lastError = taggedError("unavailable", `${source.name} returned HTTP ${response?.status ?? "?"}`);
				continue;
			}
			const body = await response.json();
			const rate = parseFxRate(source.name, body);
			if (rate === null) {
				lastError = taggedError("invalid-response", `${source.name} returned no plausible USD/CNY rate`);
				continue;
			}
			return { rate, source: source.name };
		} catch (error) {
			lastError = taggedError("unavailable", `${source.name} unreachable: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	throw lastError ?? taggedError("unavailable", "no FX source answered");
}

/** Status string for a rate failure. */
export function fxStatusOf(error) {
	return typeof error?.providerStatus === "string" ? error.providerStatus : "unavailable";
}
