/**
 * fx-smoke — the USD/CNY display rate.
 *
 * Pure parsing plus the fallback order: the first endpoint with a plausible
 * rate wins, and a failure is a tagged error the client turns into "use the
 * configured rate".
 */
import assert from "node:assert/strict";
import { fxStatusOf, parseFxRate, queryUsdCnyRate } from "../lib/fx.js";

const jsonResponse = (status, body) => ({
	ok: status >= 200 && status < 300,
	status,
	json: async () => body
});

// ---- parsing -----------------------------------------------------------
assert.equal(parseFxRate("frankfurter", { rates: { CNY: 7.12 } }), 7.12, "a plausible rate is accepted");
assert.equal(parseFxRate("er-api", { rates: { CNY: 7.05 } }), 7.05, "the second envelope parses too");
assert.equal(parseFxRate("frankfurter", { rates: { CNY: 0.5 } }), null, "an implausibly small rate is rejected");
assert.equal(parseFxRate("frankfurter", { rates: { CNY: 99 } }), null, "an implausibly large rate is rejected");
assert.equal(parseFxRate("frankfurter", { rates: { USD: 1 } }), null, "a missing CNY rate is rejected");
assert.equal(parseFxRate("unknown", { rates: { CNY: 7.1 } }), null, "an unknown source parses nothing");
assert.equal(parseFxRate("frankfurter", null), null, "a null body parses nothing");

// ---- query order -------------------------------------------------------
const calls = [];
const first = await queryUsdCnyRate({
	fetchImpl: async (url) => {
		calls.push(String(url));
		return jsonResponse(200, { rates: { CNY: 7.11 } });
	}
});
assert.deepEqual([first.rate, first.source], [7.11, "frankfurter"], "the first endpoint wins");
assert.equal(calls.length, 1, "no second request when the first answers");
assert.ok(calls[0].includes("frankfurter"), "frankfurter is asked first");

// A useless first answer falls through to the second endpoint.
const second = await queryUsdCnyRate({
	fetchImpl: async (url) => (String(url).includes("frankfurter")
		? jsonResponse(200, { rates: {} })
		: jsonResponse(200, { rates: { CNY: 7.09 } }))
});
assert.deepEqual([second.rate, second.source], [7.09, "er-api"], "an unusable first answer falls back");
// Both down: a tagged error the client can map to "use the configured rate".
await assert.rejects(
	() => queryUsdCnyRate({ fetchImpl: async () => { throw new Error("ECONNREFUSED"); } }),
	(error) => fxStatusOf(error) === "unavailable",
	"every endpoint failing is an unavailable error"
);
await assert.rejects(
	() => queryUsdCnyRate({ fetchImpl: async () => jsonResponse(500, {}) }),
	(error) => fxStatusOf(error) === "unavailable",
	"an HTTP failure is unavailable too"
);

console.log("fx smoke test passed");
