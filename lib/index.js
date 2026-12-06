/**
 * dsh-session-cost — server half.
 *
 * Registers loopback-only endpoints on the web server:
 *   GET /api/session-cost/summary?session=<id> — estimated cost of one LIVE
 *       session: per-model token buckets (folded from the session event log
 *       with the same replace-last-sample semantics as dsh-token-meter's
 *       `tokenUsage` projection) priced against the CNY table in ./cost.js.
 *   GET /api/session-cost/sources — every configured balance/quota source in
 *       config order (./sources.js), each through its own credential seam and
 *       with a short shared cache (2 minutes, single-flight); `?refresh=1`
 *       forces every source upstream. One failing provider never blanks the
 *       others.
 *   GET /api/session-cost/balance — compatibility alias for the first enabled
 *       DeepSeek source, in the DeepSeek-only shape the 0.3.x client expects.
 *
 * The endpoints live under the `/api` prefix as exact routes; each handler
 * applies its own peer-socket loopback fence, and DSH 0.2.0 additionally
 * requires its own browser-session cookie for every request, so an
 * unauthenticated caller never reaches them at all.
 *
 * The per-session cost fold is INCREMENTAL: each session's fold state is
 * cached in memory keyed by session id, and only the events added since the
 * last fold are processed on every request, so steady-state cost stays
 * O(new events) no matter how large the session log grows.
 *
 * Provider configuration is read straight from the harness settings
 * (`llm-deepseek` namespace), and the API key is resolved through the
 * credentials seam at request time — nothing is stored by this plugin.
 *
 * DSH 0.2.0 replaced the plugin-owned settings namespace with schema-derived
 * plugin CONFIG: a plugin exports its `Config`, the Loader keys the resulting
 * form by the profile entry id (our bundle row is `session-cost`), and the
 * browser edits it through `ctx.configForms.get("session-cost")`. The old
 * `settings.yaml` sections were imported per entry id by DSH itself — except
 * ours, which was not mounted at that moment (incompatible peers), so this
 * half also carries a one-time rescue of that value.
 *
 * @module dsh-session-cost
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { applyUsageDelta, computeCost, createCostState, DEFAULT_PRICING } from "./cost.js";
import {
	createSourceReader,
	DEFAULT_SOURCES,
	normalizeSources,
	resolveSourceFacts,
	sourceStatusOf,
	unwrapCell
} from "./sources.js";
import { catalogStatusOf, queryOpencodeGoModels } from "./catalog.js";
import { FX_TTL_MS, fxStatusOf, queryUsdCnyRate } from "./fx.js";
import z from "@deepseek-ai/schemastery";

/** Stable Cordis plugin name. */
const name = "session-cost";

/** Services required before this plugin activates. */
const inject = ["webServer", "sessions", "credentials", "settings"];

//#region plugin config
/**
 * Profile entry id this plugin's form is keyed by: the `id` of the row our
 * bundle patch inserts, which is also what `ctx.configForms.get(...)` asks for
 * on the client. DSH 0.2.0 derives the settings form from this schema, so the
 * field is editable (and durable) without any registration call.
 */
const SETTINGS_NAMESPACE = "session-cost";

/**
 * Configurable fields of this plugin. `lowBalanceThreshold` (CNY) colors the
 * balance readings red below it.
 *
 * **`.volatile()` is load-bearing.** DSH 0.2.0 exposes a plugin's settings as
 * the fields its Config marks volatile (`meta.volatile`): `SettingsForms`
 * builds every form with `volatileForm()`, which returns `undefined` for a
 * schema with none — the entry then disappears from `describe()` (so the
 * browser form stays `unavailable` forever and reads back nothing) and every
 * write throws `Plugin entry "…" has no volatile fields`. A field declared
 * without it looks configurable in the editor and silently is not, which is
 * exactly how the threshold stopped taking effect once.
 *
 * Every persisted field below MUST be declared and `.volatile()`: the settings
 * service projects a write through `volatileForm(schema)` before replacing the
 * profile row, so an undeclared key is dropped from the row on the next save
 * (this is why `pricing` is declared now — it used to be silently erased the
 * moment someone edited the threshold). `pricing` is typed `z.any()` because
 * it is power-user table configuration, not a form field; `resolvePricing`
 * keeps reading it leniently.
 */
/**
 * Default low-balance threshold (CNY). Kept as a plain constant because a
 * volatile field resolves to a live CELL, not a number: comparing a scanned
 * legacy value against `Config({}).lowBalanceThreshold` would compare a number
 * to an object and always look "non-default".
 */
const DEFAULT_LOW_BALANCE_THRESHOLD = 10;

const Config = z.object({
	lowBalanceThreshold: z.number().min(0).default(DEFAULT_LOW_BALANCE_THRESHOLD).volatile(),
	/** Per-model price overrides (live cell); see ./cost.js. */
	pricing: z.any().default({}).volatile(),
	/**
	 * Per-model overrides for the GATEWAY CATALOG prices (USD per 1M tokens),
	 * keyed by catalog model id. Separate from `pricing` on purpose: the stored
	 * rates are CNY, the catalog is USD, and mixing them would silently change
	 * what a number means.
	 */
	catalogPricing: z.any().default({}).volatile(),
	/**
	 * Ordered, user-composed list of API balance/quota sources. Order is the
	 * display order; `enabled` hides a source without losing its settings.
	 */
	balanceSources: z.array(z.object({
		id: z.string().default(""),
		provider: z.string().default(""),
		enabled: z.boolean().default(true),
		label: z.string().default(""),
		apiKeyEnv: z.string().default(""),
		baseURL: z.string().default(""),
		/** Primary figure for a quota source: percentage (default) or amount. */
		display: z.union([z.const("percent"), z.const("cost")]).default("percent"),
		/** Which window that figure reads: the most constrained one, or a pinned window. */
		window: z.union([z.const("worst"), z.const("rolling"), z.const("weekly"), z.const("monthly")]).default("worst"),
		/** Percentage at which a quota reading turns red (0 disables the warning). */
		threshold: z.number().min(0).max(100).default(80),
		windowLimits: z.object({
			rolling: z.number().default(12),
			weekly: z.number().default(30),
			monthly: z.number().default(60)
		}).default({})
	})).default(DEFAULT_SOURCES).volatile()
	,
	/** Currency the totals are displayed in (the stored rates stay per source). */
	displayCurrency: z.union([z.const("CNY"), z.const("USD")]).default("CNY").volatile(),
	/** CNY per USD, used ONLY to convert a list-price estimate for display. */
	usdCnyRate: z.number().min(0.1).default(7.1).volatile()
});
/** @deprecated 0.1.x name; the schema IS the config now. Kept for old importers. */
const SessionCostSettingsSchema = Config;
//#endregion

//#region legacy settings document
/** DSH home resolution, mirroring `@deepseek-ai/dsh-home-paths` (no extra peer). */
function dshHomeDirectory(env = process.env) {
	const configured = env.DSH_HOME;
	if (typeof configured === "string" && configured.trim() !== "") return configured.trim();
	return join(homedir(), ".dsh");
}

/**
 * Best-effort read of one scalar out of the pre-0.2.0 `settings.yaml` section
 * for this entry. DSH's own importer moves those sections into the profile
 * once, keyed by entry id — and skipped ours while the bundle was refused for
 * incompatible peers, leaving the value only in the renamed document. This is
 * a deliberately narrow scan (one top-level section, one scalar) rather than a
 * YAML dependency: anything it cannot read is simply left for the user.
 * @param text - contents of `settings.yaml` or `settings.yaml.imported`.
 * @param section - top-level section name (`session-cost`).
 * @param field - scalar key inside it (`lowBalanceThreshold`).
 * @returns the finite non-negative number, or null.
 */
function legacySettingFromDocument(text, section, field) {
	if (typeof text !== "string") return null;
	const lines = text.split(/\r?\n/);
	const inSection = /^[^\s#][^:]*:/;
	let inside = false;
	for (const line of lines) {
		if (inSection.test(line)) {
			inside = line.trim() === `${section}:` && !line.startsWith(" ");
			continue;
		}
		if (!inside) continue;
		const match = /^\s+([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(line);
		if (match === null || match[1] !== field) continue;
		const raw = match[2].replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "");
		const value = Number(raw);
		return Number.isFinite(value) && value >= 0 ? value : null;
	}
	return null;
}

/** Files the legacy value may still live in, newest name first. */
const LEGACY_THRESHOLD_FILES = ["settings.yaml.imported", "settings.yaml"];

/**
 * One-time rescue of the threshold from the removed settings document.
 *
 * Only runs when the entry has no user-set value yet (`describe()` reports the
 * raw user layer), and only for a non-default number — a plugin that never
 * touched the setting keeps inheriting the schema default. Failures are
 * logged and ignored: this is a convenience, never a boot dependency.
 * @param ctx - plugin context carrying the settings service.
 */
async function rescueLegacyThreshold(ctx) {
	try {
		const descriptors = ctx.settings.describe();
		const entry = descriptors.find((row) => row.ns === SETTINGS_NAMESPACE);
		if (entry === void 0) return;
		const user = entry.user;
		if (user !== null && typeof user === "object" && Object.hasOwn(user, "lowBalanceThreshold")) return;
		const home = dshHomeDirectory();
		let legacy = null;
		for (const file of LEGACY_THRESHOLD_FILES) {
			try {
				legacy = legacySettingFromDocument(readFileSync(join(home, file), "utf8"), SETTINGS_NAMESPACE, "lowBalanceThreshold");
			} catch {
				continue;
			}
			if (legacy !== null) break;
		}
		if (legacy === null || legacy === DEFAULT_LOW_BALANCE_THRESHOLD) return;
		await ctx.settings.update(SETTINGS_NAMESPACE, { lowBalanceThreshold: legacy });
		ctx.logger.info(`session-cost: carried lowBalanceThreshold=${legacy} over from the removed settings.yaml`);
	} catch (error) {
		ctx.logger.warn(`session-cost: legacy threshold rescue skipped: ${String(error)}`);
	}
}
//#endregion

const SUMMARY_PATH = "/api/session-cost/summary";
const SOURCES_PATH = "/api/session-cost/sources";
const CATALOG_PATH = "/api/session-cost/catalog";
const FX_PATH = "/api/session-cost/fx";
const PRICING_PATH = "/api/session-cost/pricing";
const BALANCE_PATH = "/api/session-cost/balance";
const BALANCE_TTL_MS = 2 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 15000;

/** Shared reader: one TTL cache + single-flight slot per source id. */
const sourceReader = createSourceReader({ ttlMs: BALANCE_TTL_MS, timeoutMs: UPSTREAM_TIMEOUT_MS });

/** Model catalog cache: per source id, 10 minutes (prices move rarely). */
const CATALOG_TTL_MS = 10 * 60 * 1000;
const catalogCache = new Map();
const catalogInflight = new Map();

/** USD/CNY display rate: one cached reading, 6 hours, single-flight. */
let fxCache = null;
let fxInflight = null;

/**
 * GET /api/session-cost/pricing — the EFFECTIVE per-model rates (defaults with
 * the user's overrides folded in), flattened to one rate set per model so the
 * settings page can edit them without knowing about the 峰谷 pairs.
 */
async function handlePricing(ctx, req, res, pricingOf) {
	if (rejectForeignCaller(req, res)) return;
	try {
		const pricing = pricingOf();
		const models = Object.entries(pricing).map(([id, entry]) => {
			// A 峰谷 pair edits as its off-peak half; the peak half is derived by
			// the same doubling rule the table already follows.
			const flat = entry !== null && typeof entry === "object" && entry.offpeak !== void 0 ? entry.offpeak : entry;
			return {
				id,
				currency: "CNY",
				rates: {
					input: numOf(flat?.input) ?? 0,
					cacheRead: numOf(flat?.cacheRead) ?? 0,
					cacheWrite: numOf(flat?.cacheWrite) ?? 0,
					output: numOf(flat?.output) ?? 0
				}
			};
		}).sort((left, right) => left.id.localeCompare(right.id));
		json(res, 200, { ok: true, updatedAt: Date.now(), models });
	} catch (error) {
		ctx.logger.warn(`session-cost: pricing handler failed: ${String(error)}`);
		json(res, 500, { ok: false, error: "internal", message: error instanceof Error ? error.message : String(error) });
	}
}

/**
 * GET /api/session-cost/fx — the display rate, best effort. The client falls
 * back to its configured rate when this answers `ok: false`.
 */
async function handleFx(ctx, req, res) {
	if (rejectForeignCaller(req, res)) return;
	try {
		const url = new URL(req.url ?? "/", "http://x");
		const force = url.searchParams.get("refresh") === "1";
		if (!force && fxCache !== null && Date.now() - fxCache.fetchedAt < FX_TTL_MS) {
			json(res, 200, { ok: true, ...fxCache });
			return;
		}
		if (fxInflight !== null) {
			const value = await fxInflight;
			json(res, 200, value);
			return;
		}
		fxInflight = (async () => {
			try {
				const reading = await queryUsdCnyRate({});
				fxCache = { rate: reading.rate, source: reading.source, fetchedAt: Date.now() };
				return { ok: true, ...fxCache };
			} catch (error) {
				ctx.logger.warn(`session-cost: FX rate unavailable: ${String(error)}`);
				return { ok: false, error: fxStatusOf(error), message: error instanceof Error ? error.message : String(error), fetchedAt: Date.now() };
			} finally {
				fxInflight = null;
			}
		})();
		json(res, 200, await fxInflight);
	} catch (error) {
		ctx.logger.warn(`session-cost: fx handler failed: ${String(error)}`);
		json(res, 200, { ok: false, error: "unavailable", message: error instanceof Error ? error.message : String(error) });
	}
}

/** One gateway's price table, cached and single-flighted per source id. */
async function readCatalog(ctx, source, force) {
	const cached = catalogCache.get(source.id);
	if (!force && cached !== void 0 && Date.now() - cached.at < CATALOG_TTL_MS) return cached.value;
	const pending = catalogInflight.get(source.id);
	if (pending !== void 0) return pending;
	const request = (async () => {
		try {
			const facts = await resolveSourceFacts(ctx, source);
			if (facts.apiKey === "") {
				const error = new Error(facts.apiKeyEnv);
				error.providerStatus = "no-credential";
				throw error;
			}
			const value = await queryOpencodeGoModels({
				baseURL: facts.baseURL,
				apiKey: facts.apiKey,
				timeoutMs: UPSTREAM_TIMEOUT_MS
			});
			catalogCache.set(source.id, { at: Date.now(), value });
			return value;
		} finally {
			catalogInflight.delete(source.id);
		}
	})();
	catalogInflight.set(source.id, request);
	return request;
}

/**
 * GET /api/session-cost/catalog — list-price equivalents (USD per 1M tokens)
 * for the gateway's models, one entry per enabled OpenCode GO source. The
 * figures are NOT what the subscription charges; the client labels them as
 * estimates.
 */
async function handleCatalog(ctx, req, res, sourcesOf) {
	if (rejectForeignCaller(req, res)) return;
	try {
		const url = new URL(req.url ?? "/", "http://x");
		const force = url.searchParams.get("refresh") === "1";
		const sources = sourcesOf().filter((source) => source.enabled && source.provider === "opencode-go");
		const items = await Promise.all(sources.map(async (source) => {
			try {
				const catalog = await readCatalog(ctx, source, force);
				return { ok: true, id: source.id, provider: source.provider, currency: "USD", models: catalog.models };
			} catch (error) {
				const status = sourceStatusOf(source, error);
				if (status !== "no-credential") ctx.logger.warn(`session-cost: catalog "${source.id}" failed: ${String(error)}`);
				return {
					ok: false,
					id: source.id,
					provider: source.provider,
					error: catalogStatusOf(error) === "no-credential" ? status : catalogStatusOf(error),
					message: error instanceof Error ? error.message : String(error)
				};
			}
		}));
		json(res, 200, { ok: true, updatedAt: Date.now(), items });
	} catch (error) {
		ctx.logger.warn(`session-cost: catalog handler failed: ${String(error)}`);
		json(res, 500, { ok: false, error: "internal", message: error instanceof Error ? error.message : String(error) });
	}
}

/** Write a JSON response. */
function json(res, status, value) {
	const body = JSON.stringify(value);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-cache"
	});
	res.end(body);
}

/**
 * Loopback fence, primary on the PEER SOCKET address (not the
 * client-controllable Host header): the request must come from a loopback
 * interface. IPv4-mapped IPv6 (`::ffff:127.0.0.1`) is normalized. The Host
 * header is kept as an additional check, never as the deciding one.
 */
function isLoopbackAddress(address) {
	if (typeof address !== "string") return false;
	const a = address.toLowerCase();
	if (a === "::1") return true;
	const ipv4 = a.startsWith("::ffff:") ? a.slice(7) : a;
	const octets = ipv4.split(".");
	return octets.length === 4 && octets[0] === "127" && octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/** Parse a Host header without breaking bracketed or bare IPv6 literals. */
function hostNameOf(value) {
	if (typeof value !== "string") return null;
	const host = value.trim().toLowerCase();
	if (host.startsWith("[")) {
		const close = host.indexOf("]");
		if (close <= 1) return null;
		const suffix = host.slice(close + 1);
		if (suffix !== "" && !/^:\d+$/.test(suffix)) return null;
		return host.slice(1, close);
	}
	const firstColon = host.indexOf(":");
	const lastColon = host.lastIndexOf(":");
	if (firstColon !== lastColon) return host;
	if (lastColon === -1) return host.replace(/\.$/, "");
	if (!/^\d+$/.test(host.slice(lastColon + 1))) return null;
	return host.slice(0, lastColon).replace(/\.$/, "");
}

function isLoopbackHostHeader(req) {
	const hostName = hostNameOf(req.headers.host);
	return hostName === "localhost" || isLoopbackAddress(hostName);
}

/** Refuse non-loopback callers and non-GET methods before any work. */
function rejectForeignCaller(req, res) {
	if (req.method !== "GET") {
		res.writeHead(405, { "content-type": "application/json; charset=utf-8" });
		res.end(JSON.stringify({ ok: false, error: "method-not-allowed" }));
		return true;
	}
	const peer = req.socket?.remoteAddress;
	if (isLoopbackAddress(peer) && isLoopbackHostHeader(req)) return false;
	json(res, 403, { ok: false, error: "forbidden" });
	return true;
}

//#region per-session cost fold
/** In-memory per-session fold states keyed by session id. */
const costStates = new Map();

/**
 * Enumerate a live session's events from an offset, across session shapes.
 *
 * Pre-0.1.2 sessions kept the whole log on the object as `.events`; DSH
 * 0.1.2+ (rc.1) live sessions expose no `.events` array — the count is
 * `session.seq` and each event is read via `session.eventAt(seq)` (0-based,
 * the same reads @deepseek-ai/dsh-token-meter uses).
 * @returns `{ count, events }` — `count` the session's total event count,
 *   `events` the events from `from` onward.
 */
function liveSessionEvents(session, from) {
	if (Array.isArray(session.events)) {
		return { count: session.events.length, events: session.events.slice(from) };
	}
	if (typeof session.seq !== "number" || typeof session.eventAt !== "function") {
		return { count: 0, events: [] };
	}
	const events = [];
	for (let seq = from; seq < session.seq; seq += 1) {
		const event = session.eventAt(seq);
		if (event !== void 0) events.push(event);
	}
	return { count: session.seq, events };
}

/**
 * Fold the events added since the last fold for one live session and return
 * the per-model cost breakdown. Sessions not in the live registry (closed,
 * or never seen by this process) produce null.
 * @param sessions - the harness "sessions" service.
 * @param sessionId - session id to compute.
 * @param pricing - pricing table.
 */
function foldSessionCost(sessions, sessionId, pricing) {
	if (sessions === void 0 || sessions === null) return null;
	let session = null;
	for (const candidate of sessions.list()) {
		if (candidate.id === sessionId) {
			session = candidate;
			break;
		}
	}
	if (session === null) return null;
	const state = costStates.get(sessionId) ?? createCostState();
	const { count, events } = liveSessionEvents(session, state.consumed ?? 0);
	if ((state.consumed ?? 0) < count) {
		applyUsageDelta(state, events);
		state.consumed = count;
	}
	costStates.set(sessionId, state);
	const cost = computeCost(state, pricing);
	// Diagnostics for the "cost is stuck at ¥0" class of report: a zero total
	// is either "no usage sample was recognized in this session's events" or
	// "samples were recognized but no pricing entry matched their model", and
	// the two look identical in the UI. `priced` is the number of models that
	// resolved a rate; `eventTypes` (only populated while nothing is priced)
	// then says whether the expected event types are even present.
	cost.diagnostics = {
		events: count,
		samples: state.models.size,
		priced: cost.models.filter((row) => row.price !== null && row.price !== void 0).length,
		models: cost.models.map((row) => row.model)
	};
	if (cost.diagnostics.priced === 0 && count > 0) {
		const types = new Map();
		for (const event of liveSessionEvents(session, 0).events) {
			const type = typeof event?.type === "string" ? event.type : "(no type)";
			types.set(type, (types.get(type) ?? 0) + 1);
		}
		cost.diagnostics.eventTypes = [...types.entries()]
			.sort((a, b) => b[1] - a[1])
			.slice(0, 12)
			.map(([type, n]) => `${type}=${n}`);
	}
	return cost;
}
//#endregion

//#region balance
/** Coerce a numeric value (number or numeric string, e.g. DeepSeek's "7.09") to a number, or undefined. */
function numOf(value) {
	if (value === null || value === void 0) return void 0;
	const n = Number(value);
	return Number.isFinite(n) ? n : void 0;
}

/**
 * Read every enabled source, in config order, isolating failures.
 *
 * The response is one entry per source: a success carries the normalized
 * reading (`kind`, `currency`, `balance` or `windows`), a failure carries
 * `{ ok: false, error, message }` and does not stop the others.
 */
async function handleSources(ctx, req, res, sourcesOf) {
	if (rejectForeignCaller(req, res)) return;
	try {
		const url = new URL(req.url ?? "/", "http://x");
		const force = url.searchParams.get("refresh") === "1";
		const sources = sourcesOf().filter((source) => source.enabled);
		const items = await Promise.all(sources.map(async (source) => {
			try {
				const reading = await sourceReader.read(ctx, source, { force });
				return { ok: true, ...reading };
			} catch (error) {
				const status = sourceStatusOf(source, error);
				if (status !== "no-credential") {
					ctx.logger.warn(`session-cost: source "${source.id}" failed: ${String(error)}`);
				}
				return {
					ok: false,
					id: source.id,
					provider: source.provider,
					label: source.label,
					error: status,
					message: error instanceof Error ? error.message : String(error)
				};
			}
		}));
		json(res, 200, { ok: true, updatedAt: Date.now(), items });
	} catch (error) {
		ctx.logger.warn(`session-cost: sources handler failed: ${String(error)}`);
		json(res, 500, { ok: false, error: "internal", message: error instanceof Error ? error.message : String(error) });
	}
}

/**
 * Compatibility alias: the first enabled DeepSeek source, projected onto the
 * DeepSeek-only envelope the 0.3.x browser half polls. It shares the reader's
 * cache, so polling both endpoints costs one upstream query per TTL.
 */
async function handleBalance(ctx, req, res, sourcesOf) {
	if (rejectForeignCaller(req, res)) return;
	try {
		const url = new URL(req.url ?? "/", "http://x");
		const force = url.searchParams.get("refresh") === "1";
		const source = sourcesOf().find((candidate) => candidate.enabled && candidate.provider === "deepseek");
		if (source === void 0) {
			json(res, 200, { ok: false, error: "no-credential", message: "", fetchedAt: Date.now() });
			return;
		}
		try {
			const reading = await sourceReader.read(ctx, source, { force });
			json(res, 200, { ok: true, balance: reading.balance, fetchedAt: Date.now() });
		} catch (error) {
			const status = sourceStatusOf(source, error);
			const message = error instanceof Error ? error.message : String(error);
			if (status === "no-credential") {
				json(res, 200, { ok: false, error: status, message, fetchedAt: Date.now() });
			} else {
				ctx.logger.warn(`session-cost: balance source failed: ${String(error)}`);
				json(res, 502, { ok: false, error: status, message, fetchedAt: Date.now() });
			}
		}
	} catch (error) {
		ctx.logger.warn(`session-cost: balance handler failed: ${String(error)}`);
		json(res, 502, { ok: false, error: "failed", message: error instanceof Error ? error.message : String(error) });
	}
}
//#endregion

async function handleSummary(ctx, req, res, pricing) {
	if (rejectForeignCaller(req, res)) return;
	try {
		const url = new URL(req.url ?? "/", "http://x");
		const sessionId = url.searchParams.get("session");
		if (sessionId === null || sessionId === "") {
			json(res, 400, { ok: false, error: "missing-session", message: "?session=<id> is required" });
			return;
		}
		const result = foldSessionCost(ctx.get("sessions"), sessionId, pricing());
		if (result === null) {
			json(res, 404, { ok: false, error: "unknown-session", message: `session "${sessionId}" is not live` });
			return;
		}
		json(res, 200, {
			ok: true,
			sessionId,
			currency: "CNY",
			estimated: true,
			updatedAt: Date.now(),
			...result
		});
	} catch (error) {
		ctx.logger.warn(`session-cost: summary failed: ${String(error)}`);
		json(res, 500, { ok: false, error: "internal", message: error instanceof Error ? error.message : String(error) });
	}
}

/**
 * Lenient merge of optional plugin-config pricing over the defaults.
 *
 * `rawConfig.pricing` is a volatile field, so it may arrive as a live cell;
 * `unwrapCell` makes the plain and cell shapes equivalent. The table is read
 * per request rather than captured once, so editing it takes effect without a
 * restart.
 */
function resolvePricing(rawConfig) {
	const overrides = unwrapCell(rawConfig?.pricing);
	if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) return { ...DEFAULT_PRICING };
	const merged = { ...DEFAULT_PRICING };
	const numeric = (value, fallback) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
	const sanitize = (entry, base) => {
		const b = base ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
		return {
			input: numeric(entry.input, b.input),
			cacheRead: numeric(entry.cacheRead, b.cacheRead),
			cacheWrite: numeric(entry.cacheWrite, b.cacheWrite),
			output: numeric(entry.output, b.output)
		};
	};
	for (const [key, entry] of Object.entries(overrides)) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const base = merged[key];
		const baseOffpeak = base?.offpeak ?? base ?? null;
		if (entry.offpeak !== null && typeof entry.offpeak === "object" && !Array.isArray(entry.offpeak)
			&& entry.peak !== null && typeof entry.peak === "object" && !Array.isArray(entry.peak)) {
			// Per-period override: distinct 空闲/高峰 rates.
			merged[key] = {
				offpeak: sanitize(entry.offpeak, baseOffpeak),
				peak: sanitize(entry.peak, base?.peak ?? baseOffpeak)
			};
		} else {
			// Flat override: one rate applied to every period (legacy too).
			merged[key] = sanitize(entry, baseOffpeak);
		}
	}
	return merged;
}

/**
 * Plugin body: register the summary / sources / balance routes, then rescue a
 * threshold the removed settings document still holds. DSH 0.2.0 needs no
 * namespace registration — the exported `Config` is the form — so nothing here
 * touches the settings document beyond that one-time rescue.
 *
 * `pricing` and `balanceSources` are volatile fields, hence live cells. The
 * handlers below read them per request so a settings edit (or a hand-edited
 * profile patch picked up by a reload) needs no plugin restart.
 * @param ctx - plugin context carrying webServer, sessions, credentials, and settings.
 * @param rawConfig - resolved plugin config; `pricing` overrides the default table.
 */
function apply(ctx, rawConfig = {}) {
	const pricingOf = () => resolvePricing(rawConfig);
	const sourcesOf = () => normalizeSources(rawConfig?.balanceSources);
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: SUMMARY_PATH,
		handler: (req, res) => handleSummary(ctx, req, res, pricingOf)
	}), "session-cost: summary route");
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: SOURCES_PATH,
		handler: (req, res) => handleSources(ctx, req, res, sourcesOf)
	}), "session-cost: sources route");
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: CATALOG_PATH,
		handler: (req, res) => handleCatalog(ctx, req, res, sourcesOf)
	}), "session-cost: catalog route");
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: FX_PATH,
		handler: (req, res) => handleFx(ctx, req, res)
	}), "session-cost: fx route");
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: PRICING_PATH,
		handler: (req, res) => handlePricing(ctx, req, res, pricingOf)
	}), "session-cost: pricing route");
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: BALANCE_PATH,
		handler: (req, res) => handleBalance(ctx, req, res, sourcesOf)
	}), "session-cost: balance route");
	// Fire-and-forget: the rescue only writes when the entry has no user value
	// and the removed document still holds a non-default one, and it never
	// blocks activation. DSH's own importer waited for the Loader to settle, so
	// this waits too when the Loader exposes that promise.
	//
	// `ctx.get("loader")`, never `ctx.root?.loader`: `root` is a service this
	// plugin does not inject, and cordis' getter THROWS ("cannot get property
	// \"root\" without inject") — the optional chain cannot absorb that, so the
	// throw escaped `apply()` and took both route registrations with it (0.3.5:
	// summary/balance answered 404 while the client polled them forever).
	const loader = ctx.get("loader");
	const settled = typeof loader?.await === "function" ? Promise.resolve(loader.await()).catch(() => void 0) : Promise.resolve();
	settled.then(() => rescueLegacyThreshold(ctx)).catch(() => void 0);
}

export {
	apply,
	inject,
	name,
	Config,
	SUMMARY_PATH,
	SOURCES_PATH,
	CATALOG_PATH,
	FX_PATH,
	PRICING_PATH,
	BALANCE_PATH,
	foldSessionCost,
	resolvePricing,
	SETTINGS_NAMESPACE,
	SessionCostSettingsSchema,
	dshHomeDirectory,
	legacySettingFromDocument,
	rescueLegacyThreshold
};
