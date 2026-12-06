/**
 * dsh-session-cost — API balance/quota sources.
 *
 * One plugin can watch several providers, each with its own credential
 * reference, endpoint and unit. This module owns the provider registry, the
 * ordered source list that comes from plugin config, credential resolution
 * through DSH's settings/credentials seams, and a small TTL + single-flight
 * cache so a panel refresh never stampedes an upstream.
 *
 * Every reader returns the same envelope shape so the route and the browser
 * can render a list without knowing which provider produced an entry:
 *
 *   balance source → { kind: "balance", currency: "CNY", balance: {...} }
 *   quota source   → { kind: "quota",   currency: "USD", windows: {...} }
 *
 * Failures stay per-source: one provider erroring must never blank the others,
 * so callers get a rejected promise per source and decide how to represent it.
 *
 * @module dsh-session-cost/sources
 */

import { queryDeepSeekBalance, balanceStatusOf } from "./balance.js";
import {
	OPENCODE_GO_DEFAULT_BASE_URL,
	OPENCODE_GO_WINDOW_LIMITS,
	quotaStatusOf,
	queryOpencodeGoUsage,
	withWindowLimits
} from "./quota.js";

const DEEPSEEK_DEFAULTS = {
	apiKeyEnv: "DEEPSEEK_API_KEY",
	baseURL: "https://api.deepseek.com"
};

/** Number from a numeric string/number, or null. */
function numOrNull(value) {
	if (value === null || value === void 0) return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

/** Error tagged with a provider status (the same vocabulary the readers use). */
function providerError(status, message) {
	const error = new Error(message);
	error.providerStatus = status;
	return error;
}

/**
 * One plain Bearer balance request.
 *
 * The three HTTP balance providers differ only in URL and payload shape, so
 * they share this reader: statuses map the same way as the quota reader, and a
 * payload without a usable balance is an invalid response rather than a zero.
 */
async function queryHttpBalance({ url, apiKey, timeoutMs, fetchImpl = fetch, parse }) {
	let response;
	try {
		response = await fetchImpl(url, {
			headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
			signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
				? AbortSignal.timeout(timeoutMs)
				: void 0
		});
	} catch (error) {
		throw providerError("unavailable", `balance API unreachable: ${error instanceof Error ? error.message : String(error)}`);
	}
	const body = await response.json().catch(() => void 0);
	if (response.status === 401) throw providerError("unauthorized", "balance API returned HTTP 401");
	if (response.status === 403) throw providerError("no-subscription", "balance API returned HTTP 403");
	if (response.status === 429) throw providerError("rate-limited", "balance API returned HTTP 429");
	if (response.ok !== true) throw providerError(response.status >= 500 ? "unavailable" : "invalid-response", `balance API returned HTTP ${response.status}`);
	const parsed = parse(body);
	if (parsed === null || parsed === void 0 || numOrNull(parsed.total) === null) {
		throw providerError("invalid-response", "balance API returned no balance");
	}
	return parsed;
}

/**
 * Provider registry. `configEntry` names the profile entry a source inherits
 * its credential reference and base URL from: DeepSeek's own model route for
 * the balance API, pi-ai's provider map for GO (the same key the model route
 * uses, so no duplicate secret is needed).
 */
export const SOURCE_PROVIDERS = {
	deepseek: {
		id: "deepseek",
		label: "DeepSeek",
		kind: "balance",
		currency: "CNY",
		configEntry: "llm-deepseek",
		defaultApiKeyEnv: DEEPSEEK_DEFAULTS.apiKeyEnv,
		defaultBaseURL: DEEPSEEK_DEFAULTS.baseURL
	},
	"opencode-go": {
		id: "opencode-go",
		label: "OpenCode GO",
		kind: "quota",
		currency: "USD",
		configEntry: "llm-pi-ai",
		configProvider: "opencode-go",
		defaultApiKeyEnv: "OPENCODE_API_KEY",
		defaultBaseURL: OPENCODE_GO_DEFAULT_BASE_URL,
		defaultWindowLimits: OPENCODE_GO_WINDOW_LIMITS
	},
	// The three below are plain Bearer balance APIs. Each one is documented by
	// its provider and already implemented by other balance tools in the
	// ecosystem (SiliconFlow `data.totalBalance`, Kimi's
	// `v1/users/me/balance`, OpenRouter's credits endpoint), so the shapes are
	// taken from those references rather than guessed.
	siliconflow: {
		id: "siliconflow",
		label: "SiliconFlow",
		kind: "balance",
		currency: "CNY",
		configEntry: null,
		defaultApiKeyEnv: "SILICONFLOW_API_KEY",
		defaultBaseURL: "https://api.siliconflow.cn/v1",
		balancePath: "/user/info",
		parseBalance: (body) => ({
			total: numOrNull(body?.data?.totalBalance) ?? numOrNull(body?.data?.balance),
			toppedUp: numOrNull(body?.data?.chargeBalance),
			granted: numOrNull(body?.data?.balance) !== null && numOrNull(body?.data?.chargeBalance) !== null
				? numOrNull(body.data.balance)
				: null
		})
	},
	moonshot: {
		id: "moonshot",
		label: "Moonshot / Kimi",
		kind: "balance",
		currency: "CNY",
		configEntry: null,
		defaultApiKeyEnv: "MOONSHOT_API_KEY",
		defaultBaseURL: "https://api.moonshot.ai/v1",
		balancePath: "/users/me/balance",
		parseBalance: (body) => ({
			total: numOrNull(body?.data?.available_balance),
			toppedUp: numOrNull(body?.data?.cash_balance),
			granted: numOrNull(body?.data?.voucher_balance)
		})
	},
	openrouter: {
		id: "openrouter",
		label: "OpenRouter",
		kind: "balance",
		currency: "USD",
		configEntry: null,
		defaultApiKeyEnv: "OPENROUTER_API_KEY",
		defaultBaseURL: "https://openrouter.ai/api/v1",
		balancePath: "/credits",
		// `total_credits` is what was purchased; the balance is what is left.
		parseBalance: (body) => {
			const credits = numOrNull(body?.data?.total_credits);
			const usage = numOrNull(body?.data?.total_usage) ?? 0;
			return {
				total: credits === null ? null : Math.max(0, credits - usage),
				toppedUp: credits,
				granted: null
			};
		}
	}
};

/** Order and defaults used when config names no sources at all. */
export const DEFAULT_SOURCES = [
	{ id: "deepseek", provider: "deepseek", enabled: true },
	{ id: "opencode-go", provider: "opencode-go", enabled: true }
];

/**
 * Unwrap a config value that may arrive as a live volatile cell.
 *
 * DSH resolves a `.volatile()` field to `{ get() }` (a frozen cell whose only
 * own key is `get`), and `apply()` must never read such a field as a plain
 * value — see the 0.3.1 threshold regression. Plain values pass through.
 */
export function unwrapCell(value) {
	if (value === null || typeof value !== "object") return value;
	const keys = Object.keys(value);
	const isCell = typeof value.get === "function" && keys.every((key) => key === "get");
	return isCell ? value.get() : value;
}

/** Read one profile entry's resolved config through the settings seam. */
export function entryConfig(ctx, entryId) {
	const settings = ctx.get("settings");
	if (settings === null || settings === void 0 || typeof settings.describe !== "function") return void 0;
	try {
		const descriptor = settings.describe().find((row) => row.ns === entryId);
		const value = descriptor?.value;
		return value !== null && typeof value === "object" ? value : void 0;
	} catch {
		return void 0;
	}
}

/** Resolve a credential reference into its secret value (empty string when absent). */
async function resolveSecret(ctx, ref) {
	if (typeof ref !== "string" || ref === "") return "";
	const credentials = ctx.get("credentials");
	if (credentials === void 0 || credentials === null || typeof credentials.resolve !== "function") return "";
	try {
		const hit = await credentials.resolve(ref);
		return typeof hit?.value === "string" ? hit.value : "";
	} catch {
		return "";
	}
}

/** The provider section a source inherits from its owning profile entry. */
function inheritedProviderConfig(ctx, definition) {
	const entry = entryConfig(ctx, definition.configEntry);
	if (entry === void 0) return {};
	if (definition.configProvider === void 0) {
		// DeepSeek's entry carries apiKeyEnv/baseURL directly.
		return {
			apiKeyEnv: typeof entry.apiKeyEnv === "string" ? entry.apiKeyEnv : void 0,
			baseURL: typeof entry.baseURL === "string" ? entry.baseURL : void 0
		};
	}
	const providers = entry.providers;
	if (providers === null || typeof providers !== "object") return {};
	const own = providers[definition.configProvider];
	const fallback = definition.configProvider === "opencode-go" ? providers.opencode : void 0;
	const section = own !== null && typeof own === "object" ? own : fallback;
	if (section === null || typeof section !== "object") return {};
	return {
		apiKeyEnv: typeof section.apiKeyEnv === "string" ? section.apiKeyEnv : void 0,
		baseURL: typeof section.baseURL === "string" ? section.baseURL : void 0
	};
}

/** Candidate credential references for one source, most specific first. */
function credentialRefs(source, definition, inherited) {
	const refs = [];
	const push = (ref) => {
		if (typeof ref === "string" && ref.trim() !== "" && !refs.includes(ref.trim())) refs.push(ref.trim());
	};
	push(source.apiKeyEnv);
	push(inherited.apiKeyEnv);
	push(definition.defaultApiKeyEnv);
	if (definition.id === "opencode-go") {
		// The route's historical spelling, then the name some setups use.
		push("OPENCODE_API_KEY");
		push("OPENCODE_GO_API_KEY");
	}
	return refs;
}

/**
 * Resolve one source's connection facts.
 * @returns `{ apiKeyEnv, apiKey, baseURL }`; `apiKey` is "" when nothing resolved.
 */
export async function resolveSourceFacts(ctx, source) {
	const definition = SOURCE_PROVIDERS[source.provider];
	const inherited = inheritedProviderConfig(ctx, definition);
	let apiKeyEnv = "";
	let apiKey = "";
	for (const ref of credentialRefs(source, definition, inherited)) {
		const secret = await resolveSecret(ctx, ref);
		if (secret !== "") {
			apiKeyEnv = ref;
			apiKey = secret;
			break;
		}
		if (apiKeyEnv === "") apiKeyEnv = ref;
	}
	const baseURL = [source.baseURL, inherited.baseURL, definition.defaultBaseURL]
		.find((candidate) => typeof candidate === "string" && candidate.trim() !== "")
		.trim()
		.replace(/\/+$/, "");
	return { apiKeyEnv, apiKey, baseURL };
}

/** Sanitize the per-window display caps a source may carry. */
export function sanitizeWindowLimits(raw, fallback = OPENCODE_GO_WINDOW_LIMITS) {
	const out = {};
	for (const key of Object.keys(fallback)) {
		const value = raw !== null && typeof raw === "object" ? raw[key] : void 0;
		out[key] = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback[key];
	}
	return out;
}

/**
 * Normalize the configured source list: keep order, drop unknown providers and
 * malformed entries, fill defaults, and never return an empty list.
 */
export function normalizeSources(raw) {
	const list = unwrapCell(raw);
	const out = [];
	if (Array.isArray(list)) {
		for (const entry of list) {
			if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
			const provider = typeof entry.provider === "string" && SOURCE_PROVIDERS[entry.provider] !== void 0
				? entry.provider
				: (typeof entry.id === "string" && SOURCE_PROVIDERS[entry.id] !== void 0 ? entry.id : void 0);
			if (provider === void 0) continue;
			const id = typeof entry.id === "string" && entry.id.trim() !== "" ? entry.id.trim() : provider;
			if (out.some((candidate) => candidate.id === id)) continue;
			const definition = SOURCE_PROVIDERS[provider];
			out.push({
				id,
				provider,
				enabled: entry.enabled !== false,
				label: typeof entry.label === "string" && entry.label.trim() !== "" ? entry.label.trim() : definition.label,
				apiKeyEnv: typeof entry.apiKeyEnv === "string" ? entry.apiKeyEnv.trim() : "",
				baseURL: typeof entry.baseURL === "string" ? entry.baseURL.trim() : "",
				display: entry.display === "cost" ? "cost" : "percent",
				window: ["rolling", "weekly", "monthly"].includes(entry.window) ? entry.window : "worst",
				threshold: Number.isFinite(entry.threshold) && entry.threshold >= 0 ? Math.min(100, entry.threshold) : 80,
				windowLimits: provider === "opencode-go" ? sanitizeWindowLimits(entry.windowLimits) : void 0
			});
		}
	}
	// An explicit array — even an empty one — is the user's composition and is
	// returned as-is: deleting every source must leave the panel empty, not
	// resurrect the defaults. Only an absent/!array value falls back.
	if (Array.isArray(list)) return out;
	return DEFAULT_SOURCES.map((source) => ({
		...source,
		label: SOURCE_PROVIDERS[source.provider].label,
		apiKeyEnv: "",
		baseURL: "",
		display: "percent",
		window: "worst",
		threshold: 80,
		windowLimits: source.provider === "opencode-go" ? { ...OPENCODE_GO_WINDOW_LIMITS } : void 0
	}));
}

/** Error with a provider status, used when a source has no usable credential. */
function credentialError(apiKeyEnv) {
	const error = new Error(apiKeyEnv === "" ? "no credential reference" : apiKeyEnv);
	error.providerStatus = "no-credential";
	error.apiKeyEnv = apiKeyEnv;
	return error;
}

/**
 * Read one source. Resolves to the normalized envelope above; rejects with a
 * `providerStatus`-tagged error otherwise.
 */
export async function readSource(ctx, source, options = {}) {
	const definition = SOURCE_PROVIDERS[source.provider];
	if (definition === void 0) throw credentialError("");
	const facts = await resolveSourceFacts(ctx, source);
	if (facts.apiKey === "") throw credentialError(facts.apiKeyEnv);
	const timeoutMs = options.timeoutMs ?? 15000;
	const fetchImpl = options.fetchImpl;
	if (definition.kind === "balance") {
		// Any provider that documents a plain Bearer balance endpoint shares one
		// reader; DeepSeek keeps its own client (its envelope carries the
		// balance_infos list and availability flag).
		if (definition.balancePath !== void 0) {
			const parsed = await queryHttpBalance({
				url: `${facts.baseURL}${definition.balancePath}`,
				apiKey: facts.apiKey,
				timeoutMs,
				...(fetchImpl === void 0 ? {} : { fetchImpl }),
				parse: definition.parseBalance
			});
			return {
				id: source.id,
				provider: source.provider,
				label: source.label,
				kind: "balance",
				currency: definition.currency,
				display: source.display,
				window: source.window,
				threshold: source.threshold,
				balance: {
					isAvailable: true,
					currency: definition.currency,
					total: parsed.total,
					granted: parsed.granted ?? null,
					toppedUp: parsed.toppedUp ?? null
				}
			};
		}
		const raw = await queryDeepSeekBalance({
			baseURL: facts.baseURL,
			apiKey: facts.apiKey,
			timeoutMs,
			...(fetchImpl === void 0 ? {} : { fetchImpl })
		});
		return {
			id: source.id,
			provider: source.provider,
			label: source.label,
			kind: "balance",
			currency: raw.currency,
			display: source.display,
			window: source.window,
			threshold: source.threshold,
			balance: {
				isAvailable: raw.isAvailable === true,
				currency: raw.currency,
				total: raw.total,
				granted: raw.granted,
				toppedUp: raw.toppedUp
			}
		};
	}
	const parsed = await queryOpencodeGoUsage({
		baseURL: facts.baseURL,
		apiKey: facts.apiKey,
		timeoutMs,
		...(fetchImpl === void 0 ? {} : { fetchImpl })
	});
	return {
		id: source.id,
		provider: source.provider,
		label: source.label,
		kind: "quota",
		currency: definition.currency,
		display: source.display,
		window: source.window,
		threshold: source.threshold,
		windows: withWindowLimits(parsed.windows, source.windowLimits)
	};
}

/** Stable status string for one provider's failure. */
export function sourceStatusOf(source, error) {
	if (error?.providerStatus === "no-credential") return "no-credential";
	return source?.provider === "opencode-go" ? quotaStatusOf(error) : balanceStatusOf(error);
}

/**
 * TTL + single-flight cache over {@link readSource}.
 *
 * `force` bypasses the TTL for a manual refresh and still coalesces concurrent
 * callers onto one upstream request, which is what the panel's ⟳ needs.
 * @param options - TTL and fetch override (tests).
 */
export function createSourceReader(options = {}) {
	const ttlMs = options.ttlMs ?? 120000;
	const cache = new Map();
	const inflight = new Map();
	const now = options.now ?? Date.now;
	return {
		async read(ctx, source, { force = false } = {}) {
			const cached = cache.get(source.id);
			if (!force && cached !== void 0 && now() - cached.at < ttlMs) return cached.value;
			const pending = inflight.get(source.id);
			if (pending !== void 0) return await pending;
			const request = (async () => {
				try {
					const value = await readSource(ctx, source, options);
					cache.set(source.id, { at: now(), value });
					return value;
				} finally {
					inflight.delete(source.id);
				}
			})();
			inflight.set(source.id, request);
			return await request;
		},
		/** Drop cached readings for sources that are no longer configured. */
		retain(ids) {
			for (const key of [...cache.keys()]) if (!ids.includes(key)) cache.delete(key);
		}
	};
}
