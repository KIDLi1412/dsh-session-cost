/**
 * sources-smoke — host-side contract tests for the multi-source layer.
 *
 * Covers the OpenCode GO quota client (tolerant parsing, status mapping, the
 * percent → dollar derivation), source normalization and ordering, credential
 * resolution through the settings + credentials seams, the TTL/single-flight
 * reader, and the `/sources` route's per-source failure isolation.
 *
 * No framework and no network: every upstream is a fetch double, mirroring
 * scripts/smoke.mjs and scripts/settings-smoke.mjs.
 */
import assert from "node:assert/strict";
import { apply } from "../lib/index.js";
import {
	modelsUrlOf,
	parseUsageResponse,
	queryOpencodeGoUsage,
	quotaStatusOf,
	usageUrlOf,
	withWindowLimits
} from "../lib/quota.js";
import {
	createSourceReader,
	DEFAULT_SOURCES,
	normalizeSources,
	readSource,
	resolveSourceFacts,
	sanitizeWindowLimits,
	unwrapCell
} from "../lib/sources.js";

const jsonResponse = (status, body) => ({
	ok: status >= 200 && status < 300,
	status,
	json: async () => body
});

// ---- endpoint building -------------------------------------------------
assert.equal(usageUrlOf("https://opencode.ai/zen/go"), "https://opencode.ai/zen/go/v1/usage", "gateway root gains /v1/usage");
assert.equal(usageUrlOf("https://opencode.ai/zen/go/v1"), "https://opencode.ai/zen/go/v1/usage", "an API base does not double /v1");
assert.equal(usageUrlOf("https://opencode.ai/zen/go/v1/"), "https://opencode.ai/zen/go/v1/usage", "a trailing slash is tolerated");
assert.equal(usageUrlOf(""), "https://opencode.ai/zen/go/v1/usage", "an empty base falls back to the gateway");
assert.equal(modelsUrlOf("https://opencode.ai/zen/go/v1"), "https://opencode.ai/zen/go/v1/models", "the catalog endpoint follows the same rule");

// ---- usage parsing -----------------------------------------------------
const okBody = {
	usage: {
		rolling: { status: "ok", percent: 52, resetsAt: "2026-09-23T00:34:52.704Z" },
		weekly: { status: "ok", percent: 20 },
		monthly: { status: "rate-limited", percent: 61, resetsAt: "not-a-date" }
	}
};
const parsed = parseUsageResponse(200, okBody);
assert.equal(parsed.windows.rolling.percent, 52, "a window percentage survives");
assert.equal(parsed.windows.rolling.resetsAt, "2026-09-23T00:34:52.704Z", "a valid reset time survives");
assert.equal(parsed.windows.weekly.resetsAt, void 0, "a missing reset time is omitted rather than invented");
assert.equal(parsed.windows.monthly.status, "rate-limited", "the rate-limited status survives");
assert.equal(parsed.windows.monthly.resetsAt, void 0, "an unparsable reset time is dropped");
// Tolerance: a bad window is dropped, the good ones stay.
const partial = parseUsageResponse(200, {
	usage: { rolling: { percent: "52" }, weekly: { status: "ok", percent: 150 }, monthly: { status: "ok", percent: -5 } }
});
assert.deepEqual(Object.keys(partial.windows), ["weekly", "monthly"], "an unusable window is dropped, the rest survive");
assert.equal(partial.windows.weekly.percent, 100, "percentages above 100 clamp");
assert.equal(partial.windows.monthly.percent, 0, "negative percentages clamp");
// Only "nothing usable" fails the payload.
assert.throws(() => parseUsageResponse(200, { usage: {} }), /no usable window/, "an empty usage object fails");
assert.throws(() => parseUsageResponse(200, {}), /no usage object/, "a body without usage fails");
assert.throws(() => parseUsageResponse(200, void 0), /no usage object/, "a non-JSON body fails");
// Status mapping the ecosystem relies on.
assert.equal(quotaStatusOf(catchOf(() => parseUsageResponse(401, {}))), "unauthorized", "401 is a key problem");
assert.equal(quotaStatusOf(catchOf(() => parseUsageResponse(403, {}))), "no-subscription", "403 means no GO subscription");
assert.equal(quotaStatusOf(catchOf(() => parseUsageResponse(429, {}))), "rate-limited", "429 is rate limiting");
assert.equal(quotaStatusOf(catchOf(() => parseUsageResponse(503, {}))), "unavailable", "5xx is an outage");
assert.equal(quotaStatusOf(catchOf(() => parseUsageResponse(418, {}))), "invalid-response", "other statuses are invalid responses");
assert.equal(quotaStatusOf(new Error("boom")), "unavailable", "an untagged error reads as unavailable");

function catchOf(fn) {
	try {
		fn();
		return void 0;
	} catch (error) {
		return error;
	}
}

// ---- percent → dollars -------------------------------------------------
const limited = withWindowLimits(parsed.windows, { rolling: 12 });
assert.equal(limited.rolling.limitUsd, 12, "the configured cap is used");
assert.equal(limited.rolling.usedUsd, 6.24, "used dollars derive from the percentage");
assert.equal(limited.rolling.remainingUsd, 5.76, "remaining dollars are the complement");
assert.equal(limited.weekly.limitUsd, 30, "an unconfigured window falls back to the plan default");
assert.deepEqual(sanitizeWindowLimits({ rolling: 5, weekly: -1, monthly: "x" }), { rolling: 5, weekly: 30, monthly: 60 }, "bad caps fall back per window");

// ---- source normalization ---------------------------------------------
const normalized = normalizeSources(void 0);
assert.deepEqual(normalized.map((source) => [source.provider, source.enabled]), [["deepseek", true], ["opencode-go", true]], "the default list keeps both providers, ordered");
const composed = normalizeSources([
	{ id: "go-main", provider: "opencode-go", enabled: false, label: "GO 主号", windowLimits: { rolling: 20 } },
	{ id: "go-main", provider: "opencode-go" },
	{ id: "mystery", provider: "unknown-provider" },
	{ id: "deepseek", provider: "deepseek", apiKeyEnv: "MY_DS_KEY" }
]);
assert.deepEqual(composed.map((source) => source.id), ["go-main", "deepseek"], "order is kept, unknowns and duplicates are dropped");
assert.equal(composed[0].enabled, false, "a disabled source stays in the list");
assert.equal(composed[0].label, "GO 主号", "a custom label is kept");
assert.deepEqual(composed[0].windowLimits, { rolling: 20, weekly: 30, monthly: 60 }, "partial limits are filled");
assert.equal(composed[1].apiKeyEnv, "MY_DS_KEY", "a credential override is kept");
assert.deepEqual(composed.map((source) => [source.display, source.window]), [["percent", "worst"], ["percent", "worst"]], "display/window default per source");
assert.deepEqual(composed.map((source) => source.threshold), [80, 80], "the percentage threshold defaults to 80");
const pinned = normalizeSources([{ provider: "opencode-go", display: "cost", window: "weekly" }]);
assert.deepEqual([pinned[0].display, pinned[0].window], ["cost", "weekly"], "display/window round-trip");
assert.equal(normalizeSources([{ provider: "opencode-go", threshold: 150 }])[0].threshold, 100, "the threshold clamps to 100");
// The plain Bearer balance providers are recognized with their own defaults.
for (const provider of ["siliconflow", "moonshot", "openrouter"]) {
	const [entry] = normalizeSources([{ provider }]);
	assert.equal(entry.provider, provider, `${provider} is a known provider`);
	assert.ok(entry.label.length > 0, `${provider} gets a display label`);
}
assert.deepEqual(normalizeSources([]), [], "an explicitly empty list stays empty");
// Live volatile cells unwrap.
assert.deepEqual(unwrapCell({ get: () => [1, 2] }), [1, 2], "a live cell unwraps");
assert.deepEqual(unwrapCell([1, 2]), [1, 2], "a plain value passes through");
assert.deepEqual(normalizeSources({ get: () => [{ provider: "deepseek" }] }).map((source) => source.provider), ["deepseek"], "a cell-wrapped list normalizes");

// ---- credential resolution --------------------------------------------
const fakeCtx = {
	logger: { info: () => {}, warn: () => {} },
	get: (key) => {
		if (key === "settings") {
			return {
				describe: () => [
					{ ns: "llm-pi-ai", value: { providers: { "opencode-go": { apiKeyEnv: "OPENCODE_GO_API_KEY", baseURL: "https://opencode.ai/zen/go/v1" } } } },
					{ ns: "llm-deepseek", value: { apiKeyEnv: "DEEPSEEK_API_KEY", baseURL: "https://api.deepseek.com" } }
				],
				update: () => Promise.resolve()
			};
		}
		if (key === "credentials") {
			return {
				resolve: async (ref) => (ref === "OPENCODE_GO_API_KEY" ? { value: "go-key" } : ref === "DEEPSEEK_API_KEY" ? { value: "ds-key" } : void 0)
			};
		}
		return void 0;
	}
};
const [dsSource, goSource] = normalizeSources(void 0);
const goFacts = await resolveSourceFacts(fakeCtx, goSource);
assert.equal(goFacts.apiKeyEnv, "OPENCODE_GO_API_KEY", "the pi-ai route's reference is used first");
assert.equal(goFacts.apiKey, "go-key", "the credential resolves through the seam");
assert.equal(goFacts.baseURL, "https://opencode.ai/zen/go/v1", "the route's base URL is inherited");
const dsFacts = await resolveSourceFacts(fakeCtx, dsSource);
assert.deepEqual([dsFacts.apiKeyEnv, dsFacts.apiKey, dsFacts.baseURL], ["DEEPSEEK_API_KEY", "ds-key", "https://api.deepseek.com"], "DeepSeek inherits its own entry");
// No credential anywhere: the error names the reference, never a value.
const bareCtx = { logger: fakeCtx.logger, get: (key) => (key === "settings" ? { describe: () => [] } : key === "credentials" ? { resolve: async () => void 0 } : void 0) };
await assert.rejects(() => readSource(bareCtx, goSource), (error) => error.providerStatus === "no-credential" && error.message === "OPENCODE_API_KEY", "a missing key reports the reference");

// ---- readings ----------------------------------------------------------
const dsReading = await readSource(fakeCtx, dsSource, {
	fetchImpl: async () => jsonResponse(200, { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "11.12", granted_balance: "0", topped_up_balance: "11.12" }] })
});
assert.equal(dsReading.kind, "balance", "a balance source reports kind=balance");
assert.equal(dsReading.currency, "CNY", "the balance currency comes from the payload");
assert.equal(dsReading.balance.total, "11.12", "the balance amount survives");
const goReading = await readSource(fakeCtx, goSource, { fetchImpl: async () => jsonResponse(200, okBody) });
assert.equal(goReading.kind, "quota", "a quota source reports kind=quota");
assert.equal(goReading.currency, "USD", "quota sources are dollar-denominated");
assert.equal(goReading.windows.rolling.usedUsd, 6.24, "the reading carries the derived dollars");
assert.deepEqual([goReading.display, goReading.window], ["percent", "worst"], "the reading carries the source's display choice");
assert.equal(goReading.threshold, 80, "the reading carries the warning threshold");

// ---- the plain Bearer balance providers -------------------------------
const bearerCtx = {
	logger: fakeCtx.logger,
	get: (key) => (key === "settings" ? { describe: () => [] } : key === "credentials" ? { resolve: async (ref) => ({ value: `key-${ref}` }) } : void 0)
};
const [siliconflow] = normalizeSources([{ provider: "siliconflow" }]);
const siliconflowReading = await readSource(bearerCtx, siliconflow, {
	fetchImpl: async () => jsonResponse(200, { data: { totalBalance: "12.34", chargeBalance: "10.00", balance: "2.34" } })
});
assert.deepEqual(
	[siliconflowReading.balance.currency, siliconflowReading.balance.total, siliconflowReading.balance.toppedUp],
	["CNY", 12.34, 10],
	"SiliconFlow's data.totalBalance is the balance"
);
const [moonshot] = normalizeSources([{ provider: "moonshot" }]);
const moonshotReading = await readSource(bearerCtx, moonshot, {
	fetchImpl: async () => jsonResponse(200, { data: { available_balance: 7.5, cash_balance: 5, voucher_balance: 2.5 } })
});
assert.deepEqual([moonshotReading.balance.total, moonshotReading.balance.granted], [7.5, 2.5], "Kimi's available/voucher balances map");
const [openrouter] = normalizeSources([{ provider: "openrouter" }]);
const openrouterReading = await readSource(bearerCtx, openrouter, {
	fetchImpl: async () => jsonResponse(200, { data: { total_credits: 20, total_usage: 7.25 } })
});
assert.deepEqual([openrouterReading.balance.currency, openrouterReading.balance.total], ["USD", 12.75], "OpenRouter's remaining credits are total - usage");
await assert.rejects(
	() => readSource(bearerCtx, siliconflow, { fetchImpl: async () => jsonResponse(200, { data: {} }) }),
	(error) => error.providerStatus === "invalid-response",
	"a payload without a balance is an invalid response, not zero"
);
await assert.rejects(
	() => readSource(bearerCtx, openrouter, { fetchImpl: async () => jsonResponse(401, {}) }),
	(error) => error.providerStatus === "unauthorized",
	"401 maps to unauthorized"
);
// A transport failure keeps its provider status.
await assert.rejects(
	() => queryOpencodeGoUsage({ baseURL: "https://x", apiKey: "k", fetchImpl: async () => jsonResponse(401, {}) }),
	(error) => quotaStatusOf(error) === "unauthorized",
	"an HTTP 401 surfaces as unauthorized"
);

// ---- TTL + single-flight reader ---------------------------------------
let calls = 0;
let release = null;
const gate = new Promise((resolve) => { release = resolve; });
const reader = createSourceReader({
	ttlMs: 60000,
	now: () => 1000,
	fetchImpl: async () => {
		calls += 1;
		await gate;
		return jsonResponse(200, { balance_infos: [{ currency: "CNY", total_balance: "1" }] });
	}
});
const first = reader.read(fakeCtx, dsSource);
const second = reader.read(fakeCtx, dsSource);
release();
const [a, b] = await Promise.all([first, second]);
assert.equal(calls, 1, "concurrent reads share one upstream request");
assert.equal(a.balance.currency, b.balance.currency, "both callers receive the same reading");
await reader.read(fakeCtx, dsSource);
assert.equal(calls, 1, "a read inside the TTL is served from cache");
await reader.read(fakeCtx, dsSource, { force: true });
release();
assert.equal(calls, 2, "force bypasses the TTL");
reader.retain([]);
await reader.read(fakeCtx, dsSource, { force: true });
assert.equal(calls, 3, "dropping cache entries makes the next read fetch again");

// ---- the /sources route isolates failures ------------------------------
const routes = [];
const routeCtx = {
	...fakeCtx,
	effect: (fn) => { fn(); return () => {}; },
	webServer: { register: (route) => { routes.push(route); return () => {}; } }
};
apply(routeCtx, {});
const sourcesRoute = routes.find((route) => route.path === "/api/session-cost/sources");
const balanceRoute = routes.find((route) => route.path === "/api/session-cost/balance");
assert.ok(sourcesRoute !== void 0 && balanceRoute !== void 0, "the sources and balance routes are registered");

const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
	if (String(url).includes("/user/balance")) {
		return jsonResponse(200, { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "9.5" }] });
	}
	if (String(url).includes("/v1/usage")) return jsonResponse(401, {});
	throw new Error(`unexpected fetch: ${String(url)}`);
};
try {
	const res = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
	await sourcesRoute.handler({
		method: "GET",
		url: "/api/session-cost/sources?refresh=1",
		socket: { remoteAddress: "127.0.0.1" },
		headers: { host: "127.0.0.1:3080" }
	}, res);
	const payload = JSON.parse(res.body);
	assert.equal(res.status, 200, "the sources route answers 200");
	assert.deepEqual(payload.items.map((item) => item.provider), ["deepseek", "opencode-go"], "items keep config order");
	assert.equal(payload.items[0].ok, true, "a healthy source stays ok");
	assert.equal(payload.items[0].kind, "balance", "the DeepSeek item is a balance reading");
	assert.equal(payload.items[1].ok, false, "a failing source reports its own failure");
	assert.equal(payload.items[1].error, "unauthorized", "the failure carries the provider status");
	assert.equal(payload.items[1].message, "usage API returned HTTP 401", "the failure carries a secret-free message");

	// The compatibility alias still answers in the old envelope.
	const aliasRes = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
	await balanceRoute.handler({ method: "GET", url: "/api/session-cost/balance", socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:3080" } }, aliasRes);
	const alias = JSON.parse(aliasRes.body);
	assert.deepEqual([aliasRes.status, alias.ok, alias.balance.currency], [200, true, "CNY"], "the DeepSeek-only alias keeps its envelope");

	// A foreign caller is refused before any upstream work happens.
	const forbidden = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
	await sourcesRoute.handler({ method: "GET", url: "/api/session-cost/sources", socket: { remoteAddress: "203.0.113.9" }, headers: { host: "127.0.0.1:3080" } }, forbidden);
	assert.equal(forbidden.status, 403, "a non-loopback peer is forbidden");
	const shadowed = { status: 0, body: "", writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
	await sourcesRoute.handler({ method: "GET", url: "/api/session-cost/sources", socket: { remoteAddress: "127.0.0.1" }, headers: { host: "evil.example" } }, shadowed);
	assert.equal(shadowed.status, 403, "a foreign Host is forbidden");
} finally {
	globalThis.fetch = realFetch;
}

console.log("API sources smoke test passed");
