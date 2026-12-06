// Contract smoke for the Host-side plugin CONFIG + its schema: imports the
// real lib/index.js and verifies the schemastery schema behaves exactly as DSH
// 0.2.0 relies on when it derives a settings form from it (`schema(section)`):
// an absent user layer resolves through the defaults, bad values are rejected
// (which is what makes the Host refuse a bad write), and unknown keys (e.g. the
// documented `pricing` override) survive resolution so the entry can carry both
// the panel's field and the pricing table without clobbering each other. It also
// pins the one string two processes must agree on — the profile ENTRY ID the
// client asks `ctx.configForms.get(...)` for — against the bundle patch.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Config, SETTINGS_NAMESPACE, SessionCostSettingsSchema, resolvePricing, dshHomeDirectory, legacySettingFromDocument, rescueLegacyThreshold, apply, foldSessionCost } from "../lib/index.js";
import { periodsOf, LEGACY_PRICING } from "../lib/cost.js";

// Entry id: DSH 0.2.0 keys a plugin's config form by its profile entry id, so
// this constant is simultaneously the client's `configForms.get(...)` argument
// and the `id` of the row the bundle patch inserts. If they ever drift the
// panel silently stops persisting.
assert.equal(typeof SETTINGS_NAMESPACE, "string");
assert.equal(SETTINGS_NAMESPACE, "session-cost", "entry id must be session-cost");
const patch = readFileSync(new URL("../cordis.patch.yml", import.meta.url), "utf8");
assert.match(patch, new RegExp(`id:\\s*${SETTINGS_NAMESPACE}\\s*$`, "m"), "the bundle patch must insert this exact entry id");
assert.equal(SessionCostSettingsSchema, Config, "the 0.1.x schema name must alias the current Config");

// The volatile marker is what makes the field exist as far as DSH 0.2.0 is
// concerned: `SettingsForms` projects every form through `volatileForm()`,
// which returns undefined when no field carries `meta.volatile` — the entry is
// then dropped from `describe()` (the browser form never leaves `unavailable`,
// so the panel keeps the built-in default) and every write throws `Plugin entry
// "session-cost" has no volatile fields`. The editor still LOOKS configurable,
// so nothing else catches this: assert the marker on the serialized envelope.
const envelope = Config.toJSON();
const nodes = Object.values(envelope.refs ?? {});
const thresholdNode = nodes.find((node) => node.type === "number" && node.meta?.default === 10);
assert.ok(thresholdNode !== void 0, "the threshold field must be in the schema envelope");
assert.equal(thresholdNode.meta.volatile, true, "the threshold MUST be declared volatile or DSH refuses to serve or write it");
assert.equal(nodes.some((node) => node.type === "object" && node.dict?.lowBalanceThreshold !== void 0), true, "the root must still be an object schema");

// A volatile field resolves to a live CELL (`{ get() }`), not a plain value —
// its JSON is `{}`. Reading such a field directly in `apply()` would hand an
// object to arithmetic, so this half deliberately never reads the threshold
// (only the plain, undeclared `pricing`), and DSH unwraps cells before it
// projects the form the browser validates against.
const thresholdCell = Config({ lowBalanceThreshold: 5 }).lowBalanceThreshold;
assert.equal(typeof thresholdCell, "object", "a volatile field must resolve to a live cell");
assert.equal(typeof thresholdCell.get, "function", "the cell must expose get()");
assert.equal(JSON.stringify(thresholdCell), "{}", "the cell serializes as an empty object");

// Absent user layer → the cell reports the schema default.
assert.equal(Config({}).lowBalanceThreshold.get(), 10, "an absent section resolves through the default");

// Explicit values are carried by the cell.
assert.equal(Config({ lowBalanceThreshold: 15 }).lowBalanceThreshold.get(), 15, "an explicit value is carried");

// Negative threshold is rejected.
assert.throws(() => Config({ lowBalanceThreshold: -1 }), /lowBalanceThreshold/, "negative threshold must throw");

// Non-number threshold is rejected (the form sends numbers only).
assert.throws(() => Config({ lowBalanceThreshold: "10" }), /lowBalanceThreshold/, "string threshold must throw");

// `pricing` is DECLARED and volatile now (0.4.0): the settings service projects
// every write through the volatile form before it replaces the profile row, so
// an undeclared key would be dropped from the row on the next save. It arrives
// as a live cell like every other volatile field. The legacy `displayMode` field
// from ≤0.1.4 stays unknown on purpose: it is dead config and expansion keeps
// it, so a stale key never breaks a write.
const resolved = Config({ pricing: { "deepseek-v4-flash": { input: 1, output: 2 } }, displayMode: "stats" });
assert.deepEqual(resolved.pricing.get(), { "deepseek-v4-flash": { input: 1, output: 2 } }, "the declared pricing cell must carry the override table");
assert.equal(resolved.displayMode, "stats", "legacy displayMode key must be preserved (ignored)");
assert.equal(periodsOf(resolvePricing(resolved)["deepseek-v4-flash"], LEGACY_PRICING["deepseek-v4-flash"]).offpeak.input, 1, "the preserved pricing table must still override");

// The source list defaults to DeepSeek plus OpenCode GO, in that order; each
// source carries its own display/window choice and starts on the percentage of
// the most constrained window.
assert.deepEqual(resolved.balanceSources.get().map((source) => source.provider), ["deepseek", "opencode-go"], "the default source list is ordered");
assert.deepEqual(resolved.balanceSources.get().map((source) => [source.display, source.window]), [["percent", "worst"], ["percent", "worst"]], "quota sources default to the percentage of the worst window");
// A hand-written partial entry is accepted: normalization fills the rest.
const withSources = Config({ balanceSources: [{ provider: "opencode-go", enabled: false }] });
assert.deepEqual(withSources.balanceSources.get().map((source) => [source.provider, source.enabled]), [["opencode-go", false]], "a partial source entry resolves");

// ---- legacy settings document rescue -------------------------------------
// DSH 0.2.0 imported the removed `settings.yaml` sections keyed by entry id,
// but skipped ours while the bundle was refused for incompatible peers. The
// scan is deliberately narrow: one top-level section, one scalar.
const legacyDocument = [
	"ui-theme:",
	"  preference: light",
	"session-cost:",
	"  displayMode: stats",
	"  lowBalanceThreshold: 5",
	"token-heatmap:",
	"  lowBalanceThreshold: 99"
].join("\n");
assert.equal(legacySettingFromDocument(legacyDocument, "session-cost", "lowBalanceThreshold"), 5, "the section value must be read");
assert.equal(legacySettingFromDocument(legacyDocument, "token-heatmap", "lowBalanceThreshold"), 99, "another section must not bleed in");
assert.equal(legacySettingFromDocument(legacyDocument, "session-cost", "missing"), null, "an absent field reads null");
assert.equal(legacySettingFromDocument("session-cost:\n  lowBalanceThreshold: -3", "session-cost", "lowBalanceThreshold"), null, "negative values are ignored");
assert.equal(legacySettingFromDocument("session-cost:\n  lowBalanceThreshold: \"7.5\" # keep", "session-cost", "lowBalanceThreshold"), 7.5, "quotes and inline comments are tolerated");
assert.equal(legacySettingFromDocument(null, "session-cost", "lowBalanceThreshold"), null, "a missing document reads null");
assert.equal(legacySettingFromDocument("  session-cost:\n    lowBalanceThreshold: 5", "session-cost", "lowBalanceThreshold"), null, "an indented section is not the top-level one");
// Nested sections and other keys must not be mistaken for ours: the scan stops
// at the next top-level key.
assert.equal(legacySettingFromDocument("session-cost:\n  displayMode: stats\nother:\n  lowBalanceThreshold: 3", "session-cost", "lowBalanceThreshold"), null, "the scan must stop at the next section");
assert.equal(dshHomeDirectory({ DSH_HOME: "  C:/custom-home  " }), "C:/custom-home", "DSH_HOME wins and is trimmed");
assert.equal(dshHomeDirectory({ DSH_HOME: "   " }), join(homedir(), ".dsh"), "a blank DSH_HOME falls back to the home directory");
assert.equal(dshHomeDirectory({}), join(homedir(), ".dsh"), "without DSH_HOME the home directory is used");

// ---- the rescue end to end ----------------------------------------------
// A full pass with a fake host and a temporary DSH home: the value only moves
// when the entry has no user layer of its own, and it goes through
// `settings.update(entryId, patch)` — the 0.2.0 write API (the old
// `register`/`get` pair is gone).
const rescueHome = mkdtempSync(join(tmpdir(), "dsh-session-cost-"));
const legacyFile = join(rescueHome, "settings.yaml.imported");
writeFileSync(legacyFile, "session-cost:\n  displayMode: stats\n  lowBalanceThreshold: 5\n");
const rescueWrites = [];
const rescueCtx = {
	logger: { info: () => {}, warn: () => {} },
	settings: {
		describe: () => [{ ns: "session-cost", value: { lowBalanceThreshold: 10 }, user: {} }],
		update: (ns, patch) => { rescueWrites.push([ns, patch]); return Promise.resolve(); }
	}
};
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = rescueHome;
try {
	await rescueLegacyThreshold(rescueCtx);
	assert.deepEqual(rescueWrites, [["session-cost", { lowBalanceThreshold: 5 }]], "the legacy value must be written once");
	// A second boot sees a user value and stays out of the way.
	rescueWrites.length = 0;
	rescueCtx.settings.describe = () => [{ ns: "session-cost", value: { lowBalanceThreshold: 5 }, user: { lowBalanceThreshold: 5 } }];
	await rescueLegacyThreshold(rescueCtx);
	assert.deepEqual(rescueWrites, [], "an entry that already carries a user value must not be touched");
	// A document holding the schema default is not worth a write either.
	rescueCtx.settings.describe = () => [{ ns: "session-cost", value: { lowBalanceThreshold: 10 }, user: {} }];
	writeFileSync(legacyFile, "session-cost:\n  lowBalanceThreshold: 10\n");
	await rescueLegacyThreshold(rescueCtx);
	assert.deepEqual(rescueWrites, [], "the schema default must not be written back");
	// A missing document (or a failing settings service) must stay silent.
	rescueCtx.settings.describe = () => [];
	await rescueLegacyThreshold(rescueCtx);
	await rescueLegacyThreshold({ logger: { info: () => {}, warn: () => {} }, settings: { describe: () => { throw new Error("boom"); }, update: () => { throw new Error("boom"); } } });
	assert.deepEqual(rescueWrites, [], "no write may come from a broken or empty host state");
} finally {
	if (previousHome === void 0) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = previousHome;
	rmSync(rescueHome, { recursive: true, force: true });
}

// ---- the plugin body against a fake host --------------------------------
// DSH 0.2.0 dropped `settings.register(ns, schema)` (the Config export is the
// form now) and dropped `settings.get(ns)` (entries ARE the namespaces), so the
// body must register nothing beyond its exact routes. 0.4.0 added the
// multi-source route; the DeepSeek-only `/balance` endpoint stays as an alias
// for the 0.3.x browser half.
const routes = [];
const settingsCalls = [];
const fakeCtx = {
	root: {},
	logger: { info: () => {}, warn: () => {} },
	effect: (fn) => { fn(); return () => {}; },
	get: (key) => (key === "settings" ? { describe: () => { settingsCalls.push("describe"); return []; }, update: () => { settingsCalls.push("update"); return Promise.resolve(); } } : void 0),
	webServer: { register: (route) => { routes.push(route); return () => {}; } }
};
apply(fakeCtx, {});
assert.deepEqual(routes.map((route) => [route.kind, route.path]), [
	["exact", "/api/session-cost/summary"],
	["exact", "/api/session-cost/sources"],
	["exact", "/api/session-cost/catalog"],
	["exact", "/api/session-cost/fx"],
	["exact", "/api/session-cost/pricing"],
	["exact", "/api/session-cost/balance"]
], "the body must register exactly the six exact routes");
assert.equal(typeof routes[0].handler, "function", "each route must own a handler");
assert.deepEqual(settingsCalls, [], "a host without a legacy document must not touch the settings service");

// ---- a stock cordis context does not expose `root` ----------------------
// `root` is a service this plugin never injects, and reading it THROWS
// ("cannot get property \"root\" without inject") — an optional chain cannot
// absorb a throwing getter. 0.3.5 read `ctx.root?.loader` while registering,
// so the throw escaped `apply()` and neither route mounted: a real host
// answered 404 on /api/session-cost/summary while the client polled it forever.
// The fake context above carries a plain `root: {}`, which is exactly why the
// suite stayed green. This one models the host: touching `root` throws.
const stockRoutes = [];
const stockCtx = {
	logger: { info: () => {}, warn: () => {} },
	effect: (fn) => { fn(); return () => {}; },
	get: (key) => (key === "settings" ? { describe: () => [], update: () => Promise.resolve() } : void 0),
	webServer: { register: (route) => { stockRoutes.push(route); return () => {}; } }
};
Object.defineProperty(stockCtx, "root", {
	enumerable: true,
	get() { throw new Error('cannot get property "root" without inject'); }
});
apply(stockCtx, {});
assert.deepEqual(stockRoutes.map((route) => [route.kind, route.path]), [
	["exact", "/api/session-cost/summary"],
	["exact", "/api/session-cost/sources"],
	["exact", "/api/session-cost/catalog"],
	["exact", "/api/session-cost/fx"],
	["exact", "/api/session-cost/pricing"],
	["exact", "/api/session-cost/balance"]
], "a context without an injected `root` must still register every route");

// ---- the resolver path over a fake sessions service ---------------------
// `foldSessionCost` is the only reader of the session log; 0.2.0 kept both
// `sessions.list()` and `session.seq` / `session.eventAt(seq)`. The event shape
// is the one session-shape-smoke pins in detail; here it only has to prove the
// service seam still resolves and prices.
const foldNow = Date.now();
const foldEvents = [
	{ seq: 1, time: foldNow, type: "request/header", data: { header: { config: { provider: "deepseek-official", model: "deepseek-flash" } } } },
	{ seq: 2, time: foldNow, type: "assistant/message", data: { turn: 0, step: 0, message: { source: { provider: "deepseek-official", model: "deepseek-flash" } }, usage: { inputTokens: 2000, outputTokens: 800, cacheReadTokens: 0 } } }
];
const fakeSession = { id: "s-1", seq: foldEvents.length, eventAt: (n) => foldEvents[n] };
const folded = foldSessionCost({ list: () => [fakeSession] }, "s-1", resolvePricing(undefined));
assert.ok(folded !== null && folded.models.length === 1, "the fold must resolve one model");
assert.equal(folded.tokens.inputTokens, 2000, "the usage sample must be read through eventAt");
assert.ok(folded.cost > 0, "a priced model must bill above zero");
assert.equal(foldSessionCost({ list: () => [] }, "missing", resolvePricing(undefined)), null, "an unknown session folds to null");

// ---- resolvePricing: flat and per-period override shapes -----------------
// Defaults are untouched by an absent config (current V4.1-Flash rates).
const defaults = resolvePricing(undefined);
assert.equal(defaults["deepseek-v4-flash"].offpeak.input, 1, "default off-peak flash input ¥1");
assert.equal(defaults["deepseek-v4-flash"].peak.output, 8, "default peak flash output ¥8");
assert.equal(defaults["deepseek-flash"].offpeak.cacheRead, 0.02, "the 0.1.5 short id is priced too");
// Flat override applies one rate to every period (resolved via periodsOf).
const flat = resolvePricing({ pricing: { "deepseek-v4-flash": { input: 2, cacheRead: 0.1, cacheWrite: 2, output: 4 } } });
const flatRates = periodsOf(flat["deepseek-v4-flash"], LEGACY_PRICING["deepseek-v4-flash"]);
assert.equal(flatRates.offpeak.input, 2, "flat override sets off-peak input");
assert.equal(flatRates.peak.input, 2, "flat override sets peak input too");
assert.equal(flatRates.peak.cacheRead, 0.1, "flat override sets peak cacheRead");
assert.equal(flatRates.offpeak.output, 4, "flat override sets off-peak output");
assert.equal(flatRates.legacy.input, 2, "flat override prices the legacy period too");
// Per-period override sets distinct 空闲/高峰 rates; untouched fields inherit.
const perPeriod = resolvePricing({
	pricing: {
		"deepseek-v4-flash": {
			offpeak: { input: 1.5, output: 4.5 },
			peak: { input: 3, output: 9 }
		}
	}
});
assert.equal(perPeriod["deepseek-v4-flash"].offpeak.input, 1.5, "per-period off-peak input");
assert.equal(perPeriod["deepseek-v4-flash"].peak.input, 3, "per-period peak input");
assert.equal(perPeriod["deepseek-v4-flash"].peak.cacheRead, 0.04, "untouched peak cacheRead inherits the default");
assert.equal(perPeriod["deepseek-v4-flash"].offpeak.cacheWrite, 1, "untouched off-peak cacheWrite inherits the default");
// Invalid entries fall back, negatives rejected, unknown keys still merged.
const sanitized = resolvePricing({ pricing: { "deepseek-v4-flash": { input: -5 }, junk: { input: 1 } } });
assert.equal(periodsOf(sanitized["deepseek-v4-flash"], LEGACY_PRICING["deepseek-v4-flash"]).offpeak.input, 1, "negative override falls back to the default");
assert.equal(sanitized.junk.input, 1, "unknown model keys keep the legacy merge behavior");

console.log("settings schema contract smoke passed");
