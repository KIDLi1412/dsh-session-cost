/**
 * dsh-session-cost — model catalog pricing for subscription routes.
 *
 * OpenCode GO bills a subscription, so its models have no CNY rate in
 * ./cost.js and reach the panel as 未计价. The gateway publishes a public price
 * list (`GET {gateway}/v1/models`, USD per 1M tokens) whose shape is the
 * gateway's own: `cost.text.input.price` / `cost.text.output.price`, cache
 * rates nested under the token slot they belong to
 * (`cost.text.input.cache.read` / `.write`), and optional `overrides`
 * (context-length tiers) and `multipliers` (time-of-day factors). This module
 * fetches and normalizes the BASE prices — overrides and multipliers are not
 * applied, so the figure is a base list-price equivalent, not a bill.
 *
 * Parsing is deliberately tolerant — the endpoint is undocumented and its
 * envelope has moved once already — and every failure is a plain, tagged error
 * so the route can isolate one source from another.
 *
 * @module dsh-session-cost/catalog
 */

import { modelsUrlOf } from "./quota.js";

/**
 * Extract a USD-per-1M price from one models.dev cost slot.
 * Accepts either a bare number or `{ price: number }`.
 */
function priceOf(slot) {
	const value = slot !== null && typeof slot === "object" ? slot.price : slot;
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Normalize one catalog entry.
 * @returns `{ id, input, output, cacheRead, cacheWrite }` or null when the entry
 *   is unusable (no id, no input AND no output price).
 */
export function normalizeCatalogModel(raw) {
	if (raw === null || typeof raw !== "object") return null;
	const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : (typeof raw.model === "string" ? raw.model : "");
	if (id === "") return null;
	const text = raw.cost?.text ?? raw.cost ?? null;
	const input = priceOf(text?.input);
	const output = priceOf(text?.output);
	if (input === null && output === null) return null;
	// The gateway (OpenCode GO) nests cache rates under the token slot they
	// apply to: `cost.text.input.cache.read` / `.write`. The models.dev layout
	// keeps them at `cost.text.cache.{read,write}` — accept both, input slot
	// first.
	const cacheRead = priceOf(text?.input?.cache?.read) ?? priceOf(text?.output?.cache?.read) ?? priceOf(text?.cache?.read);
	const cacheWrite = priceOf(text?.input?.cache?.write) ?? priceOf(text?.output?.cache?.write) ?? priceOf(text?.cache?.write);
	return {
		id,
		input: input ?? 0,
		output: output ?? 0,
		// Cache rates fall back to the input rate: that is what an unknown cache
		// price would bill anyway, and it keeps the estimate conservative.
		cacheRead: cacheRead ?? input ?? 0,
		cacheWrite: cacheWrite ?? input ?? 0
	};
}

/** Pull the model array out of the envelope shapes the endpoint has used. */
function modelListOf(body) {
	if (Array.isArray(body)) return body;
	if (body === null || typeof body !== "object") return [];
	for (const key of ["data", "models", "items"]) {
		const value = body[key];
		if (Array.isArray(value)) return value;
		// `{ models: { "id": {...} } }` — map each entry back to an object.
		if (value !== null && typeof value === "object") {
			return Object.entries(value).map(([id, entry]) => ({
				...(entry !== null && typeof entry === "object" ? entry : {}),
				id: typeof entry?.id === "string" ? entry.id : id
			}));
		}
	}
	return [];
}

function taggedError(status, message) {
	const error = new Error(message);
	error.providerStatus = status;
	return error;
}

/**
 * Parse a `/v1/models` response.
 * @param status - HTTP status.
 * @param body - parsed JSON (undefined when the body was not JSON).
 * @returns `{ models: { [id]: { input, output, cacheRead, cacheWrite } } }`.
 */
export function parseModelsResponse(status, body) {
	if (status === 401) throw taggedError("unauthorized", "models API returned HTTP 401");
	if (status === 403) throw taggedError("no-subscription", "models API returned HTTP 403");
	if (status === 429) throw taggedError("rate-limited", "models API returned HTTP 429");
	if (status >= 500) throw taggedError("unavailable", `models API returned HTTP ${status}`);
	if (status < 200 || status >= 300) throw taggedError("invalid-response", `models API returned HTTP ${status}`);
	const list = modelListOf(body);
	if (list.length === 0) throw taggedError("invalid-response", "models API returned no models");
	const models = {};
	for (const raw of list) {
		const model = normalizeCatalogModel(raw);
		if (model === null) continue;
		models[model.id] = {
			input: model.input,
			output: model.output,
			cacheRead: model.cacheRead,
			cacheWrite: model.cacheWrite
		};
	}
	if (Object.keys(models).length === 0) throw taggedError("invalid-response", "models API returned no usable price");
	return { models };
}

/**
 * Query one gateway's model catalog.
 * @param options - `{ baseURL, apiKey, timeoutMs, fetchImpl }`.
 * @returns `{ models }` (see {@link parseModelsResponse}).
 */
export async function queryOpencodeGoModels({ baseURL, apiKey, timeoutMs = 15000, fetchImpl = fetch }) {
	const url = modelsUrlOf(baseURL);
	let response;
	try {
		response = await fetchImpl(url, {
			headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
			signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
				? AbortSignal.timeout(timeoutMs)
				: void 0
		});
	} catch (error) {
		throw taggedError("unavailable", `models API unreachable: ${error instanceof Error ? error.message : String(error)}`);
	}
	let body;
	try {
		body = await response.json();
	} catch {
		body = void 0;
	}
	return parseModelsResponse(response.status, body);
}

/** Status string for a catalog failure (mirrors quota's mapping). */
export function catalogStatusOf(error) {
	const status = error?.providerStatus;
	return typeof status === "string" ? status : "unavailable";
}
