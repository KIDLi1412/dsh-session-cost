/**
 * catalog-smoke — the list-price table behind the 未计价 rows.
 *
 * The endpoint (`GET {gateway}/v1/models`) is undocumented, so the parser is
 * tested against every envelope shape it has plausibly used, plus the status
 * mapping and a fetch double for the query path. No framework, no network.
 */
import assert from "node:assert/strict";
import {
	catalogStatusOf,
	normalizeCatalogModel,
	parseModelsResponse,
	queryOpencodeGoModels
} from "../lib/catalog.js";

const jsonResponse = (status, body) => ({
	ok: status >= 200 && status < 300,
	status,
	json: async () => body
});

// ---- one entry ---------------------------------------------------------
const entry = normalizeCatalogModel({
	id: "deepseek-v4.1-flash",
	cost: {
		text: {
			input: { price: 0.3 },
			output: { price: 1.2 },
			cache: { read: { price: 0.03 }, write: { price: 0.3 } }
		}
	}
});
assert.deepEqual(entry, { id: "deepseek-v4.1-flash", input: 0.3, output: 1.2, cacheRead: 0.03, cacheWrite: 0.3 }, "models.dev shape normalizes");
// OpenCode GO's own shape nests cache rates under the token slot they belong
// to: cost.text.input.cache.read / .write.
assert.deepEqual(
	normalizeCatalogModel({
		id: "deepseek-v4.1-flash",
		cost: {
			text: {
				input: { price: 0.15, cache: { read: 0.003 } },
				output: { price: 0.6 }
			},
			multipliers: [{ factor: 2, when: {} }]
		}
	}),
	{ id: "deepseek-v4.1-flash", input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.15 },
	"GO nested cache.read is read; an absent cache.write falls back to input"
);
assert.deepEqual(
	normalizeCatalogModel({
		id: "kimi-k3",
		cost: {
			text: {
				input: { price: 3, cache: { read: 0.3, write: 3 } },
				output: { price: 15 }
			}
		}
	}),
	{ id: "kimi-k3", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3 },
	"GO nested cache.write is read"
);
// A context-length override or a time multiplier must NOT replace the base rate.
assert.deepEqual(
	normalizeCatalogModel({
		id: "grok-4.7",
		cost: {
			text: {
				input: { price: 2, cache: { read: 0.5 }, overrides: [{ when: { context: { gt: 200000 } }, price: 4 }] },
				output: { price: 6 }
			}
		}
	}),
	{ id: "grok-4.7", input: 2, output: 6, cacheRead: 0.5, cacheWrite: 2 },
	"overrides are ignored: the base list price is used"
);
// A bare number is accepted too, and cache rates fall back to the input rate.
assert.deepEqual(normalizeCatalogModel({ id: "m", cost: { text: { input: 2, output: 4 } } }), { id: "m", input: 2, output: 4, cacheRead: 2, cacheWrite: 2 }, "missing cache rates fall back to input");
// Junk is dropped.
assert.equal(normalizeCatalogModel({ cost: { text: { input: 1 } } }), null, "an entry without an id is dropped");
assert.equal(normalizeCatalogModel({ id: "x", cost: { text: {} } }), null, "an entry without text prices is dropped");
assert.equal(normalizeCatalogModel({ id: "x" }), null, "an entry without cost data is dropped");
assert.equal(normalizeCatalogModel(null), null, "null is dropped");

// ---- envelopes ---------------------------------------------------------
const expected = { m: { input: 1, output: 2, cacheRead: 1, cacheWrite: 1 } };
const entryBody = { id: "m", cost: { text: { input: 1, output: 2 } } };
assert.deepEqual(parseModelsResponse(200, { data: [entryBody] }), { models: expected }, "the `data` array envelope works");
assert.deepEqual(parseModelsResponse(200, { models: [entryBody] }), { models: expected }, "the `models` array envelope works");
assert.deepEqual(parseModelsResponse(200, [entryBody]), { models: expected }, "a bare array works");
assert.deepEqual(parseModelsResponse(200, { models: { m: { cost: { text: { input: 1, output: 2 } } } } }), { models: expected }, "an id-keyed map works");
assert.deepEqual(parseModelsResponse(200, { data: [entryBody, { id: "bad" }] }), { models: expected }, "unusable entries are skipped, the rest survive");
assert.throws(() => parseModelsResponse(200, { data: [] }), /no models/, "an empty catalog fails");
assert.throws(() => parseModelsResponse(200, { data: [{ id: "bad" }] }), /no usable price/, "a catalog with no price fails");
assert.throws(() => parseModelsResponse(200, void 0), /no models/, "a non-JSON body fails");
// ---- statuses ----------------------------------------------------------
assert.equal(catalogStatusOf(catchOf(() => parseModelsResponse(401, {}))), "unauthorized", "401 is a key problem");
assert.equal(catalogStatusOf(catchOf(() => parseModelsResponse(403, {}))), "no-subscription", "403 means no subscription");
assert.equal(catalogStatusOf(catchOf(() => parseModelsResponse(429, {}))), "rate-limited", "429 is rate limiting");
assert.equal(catalogStatusOf(catchOf(() => parseModelsResponse(503, {}))), "unavailable", "5xx is an outage");
assert.equal(catalogStatusOf(catchOf(() => parseModelsResponse(418, {}))), "invalid-response", "other statuses are invalid responses");

function catchOf(fn) {
	try {
		fn();
		return void 0;
	} catch (error) {
		return error;
	}
}

// ---- the query path ----------------------------------------------------
let seenUrl = "";
const parsed = await queryOpencodeGoModels({
	baseURL: "https://opencode.ai/zen/go/v1",
	apiKey: "k",
	fetchImpl: async (url) => {
		seenUrl = String(url);
		return jsonResponse(200, { data: [entryBody] });
	}
});
assert.equal(seenUrl, "https://opencode.ai/zen/go/v1/models", "the catalog endpoint follows the API base");
assert.deepEqual(parsed.models, expected, "the query returns the normalized table");
await assert.rejects(
	() => queryOpencodeGoModels({ baseURL: "https://x", apiKey: "k", fetchImpl: async () => { throw new Error("ECONNREFUSED"); } }),
	(error) => catalogStatusOf(error) === "unavailable",
	"a transport failure reads as unavailable"
);

console.log("catalog smoke test passed");
