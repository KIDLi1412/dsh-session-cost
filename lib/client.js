/**
 * dsh-session-cost — browser half.
 *
 * Hand-written `__ModuleLoader__` bundle (no build step): registers into the
 * conversation `composer.dock` list slot (the status strip at the BOTTOM of
 * the conversation) and appends the cost/balance segments INTO the built-in
 * stats bar (the only display mode since 0.1.5; the standalone bar was
 * removed):
 *   - the ESTIMATED cost of the current session (本会话费用 ¥X.XXXX), computed
 *     server-side per model from the live session event log and priced in CNY
 *     against the table in ./cost.js;
 *   - the LIVE DeepSeek account balance (余额 ¥Y.YY), queried through the
 *     provider's balance API by the server half.
 *
 * Since DSH 0.1.5 that bar is `StatsPills` — a centered flex row of icon pills
 * tagged `data-composer-stats`, which replaced the single ellipsised
 * `StatsLine` text row — and it renders nothing at all until the session has a
 * step or token activity. The merge therefore attaches to a bar that appears
 * LATE and must match its pill styling (see `startStatsRowObserver`).
 *
 * Data comes from the server half's loopback-only endpoints via same-origin
 * fetch. The cost summary refreshes whenever the client-side `tokenUsage`
 * projection changes (debounced) and every 30 s while mounted; the balance
 * refreshes every 5 minutes and on demand via the ⟳ button. Hovering the
 * merged segment shows the per-model breakdown (model · in/out tokens ·
 * cost) plus the balance split (充值/赠送) and the last-updated time.
 */
window.__ModuleLoader__.load({
	id: "@kidli1412/dsh-session-cost",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		// NOTE: `@deepseek-ai/dsh-client-ui-primitives` is deliberately NOT
		// required here. DSH 0.1.5 stopped shipping it as a standalone host
		// module, and a top-level `require()` of a module the loader cannot
		// resolve throws inside this factory — which aborts the WHOLE client
		// half (no dock entry, no merge node, no panel) rather than
		// degrading one icon. Every glyph this bundle draws is hand-written
		// inline SVG below, so the bundle stays free of optional host modules.

		//#region css
		const css = [
			// Stats-bar merge (appended next to the built-in readings).
			//
			// DSH 0.1.5 replaced the single ellipsised text row (StatsLine)
			// with the centered pill bar (StatsPills): ONE
			// `[data-composer-stats]` `display:flex; justify-content:center;
			// gap:12px` container whose children are the pill anchors. 0.2.1
			// split that row into two composer-dock ENTRIES (`activity`, order
			// 0, and `usage`, order 1) marked with the SINGULAR
			// `data-composer-stat`, so no row element is left to append into and
			// the merge node becomes a direct child of the dock container — see
			// findStatsRow(). Either way it is one more flex item: no left
			// margin (the container's gap owns the spacing) and no part in the
			// pill label's ellipsis clamp.
			//
			// The trigger copies the shipped `.pill` recipe (`1px 8px` padding,
			// 6px gap, the type tier below, hover + `aria-expanded` background;
			// its radius is `--dsw-radius-sm` since 0.2.1, when the fully round
			// 999px + `corner-shape:round` pill went away), and the panel copies
			// `stat-dialog.module.css` (fixed placement, `--dsw-radius-lg`,
			// `--dsw-specific-menu`, 12/18 text, the `minmax(76px,auto)` dt/dd
			// grid) — the built-in pills open exactly that panel, so the three
			// read as one family.
			".sco_updated{color:var(--dsw-alias-state-success-primary);font-size:10px;line-height:14px;margin-right:2px}",
			"@keyframes sco_spin{to{transform:rotate(360deg)}}",
			".sco_anchor{display:none}",
			// Standalone fallback host. While DSH renders no reading at all (a
			// brand-new session, or the second a COLD session takes to load)
			// both built-in pills are null, and the merge node is hosted by the
			// dock anchor itself instead of vanishing with them. The dock
			// container centres its children and owns no other geometry of its
			// own, so this copies that row: no width, cap, margin or side
			// padding, and the same one-pixel-smaller secondary tier.
			".sco_anchor[data-solo=true]{box-sizing:border-box;min-width:0;max-width:100%;justify-content:center;align-items:center;gap:12px;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));display:flex}",
			// The reading's flex item. Its type tier used to be inherited from
			// the bar's own container (`.bOPqQW_root`, secondary − 1px); 0.2.1
			// removed that container, and the dock the node now hangs off sets no
			// type at all, so the tier is stated here (the built-in
			// `.bOPqQW_anchor` states the same pair for its own pill).
			".sco_merge{display:inline-flex;align-items:center;max-width:none;flex:none;vertical-align:baseline;white-space:nowrap;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px))}",
			// `.bOPqQW_pill`: the same 1px/8px padding, 6px gap and `font:inherit`
			// tier, and `--dsw-radius-sm` for the corner — 0.2.1 dropped the
			// fully round 999px + `corner-shape:round` pill when it split the row
			// into the `activity` and `usage` entries, so the built-in pills are
			// softly rounded now and this one has to match.
			".sco_mergeBtn{cursor:pointer;color:var(--dsw-alias-label-tertiary);background:0 0;border:none;border-radius:var(--dsw-radius-sm);align-items:center;gap:6px;box-sizing:border-box;max-width:100%;padding:1px 8px;display:inline-flex;font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap}",
			".sco_mergeBtn svg{width:14px;height:14px;flex:none}",
			".sco_mergeBtn:hover,.sco_mergeBtn[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}",
			".sco_mergeLabel{min-width:0;display:inline-flex;align-items:center;gap:5px}",
			// The built-in pills color their labels with the tertiary tone and
			// only the figures carry secondary; our "费用"/"余额" keys follow the
			// same split instead of dressing the whole segment as a value.
			".sco_mergeKey{color:var(--dsw-alias-label-tertiary)}",
			".sco_mergeSep{color:var(--dsw-alias-separator-primary);margin:0 6px;display:inline-block}",
			".sco_mergeBalance{display:inline-flex;align-items:center}",
			// Same 12/18 tier as the shipped readings: the values are NOT bolded
			// (the built-in pills are regular weight) and only the digits are
			// tabular, so the numbers stay column-aligned without stretching the
			// CJK labels around them. The pill tier itself comes from `.sco_merge`
			// via `font:inherit` (see above — 0.2.1 moved it out of the bar).
			".sco_mergeVal{color:var(--dsw-alias-label-secondary)}",
			".sco_mergeAmount{font-variant-numeric:tabular-nums}",
			".sco_mergeVal[data-warn=true]{color:var(--dsw-alias-state-error-primary)}",
			// Click-open details panel (mirrors the built-in stat dialog).
			".sco_mergePanel{position:fixed;z-index:1100;box-sizing:border-box;background:var(--dsw-specific-menu);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);width:max-content;min-width:min(300px,100vw - 24px);max-width:min(440px,100vw - 24px);backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-secondary);cursor:default;border:0;border-radius:var(--dsw-radius-lg);padding:16px;font-size:12px;line-height:18px;text-align:left;white-space:normal;font-weight:400}",
			".sco_mergePanelTitle{color:var(--dsw-alias-label-primary);justify-content:space-between;gap:16px;margin-bottom:8px;font-weight:500;display:flex}",
			".sco_mergePanelTitleLabel{align-items:center;gap:6px;min-width:0;display:inline-flex}",
			".sco_mergePanelTitleLabel svg{flex:none;width:14px;height:14px}",
			".sco_mergePanelTitleValue{font-variant-numeric:tabular-nums}",
			".sco_mergePanelRule{border-top:.5px solid var(--dsw-alias-border-l2);margin-bottom:10px}",
			".sco_mergePanelDetails{color:var(--dsw-alias-label-tertiary);grid-template-columns:minmax(76px,auto) minmax(0,1fr);gap:6px 16px;margin:0;display:grid}",
			".sco_mergePanelDetails dt,.sco_mergePanelDetails dd{min-width:0;margin:0;font-weight:400}",
			".sco_mergePanelDetails dt{overflow-wrap:anywhere}",
			".sco_mergePanelDetails dd{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;text-align:right}",
			".sco_mergePanelDetails dd[data-warn=true]{color:var(--dsw-alias-state-error-primary)}",
			".sco_mergePanelFoot{border-top:.5px solid var(--dsw-alias-border-l2);margin-top:10px;padding-top:8px;flex-direction:column;align-items:stretch;gap:6px;display:flex}",
			".sco_mergeRefresh{cursor:pointer;color:var(--dsw-alias-label-tertiary);background:0 0;border:none;border-radius:24px;flex:none;justify-content:center;align-items:center;width:20px;height:20px;padding:0;margin-left:auto;display:inline-flex}",
			".sco_mergeRefresh:hover{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover)}",
			".sco_mergeRefresh:disabled{opacity:.45;cursor:default}",
			".sco_mergeRefresh[data-spin=true] svg{animation:sco_spin 0.8s linear infinite}",
			".sco_mergePanelNote{color:var(--dsw-alias-label-caption);margin:8px 0 0;font-size:11px;line-height:16px}",
			// The panel's one setting, on a line of its own UNDER the 更新于/⟳
			// row: label on the left, the field pushed to the same right edge the
			// reading values use, at the panel's 12/18 tier with DSH's own input
			// recipe (bg-base on a border-l2 stroke, rounded 6). The native
			// spinners are hidden — at 68px they would overlap the number — while
			// the field stays a number input, so ↑/↓ still steps it.
			".sco_mergePanelSetting{align-items:center;gap:8px;margin-top:6px;display:flex}",
			".sco_mergePanelSettingLabel{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}",
			".sco_mergeThresholdInput{box-sizing:border-box;width:68px;margin-left:auto;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:1px 6px;font:inherit;font-size:12px;line-height:18px;font-variant-numeric:tabular-nums;text-align:right;appearance:textfield}",
			".sco_mergeThresholdInput::-webkit-outer-spin-button,.sco_mergeThresholdInput::-webkit-inner-spin-button{appearance:none;margin:0}",
			".sco_mergeThresholdInput:focus{border-color:var(--dsw-alias-brand-primary);outline:none}",
			".sco_mergeThresholdUnit{color:var(--dsw-alias-label-tertiary)}",
			// Quota meters copy the shipped ContextMeter recipe (14px ring,
			// r=5.5, stroke 2, dasharray = [C·pct/100, C], rotate -90) so a
			// percentage reads exactly like 上下文已用 in the same dock row.
			".sco_meter{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}",
			".sco_meterTrack{fill:none;stroke:var(--dsw-alias-border-l3);stroke-width:2}",
			".sco_meterFill{fill:none;stroke:var(--dsw-alias-label-tertiary);stroke-width:2;stroke-linecap:round}",
			// A quota reading past its percentage threshold turns the ring and the
			// figure red, the same tone the balance warning uses.
			".sco_meter[data-warn=true]{color:var(--dsw-alias-state-error-primary)}",
			".sco_meter[data-warn=true] .sco_meterFill{stroke:var(--dsw-alias-state-error-primary)}",
			".sco_sourceHead [data-warn=true]{color:var(--dsw-alias-state-error-primary)}",
			// Per-source block inside the details panel.
			".sco_sources{gap:8px;margin-top:10px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l2);display:flex;flex-direction:column}",
			// Provider-grouped panel body: one heading per source, its models and
			// its own account/quota details underneath.
			".sco_panelBody{margin-top:8px;display:flex;flex-direction:column;gap:12px}",
			".sco_provider{display:flex;flex-direction:column;gap:2px}",
			// Spacing and colours follow the built-in 用量 panels: a rule above
			// each provider (except the first), roomy rows, grey labels and
			// primary figures.
			".sco_providerHead{grid-column:1/-1;color:var(--dsw-alias-label-primary);justify-content:space-between;align-items:baseline;gap:12px;border-top:.5px solid var(--dsw-alias-border-l2);margin-top:12px;padding-top:10px;font-weight:600;display:flex}",
			".sco_providerHead:first-child{border-top:0;margin-top:0;padding-top:0}",
			".sco_providerName{min-width:0}",
			".sco_providerTotal{font-variant-numeric:tabular-nums;white-space:nowrap}",
			".sco_providerRows{grid-template-columns:minmax(0,1fr) auto;gap:8px 16px;margin:0;display:grid}",
			".sco_providerRows dt{color:var(--dsw-alias-label-secondary);margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:20px}",
			".sco_providerRows dd{color:var(--dsw-alias-label-secondary);margin:0;font-variant-numeric:tabular-nums;text-align:right;font-size:12px;line-height:20px}",
			".sco_footRow{justify-content:space-between;align-items:center;gap:12px;display:flex}",
			".sco_source{display:flex;flex-direction:column;gap:2px}",
			".sco_sourceHead{color:var(--dsw-alias-label-primary);justify-content:space-between;align-items:center;gap:12px;font-weight:500;display:flex}",
			".sco_sourceWindows{grid-template-columns:minmax(76px,auto) minmax(0,1fr);gap:2px 16px;margin:0;display:grid}",
			".sco_sourceWindows dt{color:var(--dsw-alias-label-tertiary);margin:0;font-weight:400}",
			".sco_sourceWindows dd{color:var(--dsw-alias-label-secondary);margin:0;font-variant-numeric:tabular-nums;text-align:right}",
			".sco_sourceError{color:var(--dsw-alias-state-error-primary)}",
			".sco_panelActions{justify-content:flex-end;margin-top:8px;display:flex}",
			".sco_linkBtn{cursor:pointer;color:var(--dsw-alias-brand-primary);background:0 0;border:0;padding:2px 4px;font:inherit;border-radius:4px}",
			".sco_linkBtn:hover{background:var(--dsw-alias-interactive-bg-hover)}",
			// Settings section page (the shell supplies the 24px padding + scroll).
			".sco_settings{color:var(--dsw-alias-label-secondary);flex-direction:column;gap:10px;font-size:12px;line-height:18px;display:flex}",
			".sco_settingsIntro{color:var(--dsw-alias-label-tertiary)}",
			".sco_srcCard{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px}",
			".sco_srcHead{align-items:center;gap:8px;display:flex}",
			".sco_srcName{color:var(--dsw-alias-label-primary);flex:1;min-width:0;font-weight:500}",
			".sco_iconBtn{cursor:pointer;color:var(--dsw-alias-label-tertiary);background:0 0;border:0;border-radius:4px;min-width:20px;padding:0 4px;font:inherit;line-height:20px}",
			".sco_iconBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}",
			".sco_iconBtn[disabled]{cursor:default;opacity:.4}",
			".sco_field{grid-template-columns:minmax(96px,auto) minmax(0,1fr);align-items:center;gap:4px 10px;display:grid}",
			".sco_input{box-sizing:border-box;width:100%;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:1px 6px;font:inherit;font-size:12px;line-height:18px}",
			".sco_input:focus{border-color:var(--dsw-alias-brand-primary);outline:none}",
			".sco_hint{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}",
			".sco_priceGroup{color:var(--dsw-alias-label-primary);margin:10px 0 4px;font-size:12px;font-weight:600}",
			".sco_tabs{border-bottom:.5px solid var(--dsw-alias-border-l2);gap:18px;margin-bottom:12px;display:flex}",
			".sco_tab{color:var(--dsw-alias-label-secondary);background:0 0;border:0;border-bottom:2px solid transparent;margin-bottom:-1px;padding:4px 0;font:inherit;font-size:13px;cursor:pointer}",
			".sco_tab[data-active=true]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary)}",
			".sco_priceRow{grid-template-columns:minmax(140px,1fr) repeat(4,84px);align-items:center;gap:6px;display:grid}",
			".sco_priceHead{color:var(--dsw-alias-label-tertiary);font-size:11px}",
			".sco_priceName{color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}",
			".sco_priceInput{box-sizing:border-box;width:100%;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:1px 6px;font:inherit;font-size:12px;line-height:18px;text-align:right;font-variant-numeric:tabular-nums}",
			".sco_addRow{align-items:center;gap:8px;display:flex}",
			".sco_select{box-sizing:border-box;width:auto;min-width:140px;max-width:100%;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:1px 6px;font:inherit;font-size:12px;line-height:18px}",
			// Fallback editor overlay (used when the host exposes no way to open
			// its Settings panel on our section).
			".sco_overlay{position:fixed;z-index:1200;inset:0;background:rgba(0,0,0,.28);align-items:center;justify-content:center;display:flex;padding:24px}",
			".sco_overlayCard{box-sizing:border-box;width:min(620px,100%);max-height:min(76vh,720px);overflow:auto;background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);border-radius:var(--dsw-radius-lg);box-shadow:var(--dsw-elevation-prominent);padding:16px}",
			".sco_overlayHead{align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;display:flex}",
			".sco_overlayTitle{color:var(--dsw-alias-label-primary);font-weight:500}"
		].join("");
		const tagId = "@kidli1412/dsh-session-cost/SessionCost.module.css";
		if (typeof document !== "undefined") {
			// The tag is reused across module rebuilds, so its CONTENT is
			// reconciled, not just its presence: an HMR-reloaded bundle would
			// otherwise keep serving the previous version's stylesheet until the
			// page was reloaded (and a new rule would silently not exist).
			let tag = document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]");
			if (tag === null) {
				tag = document.createElement("style");
				tag.dataset.plugin = "@kidli1412/dsh-session-cost";
				tag.dataset.pluginCss = tagId;
				document.head.appendChild(tag);
			}
			if (tag.textContent !== css) tag.textContent = css;
		}
		const S = {
			updated: "sco_updated",
			anchor: "sco_anchor",
			merge: "sco_merge",
			mergeSep: "sco_mergeSep",
			mergeBalance: "sco_mergeBalance",
			mergeVal: "sco_mergeVal",
			mergeAmount: "sco_mergeAmount",
			mergeBtn: "sco_mergeBtn",
			mergeLabel: "sco_mergeLabel",
			mergeKey: "sco_mergeKey",
			mergePanel: "sco_mergePanel",
			mergePanelTitle: "sco_mergePanelTitle",
			mergePanelTitleLabel: "sco_mergePanelTitleLabel",
			mergePanelTitleValue: "sco_mergePanelTitleValue",
			mergePanelRule: "sco_mergePanelRule",
			mergePanelDetails: "sco_mergePanelDetails",
			mergePanelFoot: "sco_mergePanelFoot",
			mergePanelNote: "sco_mergePanelNote",
			mergeRefresh: "sco_mergeRefresh",
			mergePanelSetting: "sco_mergePanelSetting",
			mergePanelSettingLabel: "sco_mergePanelSettingLabel",
			mergeThresholdInput: "sco_mergeThresholdInput",
			mergeThresholdUnit: "sco_mergeThresholdUnit",
			meter: "sco_meter",
			meterTrack: "sco_meterTrack",
			meterFill: "sco_meterFill",
			sources: "sco_sources",
			panelBody: "sco_panelBody",
			provider: "sco_provider",
			providerHead: "sco_providerHead",
			providerName: "sco_providerName",
			providerTotal: "sco_providerTotal",
			providerRows: "sco_providerRows",
			footRow: "sco_footRow",
			source: "sco_source",
			sourceHead: "sco_sourceHead",
			sourceWindows: "sco_sourceWindows",
			sourceError: "sco_sourceError",
			panelActions: "sco_panelActions",
			linkBtn: "sco_linkBtn",
			settings: "sco_settings",
			settingsIntro: "sco_settingsIntro",
			srcCard: "sco_srcCard",
			srcHead: "sco_srcHead",
			srcName: "sco_srcName",
			iconBtn: "sco_iconBtn",
			field: "sco_field",
			input: "sco_input",
			hint: "sco_hint",
			tabs: "sco_tabs",
			tab: "sco_tab",
			priceGroup: "sco_priceGroup",
			priceRow: "sco_priceRow",
			priceHead: "sco_priceHead",
			priceName: "sco_priceName",
			priceInput: "sco_priceInput",
			addRow: "sco_addRow",
			select: "sco_select",
			overlay: "sco_overlay",
			overlayCard: "sco_overlayCard",
			overlayHead: "sco_overlayHead",
			overlayTitle: "sco_overlayTitle"
		};
		//#endregion

		//#region locale
		/** Locale namespace and dictionaries. */
		const NS = "sessionCost";
		const zh = {
			cost: "费用",
			balance: "余额",
			refresh: "刷新",
			refreshing: "刷新中…",
			updated: "已更新 {time}",
			unavailable: "暂不可用",
			noCredential: "未配置 {ref}",
			tooltipCost: "本会话费用估算",
			tooltipBalance: "账户余额",
			tooltipInput: "输入",
			tooltipOutput: "输出",
			tooltipTokens: "tokens",
			tooltipToppedUp: "充值余额",
			tooltipGranted: "赠送余额",
			tooltipUpdated: "更新于 {time}",
			tooltipPeak: "高峰",
			tooltipOffpeak: "空闲",
			tooltipV4: "V4 价",
			tooltipLegacy: "旧价",
			tooltipPricingNote: "费用为估算值：token 用量来自会话日志，单价取自官方定价页。2026-09-10 起（V4.1-Flash，官方 id deepseek-flash）：输入 ¥1/¥2、缓存命中 ¥0.02/¥0.04、输出 ¥4/¥8 每百万 tokens（空闲/高峰）；高峰 = 北京时间工作日 9:00–12:00、14:00–18:00（2 倍价），2026-08-23 起周末全天空闲价。顶部「费用」是所有来源折算到所选货币后的合计；带 ≈ 的行是网关公开价目表的列单价估算，不是订阅账单；目录拿不到时显示未计价，可用插件配置 pricing 覆盖。",
			tooltipNoModels: "暂无 token 用量",
			unpriced: "未计价",
			currencySymbol: "¥",
			settingsThreshold: "低余额阈值",
			settingsThresholdHint: "余额低于该值时显示为红色，否则为黑色。",
			settingsThresholdUnit: "元",
			settingsNav: "会话费用",
			settingsTitle: "API 余额与费用",
			settingsIntro: "勾选要显示的来源，用 ↑ ↓ 调整顺序；取消勾选只隐藏，配置不丢。",
			settingsEmpty: "还没有来源",
			settingsAdd: "添加来源",
			settingsRemove: "移除",
			settingsUp: "上移",
			settingsDown: "下移",
			settingsLabel: "显示名称",
			settingsApiKeyEnv: "凭据引用",
			settingsBaseURL: "接口地址",
			settingsLimits: "窗口上限（美元，仅用于折算）",
			settingsDisplay: "额度显示",
			displayPercent: "百分比",
			displayCost: "金额",
			settingsWindow: "显示窗口",
			windowWorst: "最紧",
			windowRolling: "5 小时",
			windowWeekly: "本周",
			windowMonthly: "本月",
			settingsWarnPercent: "告警阈值",
			settingsCurrency: "费用货币",
			currencyCny: "人民币 (¥)",
			currencyUsd: "美元 ($)",
			settingsRate: "回退汇率（1 USD = ? CNY）",
			settingsRateHint: "优先自动拉取实时汇率，拉不到时用这里的值。",
			tabSources: "来源与余额",
			tabPrices: "模型价格",
			priceGroupDeepseek: "DeepSeek（人民币 / 百万 tokens）",
			priceGroupGo: "OpenCode GO（美元 / 百万 tokens，来自网关目录）",
			settingsPrices: "模型价格（人民币 / 百万 tokens）",
			priceHint: "留空或与默认一致即恢复官方价，保存后立即生效。订阅制模型（OpenCode GO）按网关目录价折算并标 ≈，这里改的是人民币单价。",
			priceInput: "输入",
			priceCacheRead: "缓存读",
			priceCacheWrite: "缓存写",
			priceOutput: "输出",
			settingsOpen: "设置",
			quotaRolling: "5 小时",
			quotaWeekly: "本周",
			quotaMonthly: "本月",
			quotaResets: "重置于 {time}",
			quotaUsed: "已用 {percent}%",
			quotaReading: "读取中…"
		};
		const en = {
			cost: "Cost",
			balance: "Balance",
			refresh: "Refresh",
			refreshing: "Refreshing…",
			updated: "Updated {time}",
			unavailable: "Unavailable",
			noCredential: "{ref} not configured",
			tooltipCost: "Estimated cost of this session",
			tooltipBalance: "Account balance",
			tooltipInput: "Input",
			tooltipOutput: "Output",
			tooltipTokens: "tokens",
			tooltipToppedUp: "Topped up",
			tooltipGranted: "Granted",
			tooltipUpdated: "Updated at {time}",
			tooltipPeak: "Peak",
			tooltipOffpeak: "Off-peak",
			tooltipV4: "V4-era",
			tooltipLegacy: "Legacy",
			tooltipPricingNote: "Cost is an estimate: token usage comes from the session log and rates from the official pricing page (from 2026-09-10, V4.1-Flash / id deepseek-flash: input ¥1/¥2, cache hit ¥0.02/¥0.04, output ¥4/¥8 per million tokens, off-peak/peak; peak = Beijing workdays 9:00–12:00 and 14:00–18:00, 2x; weekends off-peak since 2026-08-23). The total converts every source into the chosen currency; rows marked ≈ are list-price estimates from the gateway catalog, not a subscription bill, and an unpriced model can be overridden through the pricing config.",
			tooltipNoModels: "No token usage yet",
			unpriced: "unpriced",
			currencySymbol: "¥",
			settingsThreshold: "Low balance threshold",
			settingsThresholdHint: "Balance below this amount renders red; otherwise black.",
			settingsThresholdUnit: "CNY",
			settingsNav: "Session cost",
			settingsTitle: "API balances & cost",
			settingsIntro: "Tick the sources to show, reorder with ↑ ↓; unticking only hides, settings are kept.",
			settingsEmpty: "No sources yet",
			settingsAdd: "Add source",
			settingsRemove: "Remove",
			settingsUp: "Move up",
			settingsDown: "Move down",
			settingsLabel: "Display name",
			settingsApiKeyEnv: "Credential ref",
			settingsBaseURL: "Base URL",
			settingsLimits: "Window caps (USD, display only)",
			settingsDisplay: "Quota figure",
			displayPercent: "Percentage",
			displayCost: "Amount",
			settingsWindow: "Window",
			windowWorst: "Worst",
			windowRolling: "5 hours",
			windowWeekly: "This week",
			windowMonthly: "This month",
			settingsWarnPercent: "Warn at",
			settingsCurrency: "Cost currency",
			currencyCny: "CNY (¥)",
			currencyUsd: "USD ($)",
			settingsRate: "Fallback rate (1 USD = ? CNY)",
			settingsRateHint: "A live rate is fetched first; this value is the fallback.",
			tabSources: "Sources & balances",
			tabPrices: "Model prices",
			priceGroupDeepseek: "DeepSeek (CNY per million tokens)",
			priceGroupGo: "OpenCode GO (USD per million tokens, from the gateway catalog)",
			settingsPrices: "Model prices (CNY per million tokens)",
			priceHint: "Clear a field (or keep the default) to restore the official rate; saves apply immediately. Subscription models (OpenCode GO) use the gateway catalog price and are marked ≈; the rates here are CNY.",
			priceInput: "Input",
			priceCacheRead: "Cache read",
			priceCacheWrite: "Cache write",
			priceOutput: "Output",
			settingsOpen: "Settings",
			quotaRolling: "5 hours",
			quotaWeekly: "This week",
			quotaMonthly: "This month",
			quotaResets: "Resets {time}",
			quotaUsed: "{percent}% used",
			quotaReading: "Reading…"
		};
		//#endregion

		//#region helpers
		/** Group thousands. */
		function fmt(n) {
			return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
		}

		/** CNY amount: up to 4 decimals for tiny costs, 2 for balances. */
		function fmtCny(value, maxDecimals) {
			if (value === null || value === void 0 || !Number.isFinite(Number(value))) return "—";
			const n = Number(value);
			const decimals = maxDecimals === 4 && n < 1 ? 4 : 2;
			return n.toFixed(decimals).replace(/\.?0+$/, (m) => (m.startsWith(".") ? "" : m));
		}

		/** Coerce an amount (number or numeric string) to a number, or null. */
		function numOrNull(value) {
			if (value === null || value === void 0) return null;
			const n = Number(value);
			return Number.isFinite(n) ? n : null;
		}

		/** Per-request staleness guard: only the most recent start may `isCurrent()`. */
		function createLoader() {
			let current = 0;
			return {
				start: () => ++current,
				isCurrent: (id) => id === current
			};
		}

		/**
		 * The per-period cost split for one model, as a trailing
		 * `· 高峰 ¥x · 空闲 ¥y` suffix. Only rendered when a session actually
		 * spans more than one rate regime — the current 峰谷 pair, or an earlier
		 * price era (V4 价 / 旧价) that a long session reaches back into — so it
		 * stays out of the way in the common case.
		 * @param dict - localized dictionary.
		 * @param row - one per-model summary row.
		 * @returns the suffix, or an empty string when the row billed one period.
		 */
		function billingSplitSuffix(dict, row) {
			const parts = [];
			if (row.peakCost > 0) parts.push(`${dict("tooltipPeak")} ${dict("currencySymbol")}${fmtCny(row.peakCost, 4)}`);
			if (row.offpeakCost > 0) parts.push(`${dict("tooltipOffpeak")} ${dict("currencySymbol")}${fmtCny(row.offpeakCost, 4)}`);
			if (row.v4Cost > 0) parts.push(`${dict("tooltipV4")} ${dict("currencySymbol")}${fmtCny(row.v4Cost, 4)}`);
			if (row.legacyCost > 0) parts.push(`${dict("tooltipLegacy")} ${dict("currencySymbol")}${fmtCny(row.legacyCost, 4)}`);
			return parts.length > 1 ? ` · ${parts.join(" · ")}` : "";
		}

		async function fetchJson(path) {
			const response = await fetch(path, { headers: { accept: "application/json" } });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const payload = await response.json();
			if (payload === null || typeof payload !== "object") throw new Error("unexpected response");
			return payload;
		}
		//#endregion

		//#region config store (config-form backed)
		/**
		 * Low-balance-threshold preference, persisted as this plugin's profile
		 * CONFIG — DSH 0.2.0 derives the form from the Host's exported `Config`
		 * schema and keys it by the profile entry id, so the value lands in the
		 * profile patch next to every other plugin preference (before 0.2.0 it
		 * was a plugin-owned `settings.yaml` section; the Host rescues that
		 * value once on upgrade). The merge component reads the store through
		 * useSyncExternalStore and its panel's threshold field writes it back;
		 * while the form is loading or unavailable the store falls back to the
		 * default (10 CNY), so the UI never blocks on the settings transport.
		 * `lowBalanceThreshold` (CNY, default 10) colors the balance red when it
		 * drops below.
		 */
		const LEGACY_CONFIG_KEY = "dsh-session-cost:config";
		const DEFAULT_LOW_BALANCE_CNY = 10;
		/** Display caps used when a source carries none (mirrors the host defaults). */
		const DEFAULT_WINDOW_LIMITS = { rolling: 12, weekly: 30, monthly: 60 };
		const CONFIG_DEFAULTS = {
			lowBalanceThreshold: DEFAULT_LOW_BALANCE_CNY,
			balanceSources: [],
			displayCurrency: "CNY",
			usdCnyRate: 7.1,
			pricing: {},
			catalogPricing: {}
		};
		/** Positive finite number or the fallback. */
		function positiveOr(value, fallback) {
			const n = Number(value);
			return Number.isFinite(n) && n > 0 ? n : fallback;
		}
		/** Fill a source's display caps, per window. */
		function normalizeWindowLimits(raw) {
			const source = raw !== null && typeof raw === "object" ? raw : {};
			return {
				rolling: positiveOr(source.rolling, DEFAULT_WINDOW_LIMITS.rolling),
				weekly: positiveOr(source.weekly, DEFAULT_WINDOW_LIMITS.weekly),
				monthly: positiveOr(source.monthly, DEFAULT_WINDOW_LIMITS.monthly)
			};
		}
		/**
		 * Client-side view of the source list: the editor needs a stable shape
		 * (ids, order, enabled flags, per-source fields) and the panel needs the
		 * display mode. The host normalizes the same list for reading; this copy
		 * only ever drives UI, so it tolerates anything.
		 */
		function normalizeClientSources(value) {
			if (!Array.isArray(value)) return [];
			const out = [];
			for (const entry of value) {
				if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
				if (typeof entry.provider !== "string" || entry.provider === "") continue;
				out.push({
					id: typeof entry.id === "string" && entry.id !== "" ? entry.id : entry.provider,
					provider: entry.provider,
					enabled: entry.enabled !== false,
					label: typeof entry.label === "string" ? entry.label : "",
					apiKeyEnv: typeof entry.apiKeyEnv === "string" ? entry.apiKeyEnv : "",
					baseURL: typeof entry.baseURL === "string" ? entry.baseURL : "",
					display: entry.display === "cost" ? "cost" : "percent",
					window: ["rolling", "weekly", "monthly"].includes(entry.window) ? entry.window : "worst",
					threshold: Number.isFinite(Number(entry.threshold)) && Number(entry.threshold) >= 0 ? Math.min(100, Number(entry.threshold)) : 80,
					windowLimits: normalizeWindowLimits(entry.windowLimits)
				});
			}
			return out;
		}
		/** Coerce a config threshold to a sane number (>= 0, finite), else the default. */
		function sanitizeThreshold(value) {
			const n = Number(value);
			return Number.isFinite(n) && n >= 0 ? n : DEFAULT_LOW_BALANCE_CNY;
		}
		/**
		 * Reactive adapter over one config form (`ctx.configForms.get(entryId)`):
		 * a useSyncExternalStore-compatible store whose snapshot is
		 * `{ status, lowBalanceThreshold }` derived from the form.
		 * `set(patch)` writes the touched fields through `form.set(field, value)`
		 * (async; the form fences revisions and reloads on failure), and the
		 * snapshot only changes after the Host confirms. `dispose()` removes
		 * the subscription.
		 */
		function createConfigStore(scope) {
			const listeners = [];
			let snapshot = { status: "loading", ...CONFIG_DEFAULTS };
			const compute = () => {
				const s = scope.getSnapshot();
				if (s === void 0 || s === null || s.status !== "ready" || s.value === void 0 || s.value === null) {
					return { status: s === void 0 || s === null ? "unavailable" : s.status, ...CONFIG_DEFAULTS };
				}
				const v = s.value;
				return {
					status: s.status,
					lowBalanceThreshold: sanitizeThreshold(v.lowBalanceThreshold),
					balanceSources: normalizeClientSources(v.balanceSources),
					displayCurrency: v.displayCurrency === "USD" ? "USD" : "CNY",
					usdCnyRate: positiveOr(v.usdCnyRate, 7.1),
					pricing: v.pricing !== null && typeof v.pricing === "object" && !Array.isArray(v.pricing) ? v.pricing : {}
					,
					catalogPricing: v.catalogPricing !== null && typeof v.catalogPricing === "object" && !Array.isArray(v.catalogPricing) ? v.catalogPricing : {}
				};
			};
			const notify = () => {
				snapshot = compute();
				for (const listener of listeners.slice()) {
					try { listener(); } catch { /* contained: never break the fan-out */ }
				}
			};
			const unsubscribe = scope.subscribe(notify);
			snapshot = compute();
			return {
				getSnapshot: () => snapshot,
				subscribe: (listener) => {
					listeners.push(listener);
					return () => {
						const index = listeners.indexOf(listener);
						if (index !== -1) listeners.splice(index, 1);
					};
				},
				set: async (patch) => {
					if (Object.hasOwn(patch, "lowBalanceThreshold")) {
						await scope.set("lowBalanceThreshold", sanitizeThreshold(patch.lowBalanceThreshold));
					}
					if (Object.hasOwn(patch, "balanceSources")) {
						const value = normalizeClientSources(patch.balanceSources);
						// The source list is a structured value, not a scalar: prefer
						// the documented atomic namespace mutation (`mutate` with an
						// explicit path op) and fall back to a plain field write.
						// A rejected write used to be swallowed, which left the pill on
						// the old order forever while the editor kept its draft.
						let accepted = false;
						if (typeof scope.mutate === "function") {
							try {
								accepted = (await scope.mutate([{ op: "set", path: ["balanceSources"], value }])) !== false;
							} catch {
								accepted = false;
							}
						}
						if (!accepted) accepted = (await scope.set("balanceSources", value)) !== false;
						if (!accepted) {
							// eslint-disable-next-line no-console
							console.warn("[dsh-session-cost] the host rejected the balanceSources write");
						}
						return accepted;
					}
					if (Object.hasOwn(patch, "displayCurrency")) {
						await scope.set("displayCurrency", patch.displayCurrency === "USD" ? "USD" : "CNY");
					}
					if (Object.hasOwn(patch, "usdCnyRate")) {
						await scope.set("usdCnyRate", positiveOr(patch.usdCnyRate, 7.1));
					}
					if (Object.hasOwn(patch, "pricing")) {
						// Same structured-value path as the source list.
						const value = patch.pricing !== null && typeof patch.pricing === "object" ? patch.pricing : {};
						let accepted = false;
						if (typeof scope.mutate === "function") {
							try {
								accepted = (await scope.mutate([{ op: "set", path: ["pricing"], value }])) !== false;
							} catch {
								accepted = false;
							}
						}
						if (!accepted) accepted = (await scope.set("pricing", value)) !== false;
						if (!accepted) console.warn("[dsh-session-cost] the host rejected the pricing write");
					}
					if (Object.hasOwn(patch, "catalogPricing")) {
						const value = patch.catalogPricing !== null && typeof patch.catalogPricing === "object" ? patch.catalogPricing : {};
						let accepted = false;
						if (typeof scope.mutate === "function") {
							try {
								accepted = (await scope.mutate([{ op: "set", path: ["catalogPricing"], value }])) !== false;
							} catch {
								accepted = false;
							}
						}
						if (!accepted) accepted = (await scope.set("catalogPricing", value)) !== false;
						if (!accepted) console.warn("[dsh-session-cost] the host rejected the catalogPricing write");
					}
				},
				dispose: () => unsubscribe()
			};
		}
		/**
		 * One-time migration from the legacy localStorage key: once the form
		 * is ready, any non-default value is written through it, then the key
		 * is removed — the plugin config becomes the single source of truth for
		 * existing users too. The legacy `displayMode` field is ignored (the
		 * standalone bar no longer exists); only the threshold is carried over.
		 */
		function migrateLegacyConfig(scope) {
			let finished = false;
			const run = () => {
				if (finished) return;
				const s = scope.getSnapshot();
				if (s === void 0 || s === null || s.status !== "ready") return;
				finished = true;
				let legacy = null;
				try {
					if (typeof localStorage === "undefined") return;
					const raw = localStorage.getItem(LEGACY_CONFIG_KEY);
					if (raw === null) return;
					const parsed = JSON.parse(raw);
					if (parsed !== null && typeof parsed === "object") legacy = parsed;
				} catch { return; }
				if (legacy === null) return;
				const writes = [];
				const threshold = Number(legacy.lowBalanceThreshold);
				if (Number.isFinite(threshold) && threshold >= 0 && threshold !== DEFAULT_LOW_BALANCE_CNY) {
					writes.push(scope.set("lowBalanceThreshold", threshold));
				}
				const cleanup = () => {
					try { localStorage.removeItem(LEGACY_CONFIG_KEY); } catch { /* storage unavailable: ignore */ }
				};
				if (writes.length === 0) { cleanup(); return; }
				Promise.all(writes).then(cleanup, cleanup);
			};
			run();
			if (!finished) {
				const unsubscribe = scope.subscribe(() => {
					run();
					if (finished) unsubscribe();
				});
			}
		}
		/** Module-level store, created in apply() once the settings scope is bound. */
		let configStore = null;
		//#endregion

		//#region stats-bar merge helpers
		/**
		 * Attribute the built-in stats bar carried from DSH 0.1.5 (`StatsPills`,
		 * which replaced the `StatsLine` block) up to 0.2.0. It was the primary
		 * handle: the row is a flex container of icon pills, the text marker
		 * below is only a fallback for assemblies without the attribute.
		 */
		const STATS_ROW_ATTR = "data-composer-stats";
		/**
		 * Attribute each built-in reading carries from DSH 0.2.1 on, which split
		 * the single `StatsPills` row into TWO composer-dock entries —
		 * `activity` (order 0) and `usage` (order 1), both from
		 * `dsh-client-ui-chat` — and renamed the marker to the SINGULAR
		 * `data-composer-stat`. A reading is
		 * `<span class="bOPqQW_anchor" data-composer-stat="activity">`
		 * wrapping `<button class="bOPqQW_pill">`, i.e. a SIBLING of our own
		 * hidden dock anchor: no row element is left to append into.
		 */
		const STATS_PILL_ATTR = "data-composer-stat";
		/**
		 * Fallback text marker for the built-in stats row: the counts segment
		 * is `N 轮 · M 步` (StatsLine, ≤ 0.1.4) or `N 轮 61 步` / `N turns 61
		 * steps` (StatsPills, ≥ 0.1.5, separator dropped), with `轮`/`步`
		 * localized. Matched anywhere in the row's text, never anchored, so a
		 * leading icon or a changed separator cannot break detection.
		 */
		const STATS_ROW_TEXT = /\d+\s*(?:轮|turns?)\s*·?\s*\d+\s*(?:步|steps?)/;

		/**
		 * Locate the element the merge node belongs in, among the dock
		 * container's children. The container is the element that holds the
		 * built-in readings and our hidden anchor (they are sibling dock
		 * entries).
		 *
		 * Three shapes are recognized:
		 *  - 0.1.5–0.2.0: ONE pill container carrying `data-composer-stats`;
		 *    returned as-is, and the merge is appended inside it;
		 *  - 0.2.1+: no row element at all — `activity` and `usage` are separate
		 *    dock entries carrying the singular `data-composer-stat`, so the row
		 *    the third reading lines up in is the container ITSELF, which is
		 *    what gets returned. Returning the pill's anchor here instead (what
		 *    the counts-text fallback used to do) buries the reading inside the
		 *    activity pill, one gap short of the row it belongs to;
		 *  - ≤ 0.1.4: a single text row, located by its counts text.
		 *
		 * The attribute probes run BEFORE the text probe deliberately: the
		 * `activity` entry still reads `N 轮 M 步`, which is exactly what the
		 * text fallback matches. Hashed CSS class names are deliberately not
		 * relied upon.
		 */
		function findStatsRow(container) {
			if (container === null || container === void 0 || container.nodeType !== 1) return null;
			for (const child of container.children) {
				if (child.nodeType !== 1) continue;
				if (child.hasAttribute("data-session-cost-anchor")) continue;
				if (child.hasAttribute(STATS_ROW_ATTR) || child.querySelector("[" + STATS_ROW_ATTR + "]") !== null) return child;
			}
			if (container.querySelector("[" + STATS_PILL_ATTR + "]") !== null) return container;
			for (const child of container.children) {
				if (child.nodeType !== 1) continue;
				if (child.hasAttribute("data-session-cost-anchor")) continue;
				if (STATS_ROW_TEXT.test(child.textContent ?? "")) return child;
			}
			return null;
		}

		//#region svg glyphs
		const SVG_NS = "http://www.w3.org/2000/svg";

		/**
		 * Build one inline SVG element. Every glyph this bundle draws is
		 * hand-written here (the cost pill's wallet, the refresh arrow, the
		 * panel head icon): the shipped icon module is not part of the client
		 * module graph at 0.1.5, and requiring it would throw inside the factory
		 * and take the whole client half down.
		 * @param props - svg attributes; `children` lists `[tag, attributes]` pairs.
		 */
		function svgEl(props) {
			const svg = document.createElementNS(SVG_NS, "svg");
			svg.setAttribute("viewBox", "0 0 16 16");
			svg.setAttribute("aria-hidden", "true");
			for (const [name, value] of Object.entries(props ?? {})) {
				if (name === "children" || value === void 0 || value === null) continue;
				svg.setAttribute(name, String(value));
			}
			for (const [tag, attrs] of props?.children ?? []) {
				const child = document.createElementNS(SVG_NS, tag);
				for (const [name, value] of Object.entries(attrs)) child.setAttribute(name, String(value));
				svg.appendChild(child);
			}
			return svg;
		}

		/** Two stacked chevrons at 14/10 px — the `<detail>` disclosure zoom spec. */
		const ZOOM_ICON_PATH = {
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.2",
			"stroke-linecap": "round",
			d: "M2.2 6.1h11.6M4 10.1h8M5.8 14h4.4"
		};

		/**
		 * The session-cost pill glyph: a wallet. Deliberately NOT a ¥ badge —
		 * the label already reads 费用 ¥x, so a currency-symbol icon both
		 * duplicates the unit and says nothing about what is being counted.
		 * A wallet reads as "what this costs / what is left", carries no
		 * currency symbol of its own, and holds its weight at the pill's 14 px
		 * next to the built-in gauge/database glyphs.
		 */
		function costIconSvg() {
			return svgEl({
				width: "14",
				height: "14",
				children: [
					["rect", {
						x: "2", y: "3.5", width: "12", height: "9.5", rx: "2.2",
						fill: "none", stroke: "currentColor", "stroke-width": "1.2"
					}],
					["path", { fill: "none", stroke: "currentColor", "stroke-width": "1.2", d: "M2 7h12" }],
					["circle", { cx: "11.6", cy: "9.9", r: "0.95", fill: "currentColor" }]
				]
			});
		}

		/** Create a small inline SVG refresh icon. */
		function refreshIconSvg() {
			return svgEl({
				width: "10",
				height: "10",
				children: [["path", {
					fill: "currentColor",
					d: "M13.65 2.35a.75.75 0 0 0-1.06 0L11.28 3.66A6.5 6.5 0 1 0 14.5 8h-1.5a5 5 0 1 1-1.47-3.54l-1.22 1.22a.75.75 0 0 0 .53 1.28h3a.75.75 0 0 0 .75-.75v-3a.75.75 0 0 0-1.94-.86Z"
				}]]
			});
		}

		/** The panel's title glyph: the same wallet at title scale. */
		function panelTitleIconSvg() {
			return costIconSvg();
		}
		//#endregion

		/** Observer options: childList + text + the whole subtree (see below). */
		const STATS_OBSERVE = { childList: true, characterData: true, subtree: true };
		/** How often the watchdog checks that the merge is still where it belongs. */
		const MERGE_WATCHDOG_MS = 1000;

		/**
		 * Keep the cost/balance merge attached to the built-in stats bar for as
		 * long as the dock anchor is mounted.
		 *
		 * The bar is React-owned, so any of its re-renders can wipe the nodes we
		 * appended; a MutationObserver re-appends after every external mutation.
		 * Three timing facts make the wiring delicate:
		 *
		 * 1. The bar APPEARS LATE. Since DSH 0.1.5 `StatsPills` returns `null`
		 *    until the session has a step or token activity, so the anchor's
		 *    parent already exists while the bar does not. Observing only that
		 *    parent's own `childList` never fires when the bar finally mounts
		 *    (the parent itself is untouched), which silently loses the merge —
		 *    the observer therefore watches the whole subtree.
		 * 2. The DATA also arrives late: on a freshly started host the first
		 *    summary/balance responses are still in flight while the component
		 *    mounts. The observer must therefore be installed UNCONDITIONALLY —
		 *    bailing out when there is nothing to draw yet (an earlier version
		 *    did exactly that) leaves nobody watching for the bar, and the merge
		 *    only ever appeared after a page reload had already warmed the data.
		 *    `sync()` simply renders nothing until the first payload lands.
		 * 3. The whole COMPOSER is torn down on a session switch. Opening a
		 *    session with no warm client cache takes about a second, and for
		 *    that second the anchor sits inside a DETACHED subtree — so a
		 *    mutation callback legitimately runs while `container()` is not
		 *    connected. Re-observing only a connected host is what made the
		 *    reading disappear for good on such a switch (the observer stayed
		 *    disconnected for the rest of the component's life, and only a page
		 *    reload — a fresh mount with a fresh observer — brought the pill
		 *    back). Re-observation is therefore UNCONDITIONAL, and a watchdog
		 *    repairs a merge that should be on screen but is not.
		 *
		 * The merge also survives a session in which DSH renders NO bar at all
		 * (brand new, or still loading): the node is then hosted by the anchor
		 * itself (`data-solo`, styled with the bar's own metrics) and moves into
		 * the bar as soon as it appears. Without that fallback the reading
		 * vanished together with the bar it used to live in.
		 *
		 * `writeMerge` returns the node to append (or null while there is
		 * nothing to show); it is re-invoked on every sync so the latest
		 * cost/balance state and the current dictionary are always what lands
		 * in the DOM.
		 *
		 * @param anchor - the hidden dock anchor whose sibling is the stats bar.
		 * @param writeMerge - builds the merge node for the current state.
		 * @returns `{ sync, dispose }` — `sync` re-applies the current state
		 *   (the owner calls it whenever its data changes), `dispose` removes
		 *   the observer, the watchdog and the merge node.
		 * @internal
		 */
		function startStatsRowObserver(anchor, writeMerge) {
			if (anchor === null || anchor === void 0 || anchor.nodeType !== 1) {
				return { sync: () => {}, dispose: () => {} };
			}
			/** The built-in stats bar the merge is currently attached to. */
			let row = null;
			let observer = null;
			/** The element the observer is currently attached to. */
			let observed = null;
			let timer = null;
			/** Whether the last sync actually put a merge node in the DOM. */
			let rendered = false;
			const container = () => anchor.parentElement;
			const hostOf = () => (row !== null ? row : anchor);

			/** Drop the merge node a host carries, with its panel and listeners. */
			const drop = (host) => {
				if (host === null || host === void 0 || host.nodeType !== 1) return;
				const node = host.querySelector("[data-session-cost-merge]");
				if (node === null) return;
				disposeMergeNode(node);
				node.remove();
			};

			/**
			 * Build (or reconcile) the merge node inside `host`. An identical
			 * shape is patched in place so the mounted listeners — and an open
			 * panel — survive a data update; the candidate node is then
			 * discarded, its portaled panel included.
			 */
			const place = (host) => {
				const previous = host.querySelector("[data-session-cost-merge]");
				const node = writeMerge();
				rendered = node !== null;
				if (node === null) {
					if (previous !== null) {
						disposeMergeNode(previous);
						previous.remove();
					}
					return;
				}
				if (previous !== null && sameMergeShape(previous, node)) {
					updateMergeNode(previous, node);
					disposeMergeNode(node);
					placeOpenPanel(previous);
					return;
				}
				if (previous !== null) {
					disposeMergeNode(previous);
					previous.remove();
				}
				host.appendChild(node);
				placeOpenPanel(node);
			};

			/** Bring the merge in line with the current DOM and data. */
			const runSync = () => {
				row = findStatsRow(container());
				if (row === null) {
					// No bar (yet): host the node in the anchor itself so the
					// reading does not disappear with the bar.
					anchor.setAttribute("data-solo", "true");
				} else {
					// The bar is used EXACTLY as DSH styles it: no width,
					// overflow or text-overflow is ever rewritten. The old
					// widening existed for the ≤ 0.1.4 text row (748 px cap +
					// `overflow:hidden` + ellipsis, which clipped the appended
					// tail); 0.1.5's `.bOPqQW_root` is a centered flex row that
					// clips nothing, so its own layout is enough.
					anchor.removeAttribute("data-solo");
					drop(anchor);
				}
				place(hostOf());
			};

			/**
			 * Contained wrapper around {@link runSync}: this runs from a React
			 * effect (an uncaught error there unmounts the whole app) and from a
			 * MutationObserver callback, so a defect in the merge must never take
			 * the harness down with it. The failure is reported to the console and
			 * the watchdog retries a second later.
			 */
			const sync = () => {
				try {
					runSync();
				} catch (error) {
					rendered = false;
					if (typeof console !== "undefined" && typeof console.warn === "function") {
						console.warn("session-cost: merge update failed", error);
					}
				}
			};

			/** (Re-)attach the observer to the anchor's current container. */
			const watch = () => {
				if (observer === null) return;
				const host = container();
				if (host === null) return;
				if (host !== observed) {
					observer.disconnect();
					observed = host;
				}
				// Unconditional: a momentarily detached host still delivers
				// subtree mutations, and skipping it here is exactly the bug.
				observer.observe(host, STATS_OBSERVE);
			};

			/** Detach the observer and forget its target. */
			const unwatch = () => {
				if (observer !== null) observer.disconnect();
				observed = null;
			};

			/**
			 * Safety net for everything the mutation stream cannot report: a
			 * node React wiped while the observer was detached, a bar re-mounted
			 * with no mutation we could observe, an anchor that moved to another
			 * container. Checking is cheap and rebuilding only happens when
			 * something is actually missing, so this is a repair pass rather
			 * than a poll.
			 */
			const watchdog = () => {
				watch();
				if (!rendered) return;
				if (row !== null && !row.isConnected) {
					sync();
					return;
				}
				const host = hostOf();
				const node = host.querySelector("[data-session-cost-merge]");
				if (node === null || node.parentElement !== host) sync();
			};

			sync();
			if (typeof MutationObserver !== "undefined") {
				observer = new MutationObserver(() => {
					// Guard against our own append loops: write with the observer
					// disconnected, reconnect afterwards.
					unwatch();
					try {
						if (row !== null && !row.isConnected) row = null;
						sync();
					} finally {
						watch();
					}
				});
				watch();
			}
			if (typeof window !== "undefined" && typeof window.setInterval === "function") {
				timer = window.setInterval(watchdog, MERGE_WATCHDOG_MS);
			}
			const dispose = () => {
				if (timer !== null && typeof window !== "undefined" && typeof window.clearInterval === "function") {
					window.clearInterval(timer);
				}
				timer = null;
				unwatch();
				drop(row);
				drop(anchor);
				anchor.removeAttribute("data-solo");
				row = null;
				rendered = false;
			};
			return { sync, dispose };
		}
		//#endregion

		/**
		 * Reconcile a freshly built merge node with the one already in the DOM.
		 *
		 * Replacing the node wholesale would be simpler, but it would also
		 * discard the click listener's captured state and any open panel. The
		 * node's shape only depends on which segments are present, so an
		 * update patches the value-bearing slots (trigger label, panel rows,
		 * warn flags, open state) and keeps the same elements — and therefore
		 * the same listeners — alive.
		 *
		 * The panel is PORTALED to `document.body`, so nothing inside it is
		 * reachable by querying the merge node: both panels are resolved
		 * through the node→panel registry. Reaching for them with
		 * `previous.querySelector("[data-slot=panel]")` (which is what this
		 * did) always returned null, which silently froze every panel reading
		 * and — once the merge node stopped being rebuilt on each data change —
		 * left the panel unable to open at all.
		 * @param previous - the node currently mounted.
		 * @param node - the freshly built node for the current state.
		 */
		function updateMergeNode(previous, node) {
			// Slots inside the node itself (the trigger and its label).
			patchIcon(previous.querySelector("[data-slot=trigger-icon]"), node.querySelector("[data-slot=trigger-icon]"));
			patchText(previous.querySelector("[data-slot=trigger-label]"), node.querySelector("[data-slot=trigger-label]"));
			// The cost/balance segments are two spans now — a tertiary LABEL and
			// a secondary FIGURE, matching the built-in pills — so the leaf slots
			// are patched individually (the containers hold children and are
			// never written as text).
			const prevCost = previous.querySelector("[data-slot=cost]");
			const nextCost = node.querySelector("[data-slot=cost]");
			patchText(previous.querySelector("[data-slot=cost-label]"), node.querySelector("[data-slot=cost-label]"));
			patchText(previous.querySelector("[data-slot=cost-value]"), node.querySelector("[data-slot=cost-value]"));
			patchWarn(prevCost, nextCost);
			const prevBalance = previous.querySelector("[data-slot=balance]");
			const nextBalance = node.querySelector("[data-slot=balance]");
			patchText(previous.querySelector("[data-slot=balance-label]"), node.querySelector("[data-slot=balance-label]"));
			patchText(previous.querySelector("[data-slot=balance-value]"), node.querySelector("[data-slot=balance-value]"));
			patchWarn(prevBalance, nextBalance);
			// Quota meters: the same source list in the same display mode, so only
			// the figure and the arc move. Their count is part of `data-shape`
			// (see `sameMergeShape`), so a mismatch never reaches here.
			const previousMeters = previous.querySelectorAll("[data-meter]");
			const nextMeters = node.querySelectorAll("[data-meter]");
			if (previousMeters.length === nextMeters.length) {
				for (let index = 0; index < nextMeters.length; index += 1) {
					const current = previousMeters[index];
					const next = nextMeters[index];
					patchText(current.querySelector("[data-slot=meter-text]"), next.querySelector("[data-slot=meter-text]"));
					const currentFill = current.querySelector("[data-meter-fill]");
					const nextFill = next.querySelector("[data-meter-fill]");
					if (currentFill !== null && nextFill !== null) {
						const dash = nextFill.getAttribute("stroke-dasharray") ?? "";
						if (currentFill.getAttribute("stroke-dasharray") !== dash) currentFill.setAttribute("stroke-dasharray", dash);
					}
					const currentTitle = current.getAttribute("title") ?? "";
					const nextTitle = next.getAttribute("title") ?? "";
					if (currentTitle !== nextTitle) current.setAttribute("title", nextTitle);
					if (next.getAttribute("data-warn") === "true") current.setAttribute("data-warn", "true");
					else current.removeAttribute("data-warn");
				}
			}
			// The label's CHILDREN are the readings themselves (cost, balance and
			// the quota meters). Patching text cannot reorder them, and a shape
			// that compares equal (same slots, same count) is exactly the case
			// where a source-order change used to be dropped. Replace the child
			// list wholesale: those nodes carry no listeners, so this is safe and
			// makes the configured order authoritative on every sync.
			const previousLabel = previous.querySelector("[data-slot=trigger-label]");
			const nextLabel = node.querySelector("[data-slot=trigger-label]");
			if (previousLabel !== null && nextLabel !== null && previousLabel !== nextLabel) {
				// Swap the whole label element (it carries no listeners; the
				// trigger button above it does) so its children — the readings —
				// take the new order.
				previousLabel.replaceWith(nextLabel);
			}
			// Slots inside the portaled panel.
			const previousPanel = panelOf(previous);
			const nextPanel = panelOf(node);
			const previousTrigger = previous.querySelector("[data-slot=trigger]");
			if (previousPanel !== null && nextPanel !== null) {
				const slot = (panel, name) => panel.querySelector("[data-slot=" + name + "]");
				patchText(slot(previousPanel, "title-value"), slot(nextPanel, "title-value"));
				patchText(slot(previousPanel, "panel-balance"), slot(nextPanel, "panel-balance"));
				patchWarn(slot(previousPanel, "panel-balance"), slot(nextPanel, "panel-balance"));
				patchText(slot(previousPanel, "panel-updated"), slot(nextPanel, "panel-updated"));
				patchIcon(slot(previousPanel, "refresh-icon"), slot(nextPanel, "refresh-icon"));
				patchText(slot(previousPanel, "panel-note"), slot(nextPanel, "panel-note"));
				patchIcon(slot(previousPanel, "panel-head-icon"), slot(nextPanel, "panel-head-icon"));
				const previousRefresh = slot(previousPanel, "refresh");
				const nextRefresh = slot(nextPanel, "refresh");
				if (previousRefresh !== null && nextRefresh !== null) {
					previousRefresh.disabled = nextRefresh.disabled;
					previousRefresh.setAttribute("data-spin", nextRefresh.getAttribute("data-spin") ?? "false");
					previousRefresh.setAttribute("aria-label", nextRefresh.getAttribute("aria-label") ?? "");
				}
				const previousList = slot(previousPanel, "panel-list");
				const nextList = slot(nextPanel, "panel-list");
				if (previousList !== null && nextList !== null) {
					// Each child of the list IS a slot — `dt` carries row-label,
					// `dd` carries row-value (or panel-balance) — while
					// `querySelector` only looks at DESCENDANTS. Resolving
					// `current.querySelector("[data-slot=row-label]")` therefore
					// returned null for every cell and `patchText` bailed out, so
					// no list row ever moved: a manual refresh updated 账户余额
					// (patched by slot name further up) while 充值/赠送余额 and
					// the per-model readings stayed frozen. Patch the cells.
					//
					// The threshold row is not in this list at all (it sits under
					// the 更新于/⟳ line and carries no patched slot), so a 30 s
					// refresh cannot eat a value the user is halfway through
					// typing.
					//
					// Snapshot the candidate's cells first: appending or
					// replacing MOVES a cell out of `nextList`, which would
					// shift the indices under us.
					const nextCells = Array.from(nextList.children);
					for (let index = 0; index < nextCells.length; index += 1) {
						const next = nextCells[index];
						const current = previousList.children[index];
						if (current === void 0) {
							// The list grew in place (the first model row
							// replacing 暂无 token 用量, the balance breakdown
							// arriving): take the freshly built cell.
							previousList.appendChild(next);
							continue;
						}
						if (current.getAttribute("data-slot") !== next.getAttribute("data-slot")) {
							// Same slot count but a different cell at this index:
							// a silently stale cell would be invisible, so take
							// the fresh one.
							current.replaceWith(next);
							continue;
						}
						patchText(current, next);
						patchWarn(current, next);
					}
				while (previousList.children.length > nextCells.length) previousList.lastElementChild.remove();
			}
				// The provider-grouped body is rebuilt wholesale: it holds no
				// focusable state, and its shape follows config and data, so a
				// stale copy would be worse than a swap.
				const previousBody = slot(previousPanel, "panel-body");
				const nextBody = slot(nextPanel, "panel-body");
				if (previousBody !== null && nextBody !== null) previousBody.replaceWith(nextBody);
				else if (previousBody === null && nextBody !== null) {
					const foot = slot(previousPanel, "panel-foot");
					previousPanel.insertBefore(nextBody, foot);
				} else if (previousBody !== null && nextBody === null) previousBody.remove();
				// The open state travels on the panel (React owns it), so an
				// in-place update opens and closes it without rebuilding.
				if (previousTrigger !== null) {
					const wantOpen = nextPanel.hidden !== true;
					previousPanel.hidden = nextPanel.hidden;
					previousTrigger.setAttribute("aria-expanded", wantOpen ? "true" : "false");
					// Placement is measured on the live trigger and re-done by
					// `placeOpenPanel` below, never copied from the freshly built
					// node (which was never laid out).
					if (!wantOpen) previousPanel.style.visibility = "hidden";
				}
			}
			// Placement is measured against the LIVE trigger, which is the only
			// reason this runs here rather than on the freshly built node.
			// `startStatsRowObserver.sync()` calls this only once the node has
			// been appended, so the pill has a real box by now.
			placeOpenPanel(previous);
		}
		//#endregion

		/**
		 * Set a text slot's content only when it actually changed. A slot that
		 * CONTAINS other slots (the pill label wraps the cost and balance
		 * readings) must never be written as text — that would wipe its
		 * children out of the DOM — so only leaf slots are patched.
		 */
		function patchText(previous, next) {
			if (previous === null || next === null) return;
			if (previous.querySelector("[data-slot]") !== null) return;
			if (previous.textContent !== next.textContent) previous.textContent = next.textContent;
		}

		/** Mirror the warn flag a value slot carries. */
		function patchWarn(previous, next) {
			if (previous === null || next === null) return;
			const warn = next.getAttribute("data-warn") === "true";
			if (warn) previous.setAttribute("data-warn", "true");
			else previous.removeAttribute("data-warn");
		}

		/** Replace an svg slot when its path data changed (warn/refresh glyphs). */
		function patchIcon(previous, next) {
			if (previous === null || next === null) return;
			if (previous.outerHTML === next.outerHTML) return;
			previous.replaceWith(next);
		}

		/** Both node shapes carry the same classes: safe to patch slot by slot. */
		function sameMergeShape(previous, node) {
			if (previous.tagName !== node.tagName) return false;
			if (previous.className !== node.className) return false;
			if (previous.getAttribute("data-shape") !== node.getAttribute("data-shape")) return false;
			const previousSlots = previous.querySelectorAll("[data-slot]").length;
			const nextSlots = node.querySelectorAll("[data-slot]").length;
			return previousSlots === nextSlots;
		}

		/**
		 * The panel's "model · in/out tokens · ¥cost" reading, as a `dt`/`dd`
		 * pair for the shared stat-dialog grid. A model whose `price` came back
		 * null bills at 0 and would read as "this session is free", so its row
		 * says 未计价 instead (that means DSH started routing the model under an
		 * id the pricing table has not learned yet).
		 * @param dict - localized dictionary.
		 * @param row - one per-model summary row.
		 */
		function modelRowElement(dict, row, catalog) {
			const name = row.model.includes("/") ? row.model.slice(row.model.indexOf("/") + 1) : row.model;
			const dt = document.createElement("dt");
			dt.setAttribute("data-slot", "row-label");
			dt.textContent = name;
			const dd = document.createElement("dd");
			dd.setAttribute("data-slot", "row-value");
			const tokens = `${dict("tooltipInput")} ${fmt(row.inputTokens)} · ${dict("tooltipOutput")} ${fmt(row.outputTokens)}`;
			if (row.price === null || row.price === void 0) {
				dd.setAttribute("data-warn", "true");
				// A subscription route bills no CNY rate, but its gateway publishes
				// a list price. When the catalog answered, show that equivalent as
				// an explicit estimate — never as if it were the bill.
				const prices = catalogPriceOf(catalog, row.model);
				const estimated = prices === null ? null : estimateUsd(row, prices);
				dd.textContent = estimated === null
					? `${tokens} · ${dict("unpriced")}`
					: `${tokens} · ${dict("unpriced")} ≈$${estimated.toFixed(4)}`;
				return [dt, dd];
			}
			dd.textContent = `${tokens} · ${dict("currencySymbol")}${fmtCny(row.cost, 4)}${billingSplitSuffix(dict, row)}`;
			return [dt, dd];
		}

		/** Catalog prices for a session model id (`opencode-go/<id>` or bare). */
		/** Fold the user catalog overrides over the fetched gateway prices. */
		function mergeCatalog(base, overrides) {
			if (base === null || typeof base !== "object") return base;
			const patch = overrides !== null && typeof overrides === "object" ? overrides : {};
			const out = { ...base };
			for (const [id, rates] of Object.entries(patch)) {
				if (rates === null || typeof rates !== "object") continue;
				out[id] = { ...(out[id] ?? {}), ...rates };
			}
			return out;
		}
		function catalogPriceOf(catalog, model) {
			if (catalog === null || catalog === void 0 || typeof model !== "string") return null;
			const bare = model.includes("/") ? model.slice(model.indexOf("/") + 1) : model;
			return catalog[model] ?? catalog[bare] ?? null;
		}
		/** List-price equivalent (USD) for one row's token buckets, or 0. */
		function estimateUsd(row, prices) {
			const amount = (row.inputTokens ?? 0) * prices.input
				+ (row.outputTokens ?? 0) * prices.output
				+ (row.cacheReadTokens ?? 0) * prices.cacheRead
				+ (row.cacheWriteTokens ?? 0) * prices.cacheWrite;
			return Number.isFinite(amount) ? Math.max(0, amount / 1e6) : 0;
		}

		/** One `dt`/`dd` pair with an explicit label (balance split, totals). */
		function rowElement(label, value) {
			const dt = document.createElement("dt");
			dt.setAttribute("data-slot", "row-label");
			dt.textContent = label;
			const dd = document.createElement("dd");
			dd.setAttribute("data-slot", "row-value");
			dd.textContent = value;
			return [dt, dd];
		}

		/** Distance between the trigger's top edge and the panel's bottom (native dialog spec). */
		const PANEL_GAP = 8;
		/** Viewport margin the placement clamp keeps (native dialog spec). */
		const PANEL_MARGIN = 12;

		/**
		 * Position the panel above its trigger, clamped to the viewport — the
		 * same measure-then-place flow the built-in stat dialogs use (the
		 * shipped `useAnchoredPosition` hook needs the icon module the client
		 * module graph no longer serves, so the arithmetic lives here).
		 * @param trigger - the pill button the panel is anchored to.
		 * @param panel - the `position:fixed` panel to place.
		 */
		function placePanel(trigger, panel) {
			const anchor = trigger.getBoundingClientRect();
			const width = panel.offsetWidth;
			const height = panel.offsetHeight;
			const viewportWidth = window.innerWidth;
			const viewportHeight = window.innerHeight;
			const left = Math.min(
				Math.max(12, anchor.left + anchor.width / 2 - width / 2),
				Math.max(12, viewportWidth - width - 12)
			);
			let top = anchor.top - height - PANEL_GAP;
			if (top < PANEL_MARGIN) top = Math.min(anchor.bottom + PANEL_GAP, viewportHeight - height - PANEL_MARGIN);
			panel.style.left = `${Math.round(left)}px`;
			panel.style.top = `${Math.round(Math.max(PANEL_MARGIN, top))}px`;
			panel.style.visibility = "visible";
		}

		/**
		 * Each merge node's portaled panel. It lives in `document.body`, not in
		 * the node, so the node cannot find it by querying itself — this map is
		 * how the owner reaches it (placement, and the DOM-smoke assertions).
		 */
		const mergePanels = typeof WeakMap !== "undefined" ? new WeakMap() : null;

		/**
		 * Resolve a merge node's portaled panel. The panel is NOT a descendant
		 * of the node (it hangs off `document.body` so the stats bar's
		 * `overflow` cannot clip it), so every panel slot — readings, warn
		 * flags, open state — must be reached through this lookup rather than
		 * through `node.querySelector`.
		 * @param node - a node produced by `buildMergeNode`.
		 * @returns the panel element, or null when there is none.
		 */
		function panelOf(node) {
			if (node === null || node === void 0 || mergePanels === null) return null;
			return mergePanels.get(node) ?? null;
		}

		/**
		 * Drop a merge node's document-level listeners and its portaled panel.
		 * Every node built by `buildMergeNode` owns a panel, including the ones
		 * that never reach the DOM (the observer builds a candidate on every
		 * sync and keeps only some of them), so the discards must run this too
		 * or each sync would leak one panel into `document.body`.
		 * @param node - a node produced by `buildMergeNode`.
		 */
		function disposeMergeNode(node) {
			if (node === null || node === void 0) return;
			const panel = panelOf(node);
			if (mergePanels !== null) mergePanels.delete(node);
			node.dispatchEvent(new Event("session-cost:dispose"));
			if (panel !== null && panel.isConnected) panel.remove();
		}

		/**
		 * Place a merge node's panel when it should be open. Called after the
		 * node is in the DOM: the trigger's box is only meaningful then, so a
		 * re-opened panel (after a node rebuild) lands where the pill actually
		 * is instead of at the viewport origin.
		 * @param node - a node produced by `buildMergeNode`.
		 */
		function placeOpenPanel(node) {
			if (node === null || node === void 0) return;
			const panel = panelOf(node);
			const trigger = node.querySelector("[data-slot=trigger]");
			if (panel === null || trigger === null || panel.hidden === true) return;
			if (typeof window === "undefined" || typeof trigger.getBoundingClientRect !== "function") return;
			placePanel(trigger, panel);
		}

		/**
		 * Build the DOM node appended into the built-in stats bar: a pill
		 * button in the bar's own tier — `[¥] 本会话费用 ¥0.4549 ｜ 余额 ¥7.09`
		 * — that opens a portaled details panel above the bar (per-model
		 * breakdown, balance split, refresh, update time). This mirrors how the
		 * built-in stats pills carry their figures in a click-open dialog; the
		 * panel is placed with `position:fixed` and appended to `document.body`
		 * so the bar's `overflow` cannot clip it, and only one merge node is
		 * ever open (the open panel is closed on outside pointerdown/Escape).
		 *
		 * `dict` provides localized labels, `data` carries the current
		 * cost/balance state (plus `open`, the cross-rebuild panel state, and
		 * `onToggle`/`onRefresh`), and the node it returns is reconciled in
		 * place by `updateMergeNode`, so an open panel survives data updates.
		 * @returns the trigger + panel wrapper, or null when nothing to show.
		 */
		function buildMergeNode(dict, data) {
			const money = sessionTotal(data);
			const cost = data.cost;
			const hasBalance = data.hasBalance;
			const totalValue = data.totalValue;
			const costError = data.costError;
			const balanceError = data.balanceError;
			const balanceRef = data.balanceRef;
			const refreshing = data.refreshing;
			const justRefreshed = data.justRefreshed;
			const quotaItems = quotaItemsOf(data);
			const ordered = orderedItems(data);
			const quotaFailures = ordered
				.filter((item) => item !== null && typeof item === "object" && item.ok === false && item.provider !== "deepseek");
			if (costError === null && balanceError === null && cost === null && !hasBalance && quotaItems.length === 0 && quotaFailures.length === 0) return null;

			const container = document.createElement("span");
			container.className = S.merge;
			container.setAttribute("data-session-cost-merge", "");
			// The in-place reconcile only patches text inside a stable shape; a
			// changed source list or display mode must rebuild instead. Encoding
			// that shape here is what `sameMergeShape` compares.
			container.setAttribute("data-shape", mergeShapeKey(data));

			// ---- trigger: the pill itself ------------------------------------
			const button = document.createElement("button");
			button.type = "button";
			button.className = S.mergeBtn;
			button.setAttribute("data-slot", "trigger");
			button.setAttribute("aria-haspopup", "dialog");
			button.setAttribute("aria-expanded", data.open === true ? "true" : "false");
			button.setAttribute("aria-label", dict("tooltipCost"));
			const icon = costIconSvg();
			icon.setAttribute("data-slot", "trigger-icon");
			button.appendChild(icon);
			const label = document.createElement("span");
			label.className = S.mergeLabel;
			label.setAttribute("data-slot", "trigger-label");
			label.appendChild(costSegment(dict, data));
			// The readings follow the configured source order, not a hardcoded
			// one: the DeepSeek balance used to be pinned before the quota meters,
			// so reordering DeepSeek against OpenCode GO changed nothing visible.
			// The balance segment is built once and placed where its source sits.
			const balanceSegment = buildBalanceSegment(dict, data);
			const seen = new Set();
			for (const item of ordered) {
				if (item === null || typeof item !== "object" || item.ok !== true) continue;
				if (item.kind === "balance") {
					// Each balance source contributes its own reading, in order; the
					// shared segment below is only the fallback when no source
					// answered.
					label.appendChild(balanceSegmentFor(dict, item, data));
					seen.add("balance");
				} else if (item.kind === "quota") {
					const separator = document.createElement("span");
					separator.className = S.mergeSep;
					separator.setAttribute("aria-hidden", "true");
					separator.textContent = "·";
					label.appendChild(separator);
					label.appendChild(meterSegment(dict, item));
					seen.add(item.id ?? item.provider);
				}
			}
			// A balance that is configured but missing from the payload still
			// belongs on the pill (its reading failed, not its configuration).
			if (!seen.has("balance") && balanceSegment !== null) label.appendChild(balanceSegment);
			button.appendChild(label);
			container.appendChild(button);

			// ---- panel: the old hover tooltip, now click-open -----------------
			const panel = document.createElement("div");
			panel.className = S.mergePanel;
			panel.setAttribute("data-slot", "panel");
			panel.setAttribute("role", "dialog");
			panel.setAttribute("aria-label", dict("tooltipCost"));
			panel.hidden = data.open !== true;

			const head = document.createElement("div");
			head.className = S.mergePanelTitle;
			const headLabel = document.createElement("span");
			headLabel.className = S.mergePanelTitleLabel;
			const headIcon = panelTitleIconSvg();
			headIcon.setAttribute("data-slot", "panel-head-icon");
			headLabel.appendChild(headIcon);
			const headText = document.createElement("span");
			headText.textContent = dict("cost");
			headLabel.appendChild(headText);
			head.appendChild(headLabel);
			const titleValue = document.createElement("span");
			titleValue.className = S.mergePanelTitleValue;
			titleValue.setAttribute("data-slot", "title-value");
			titleValue.textContent = costError !== null
				? dict("unavailable")
				: money.priced === 0 ? "—" : moneyText(data, money.amount);
			head.appendChild(titleValue);
			panel.appendChild(head);

			const rule = document.createElement("div");
			rule.className = S.mergePanelRule;
			rule.setAttribute("aria-hidden", "true");
			panel.appendChild(rule);

			// ---- provider-grouped body -------------------------------------
			// Everything one provider owns lives under one heading: its model
			// rows, then its own account/quota details, in configured order.
			const body = document.createElement("div");
			body.className = S.panelBody;
			body.setAttribute("data-slot", "panel-body");
			for (const node of buildProviderSections(dict, data)) body.appendChild(node);
			panel.appendChild(body);

			const foot = document.createElement("div");
			foot.className = S.mergePanelFoot;
			// Insertion anchor for the per-source block, which is appended later
			// (and rebuilt wholesale on every reconcile).
			foot.setAttribute("data-slot", "panel-foot");
			const footRow = document.createElement("div");
			footRow.className = S.footRow;
			const updatedAt = Math.max(
				data.summary !== null && typeof data.summary.updatedAt === "number" ? data.summary.updatedAt : 0,
				data.balance !== null && typeof data.balance.fetchedAt === "number" ? data.balance.fetchedAt : 0
			);
			if (updatedAt > 0) {
				const updated = document.createElement("span");
				updated.className = S.mergeUpdated;
				updated.setAttribute("data-slot", "panel-updated");
				updated.textContent = dict("tooltipUpdated", {
					time: new Date(updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
				});
				footRow.appendChild(updated);
			}
			const refresh = document.createElement("button");
			refresh.type = "button";
			refresh.className = S.mergeRefresh;
			refresh.setAttribute("data-slot", "refresh");
			refresh.disabled = refreshing;
			refresh.setAttribute("data-spin", refreshing ? "true" : "false");
			refresh.setAttribute("aria-label", dict(refreshing ? "refreshing" : "refresh"));
			const refreshIcon = refreshIconSvg();
			refreshIcon.setAttribute("data-slot", "refresh-icon");
			refresh.appendChild(refreshIcon);
			// Read the handler at CLICK time, not at build time: this node can now
			// outlive many renders (the merge is patched in place), and the owner
			// hands in a stable state object whose fields are refreshed per render
			// — so the refresh always acts on the session that is on screen.
			refresh.addEventListener("click", () => {
				if (typeof data.onRefresh === "function") data.onRefresh();
			});
			footRow.appendChild(refresh);
			foot.appendChild(footRow);
			// The Settings shortcut sits UNDER the 更新于/⟳ row, as its own line.
			const settingsRow = document.createElement("div");
			settingsRow.className = S.panelActions;
			const settingsButton = document.createElement("button");
			settingsButton.type = "button";
			settingsButton.className = S.linkBtn;
			settingsButton.setAttribute("data-slot", "panel-settings");
			settingsButton.textContent = dict("settingsOpen");
			settingsButton.addEventListener("click", () => {
				if (typeof data.onOpenSettings === "function") data.onOpenSettings();
			});
			settingsRow.appendChild(settingsButton);
			foot.appendChild(settingsRow);
			panel.appendChild(foot);

			const note = document.createElement("p");
			note.className = S.mergePanelNote;
			note.setAttribute("data-slot", "panel-note");
			note.textContent = dict("tooltipPricingNote");
			panel.appendChild(note);

			// The panel is created closed and placed by its owner once the node
			// is actually in the DOM (`placeOpenPanel`): the trigger's box is
			// meaningless before that, and the panel must never be visible at
			// the origin for a frame.
			panel.hidden = data.open !== true;
			if (typeof document !== "undefined" && document.body !== void 0 && document.body !== null) {
				document.body.appendChild(panel);
			}
			if (mergePanels !== null) mergePanels.set(container, panel);

			// The trigger owns the panel's lifecycle: toggling it, closing it on
			// outside pointerdown/Escape, and removing it with the node.
			if (typeof data.onToggle === "function") {
				button.addEventListener("click", () => data.onToggle(panel.hidden !== true));
			}
			const onOutside = (event) => {
				if (panel.hidden === true) return;
				if (panel.contains(event.target) || button.contains(event.target)) return;
				if (typeof data.onToggle === "function") {
					data.onToggle(true);
					return;
				}
				panel.hidden = true;
				button.setAttribute("aria-expanded", "false");
			};
			const onKeydown = (event) => {
				if (event.key !== "Escape" || panel.hidden === true) return;
				if (typeof data.onToggle === "function") {
					data.onToggle(true);
					return;
				}
				panel.hidden = true;
				button.setAttribute("aria-expanded", "false");
			};
			if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
				document.addEventListener("pointerdown", onOutside, true);
				document.addEventListener("keydown", onKeydown);
			}
			container.addEventListener("session-cost:dispose", () => {
				if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
					document.removeEventListener("pointerdown", onOutside, true);
					document.removeEventListener("keydown", onKeydown);
				}
				panel.remove();
			});
			if (justRefreshed !== null) {
				const updated = document.createElement("span");
				updated.className = S.updated;
				updated.textContent = dict("updated", {
					time: new Date(justRefreshed).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
				});
				container.appendChild(updated);
			}
			return container;
		}

		/** The `费用 ¥x.xxxx` segment of the pill label. */
		function costSegment(dict, data) {
			const value = document.createElement("span");
			value.className = S.mergeVal;
			value.setAttribute("data-slot", "cost");
			const key = document.createElement("span");
			key.className = S.mergeKey;
			key.setAttribute("data-slot", "cost-label");
			key.textContent = `${dict("cost")} `;
			value.appendChild(key);
			const amount = document.createElement("span");
			amount.className = S.mergeAmount;
			amount.setAttribute("data-slot", "cost-value");
			const money = sessionTotal(data);
			if (data.costError !== null) {
				value.setAttribute("data-warn", "true");
				amount.textContent = dict("unavailable");
				value.appendChild(amount);
				return value;
			}
			// The summary is still in flight (or the session has no priced
			// usage sample yet): an em dash WITHOUT the currency symbol, never a
			// `¥—` that reads like a broken number.
			amount.textContent = money.priced === 0 ? "—" : moneyText(data, money.amount);
			value.appendChild(amount);
			return value;
		}

		/** A currency amount in the tabular-figure span the pill readings use. */
		function amountSpan(text) {
			const amount = document.createElement("span");
			amount.className = S.mergeAmount;
			amount.textContent = text;
			return amount;
		}

		/** The `| 余额 ¥y.yy` tail of the pill label, or null when unknown. */
		function buildBalanceSegment(dict, data) {
			const balanceError = data.balanceError;
			const hasBalance = data.hasBalance;
			if (balanceError === null && !hasBalance) return null;
			const segment = document.createElement("span");
			segment.className = S.mergeBalance;
			const separator = document.createElement("span");
			separator.className = S.mergeSep;
			separator.setAttribute("aria-hidden", "true");
			// The built-in pills separate their own readings with this middot
			// (`11 轮 · 565 步 · 297 tok/s`), so the cost and balance readings
			// join the same way instead of inventing a second separator style.
			separator.textContent = "·";
			segment.appendChild(separator);
			const value = document.createElement("span");
			value.className = S.mergeVal;
			value.setAttribute("data-slot", "balance");
			const key = document.createElement("span");
			key.className = S.mergeKey;
			key.setAttribute("data-slot", "balance-label");
			key.textContent = `${dict("balance")} `;
			value.appendChild(key);
			const amount = document.createElement("span");
			amount.className = S.mergeAmount;
			amount.setAttribute("data-slot", "balance-value");
			if (balanceError !== null) {
				value.setAttribute("data-warn", "true");
				amount.textContent = balanceError === "no-credential"
					? dict("noCredential", { ref: data.balanceRef?.message ?? "" })
					: dict("unavailable");
			} else {
				if (data.totalValue < (data.lowBalanceThreshold ?? DEFAULT_LOW_BALANCE_CNY)) value.setAttribute("data-warn", "true");
				amount.textContent = `${dict("currencySymbol")}${fmtCny(data.totalValue, 2)}`;
				// Same affordance as the quota ring: hovering the reading explains
				// it. The balance has no percentage, so the breakdown is the text.
				const parts = [`${dict("balance")} ${amount.textContent}`];
				const toppedUp = numOrNull(data.balance?.toppedUp);
				const granted = numOrNull(data.balance?.granted);
				if (toppedUp !== null) parts.push(`${dict("tooltipToppedUp")} ${dict("currencySymbol")}${fmtCny(toppedUp, 2)}`);
				if (granted !== null) parts.push(`${dict("tooltipGranted")} ${dict("currencySymbol")}${fmtCny(granted, 2)}`);
				value.setAttribute("title", parts.join(" · "));
			}
			value.appendChild(amount);
			segment.appendChild(value);
			return segment;
		}

		/** The breakdown text a balance reading shows on hover. */
		function balanceTitleOf(dict, balance) {
			const total = numOrNull(balance?.total);
			const parts = [`${dict("balance")} ${total === null ? "—" : `${dict("currencySymbol")}${fmtCny(total, 2)}`}`];
			const toppedUp = numOrNull(balance?.toppedUp);
			const granted = numOrNull(balance?.granted);
			if (toppedUp !== null) parts.push(`${dict("tooltipToppedUp")} ${dict("currencySymbol")}${fmtCny(toppedUp, 2)}`);
			if (granted !== null) parts.push(`${dict("tooltipGranted")} ${dict("currencySymbol")}${fmtCny(granted, 2)}`);
			return parts.join(" · ");
		}

		/**
		 * One balance reading for ONE source. The pill used to render a single
		 * `余额` segment from the shared DeepSeek reading, so a second balance
		 * source could never appear; each source now brings its own segment.
		 */
		function balanceSegmentFor(dict, item, data) {
			const total = numOrNull(item.balance?.total);
			const segment = document.createElement("span");
			segment.className = S.mergeBalance;
			const separator = document.createElement("span");
			separator.className = S.mergeSep;
			separator.setAttribute("aria-hidden", "true");
			separator.textContent = "·";
			segment.appendChild(separator);
			const value = document.createElement("span");
			value.className = S.mergeVal;
			value.setAttribute("data-slot", "balance");
			const key = document.createElement("span");
			key.className = S.mergeKey;
			key.setAttribute("data-slot", "balance-label");
			key.textContent = `${dict("balance")} `;
			value.appendChild(key);
			const amount = document.createElement("span");
			amount.className = S.mergeAmount;
			amount.setAttribute("data-slot", "balance-value");
			amount.textContent = total === null ? "—" : `${dict("currencySymbol")}${fmtCny(total, 2)}`;
			if (total !== null && total < (data.lowBalanceThreshold ?? DEFAULT_LOW_BALANCE_CNY)) value.setAttribute("data-warn", "true");
			value.appendChild(amount);
			value.setAttribute("title", balanceTitleOf(dict, item.balance));
			segment.appendChild(value);
			return segment;
		}

		//#region quota meters
		/** Ring geometry copied from the shipped ContextMeter (14px box, 2px stroke). */
		const METER_RADIUS = 5.5;
		const METER_CIRCUMFERENCE = 2 * Math.PI * METER_RADIUS;
		/**
		 * `/sources` items ordered by the configured source list.
		 *
		 * The payload already arrives in host config order, but the host reads
		 * its config at request time and the panel refetches on a 5-minute
		 * timer — so a reorder done in Settings would otherwise take minutes to
		 * reach the pill. Sorting here by the live config snapshot makes the
		 * order apply on the next render; unknown ids keep their payload order
		 * at the end.
		 */
		function orderedItems(data) {
			const items = Array.isArray(data.sources) ? data.sources : [];
			const config = Array.isArray(data.sourceOrder) ? data.sourceOrder : null;
			if (config === null) return items;
			const rank = new Map();
			const byId = new Map();
			for (const source of config) {
				if (source === null || typeof source !== "object") continue;
				const id = source.id ?? source.provider;
				rank.set(id, rank.size);
				byId.set(id, source);
			}
			const decorated = [];
			for (const item of items) {
				if (item === null || typeof item !== "object") continue;
				const source = byId.get(item.id ?? item.provider);
				// Removed in Settings: drop it now rather than at the next payload,
				// so deleting a source takes effect immediately.
				if (source === void 0) continue;
				if (source.enabled === false) continue;
				// The payload's window/display/threshold were captured when the
				// host answered; the CONFIG is what the user just edited, so the
				// live selection wins. Without this a window/threshold change sat
				// invisible until the 5-minute /sources refetch.
				decorated.push({
					...item,
					label: typeof source.label === "string" && source.label !== "" ? source.label : item.label,
					display: source.display === "cost" ? "cost" : "percent",
					window: QUOTA_WINDOWS.includes(source.window) ? source.window : "worst",
					threshold: typeof source.threshold === "number" ? source.threshold : item.threshold
				});
			}
			return decorated.sort((left, right) => {
				const a = rank.get(left?.id ?? left?.provider) ?? Number.MAX_SAFE_INTEGER;
				const b = rank.get(right?.id ?? right?.provider) ?? Number.MAX_SAFE_INTEGER;
				return a - b;
			});
		}
		/** Enabled quota readings in config order. */
		function quotaItemsOf(data) {
			return orderedItems(data).filter((item) => item !== null && typeof item === "object" && item.ok === true && item.kind === "quota");
		}
		/** Whether a quota source's reading has crossed its percentage threshold. */
		function quotaWarn(item) {
			const threshold = typeof item.threshold === "number" ? item.threshold : 0;
			return threshold > 0 && quotaPercentOf(item) >= threshold;
		}
		/** Window keys a source may pin its pill figure to. */
		const QUOTA_WINDOWS = ["rolling", "weekly", "monthly"];
		/**
		 * The window a source's figure reads. A source may pin one window
		 * (`rolling` / `weekly` / `monthly`); the default `worst` keeps the
		 * previous behaviour of showing the most constrained window.
		 */
		function quotaWindowOf(item) {
			const wanted = typeof item.window === "string" ? item.window : "worst";
			if (QUOTA_WINDOWS.includes(wanted) && item.windows?.[wanted] !== void 0) return item.windows[wanted];
			let worst = null;
			for (const window of Object.values(item.windows ?? {})) {
				if (typeof window?.percent !== "number") continue;
				if (worst === null || window.percent > worst.percent) worst = window;
			}
			return worst;
		}
		/** The window percentage the pill shows, clamped to 0–100. */
		function quotaPercentOf(item) {
			const window = quotaWindowOf(item);
			return window === null || typeof window.percent !== "number" ? 0 : Math.min(100, Math.max(0, window.percent));
		}
		/**
		 * Identity of everything a rebuild — rather than an in-place patch —
		 * must react to: the display mode plus each quota source's id and which
		 * windows it reports. Percentages and amounts are NOT part of it; those
		 * are patched into the existing nodes.
		 */
		function mergeShapeKey(data) {
			const parts = [];
			for (const item of orderedItems(data)) {
				if (item === null || typeof item !== "object") continue;
				if (item.ok === true && item.kind === "quota") {
					parts.push(`${item.id ?? item.provider}:${Object.keys(item.windows ?? {}).sort().join("+")}:${item.window ?? "worst"}:${item.display ?? "percent"}`);
				} else if (item.ok === true && item.kind === "balance") {
					// One reading per balance source: a second account must be able
					// to add a segment, so it belongs to the shape.
					parts.push(`${item.id ?? item.provider}:balance`);
				} else if (item.ok === false && item.provider !== "deepseek") {
					parts.push(`${item.id ?? item.provider}!`);
				}
			}
			return parts.join(",");
		}
		/** `69%`, or the derived dollars when the user picked the amount display. */
		function quotaFigure(item) {
			if (item.display === "cost") {
				const used = numOrNull(quotaWindowOf(item)?.usedUsd);
				return used === null ? `${quotaPercentOf(item)}%` : `$${fmtCny(used, 2)}`;
			}
			return `${quotaPercentOf(item)}%`;
		}
		/** One-line summary for the meter's tooltip. */
		function quotaSummary(dict, item) {
			const parts = [];
			for (const key of ["rolling", "weekly", "monthly"]) {
				const window = item.windows?.[key];
				if (window === void 0) continue;
				parts.push(`${dict("quota" + key[0].toUpperCase() + key.slice(1))} ${Math.round(window.percent)}%`);
			}
			return `${item.label ?? item.provider}${parts.length > 0 ? " · " + parts.join(" · ") : ""}`;
		}
		/**
		 * Ring + figure for one quota source. The markup copies the shipped
		 * `ContextMeter`: a 14×14 svg with a track circle and a fill circle whose
		 * `stroke-dasharray` is `[C·pct/100, C]`, rotated so the arc starts at
		 * 12 o'clock — so a percentage looks like the built-in 上下文已用 meter
		 * sitting in the same dock row.
		 */
		function meterSegment(dict, item) {
			const percent = quotaPercentOf(item);
			const meter = document.createElement("span");
			meter.className = S.meter;
			meter.setAttribute("data-meter", item.id ?? item.provider);
			meter.setAttribute("data-slot", "meter");
			if (quotaWarn(item)) meter.setAttribute("data-warn", "true");
			meter.title = quotaSummary(dict, item);
			const svg = document.createElementNS(SVG_NS, "svg");
			svg.setAttribute("viewBox", "0 0 14 14");
			svg.setAttribute("width", "14");
			svg.setAttribute("height", "14");
			svg.setAttribute("aria-hidden", "true");
			const track = document.createElementNS(SVG_NS, "circle");
			track.setAttribute("class", S.meterTrack);
			track.setAttribute("cx", "7");
			track.setAttribute("cy", "7");
			track.setAttribute("r", String(METER_RADIUS));
			const fill = document.createElementNS(SVG_NS, "circle");
			fill.setAttribute("class", S.meterFill);
			fill.setAttribute("data-meter-fill", "");
			fill.setAttribute("cx", "7");
			fill.setAttribute("cy", "7");
			fill.setAttribute("r", String(METER_RADIUS));
			fill.setAttribute("stroke-dasharray", `${METER_CIRCUMFERENCE * percent / 100} ${METER_CIRCUMFERENCE}`);
			fill.setAttribute("transform", "rotate(-90 7 7)");
			svg.appendChild(track);
			svg.appendChild(fill);
			meter.appendChild(svg);
			const text = document.createElement("span");
			text.setAttribute("data-slot", "meter-text");
			text.textContent = quotaFigure(item);
			meter.appendChild(text);
			return meter;
		}
		/**
		 * Reset instant as `HH:MM`, or `MM/DD HH:MM` for the weekly/monthly
		 * windows — a bare clock time is ambiguous once the reset is not today.
		 * Empty when the window carries no parsable `resetsAt`.
		 */
		function resetTimeOf(window, withDate = false) {
			const at = typeof window?.resetsAt === "string" ? Date.parse(window.resetsAt) : NaN;
			if (!Number.isFinite(at)) return "";
			const date = new Date(at);
			return withDate
				? date.toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
				: date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
		}
		/** A per-window reading for the details panel. */
		function quotaWindowRow(dict, key, window, display) {
			const dt = document.createElement("dt");
			dt.textContent = dict("quota" + key[0].toUpperCase() + key.slice(1));
			const dd = document.createElement("dd");
			dd.setAttribute("data-slot", "quota-" + key);
			const parts = [display === "cost" ? `$${fmtCny(window.usedUsd, 2)} / $${fmtCny(window.limitUsd, 0)}` : `${Math.round(window.percent)}%`];
			// The 5-hour window resets within the day; the weekly/monthly ones
			// need the date to be readable.
			const reset = resetTimeOf(window, key !== "rolling");
			if (reset !== "") parts.push(dict("quotaResets", { time: reset }));
			dd.textContent = parts.join(" · ");
			dd.title = dict("quotaUsed", { percent: String(Math.round(window.percent)) });
			return [dt, dd];
		}
		/**
		 * The panel's per-source block: one section per quota provider (all three
		 * windows) plus a row per failed non-DeepSeek source, closed by the
		 * Settings shortcut. Rebuilt wholesale on update — it carries no focusable
		 * state — so a source appearing/disappearing never leaves a stale cell.
		 */
		function buildSourcesBlock(dict, data) {
			const items = orderedItems(data);
			// Every readable source gets a line, in config order — including the
			// balance provider, so reordering DeepSeek against a quota source is
			// visible here too (the readings grid shows the DeepSeek breakdown).
			const readable = items.filter((item) => item !== null && typeof item === "object" && item.ok === true);
			// DeepSeek failures already render in the readings grid (`panel-balance`).
			const failed = items.filter((item) => item !== null && typeof item === "object" && item.ok === false && item.provider !== "deepseek");
			if (readable.length === 0 && failed.length === 0) return null;
			const block = document.createElement("div");
			block.className = S.sources;
			block.setAttribute("data-slot", "panel-sources");
			for (const item of readable) {
				const section = document.createElement("div");
				section.className = S.source;
				section.setAttribute("data-quota-source", item.id ?? item.provider);
				const head = document.createElement("div");
				head.className = S.sourceHead;
				const name = document.createElement("span");
				name.textContent = item.label ?? item.provider;
				head.appendChild(name);
				const figure = document.createElement("span");
				figure.setAttribute("data-slot", "quota-figure");
				if (quotaWarn(item)) figure.setAttribute("data-warn", "true");
				if (item.kind === "balance") {
					const total = numOrNull(item.balance?.total);
					figure.textContent = total === null ? "—" : `${dict("currencySymbol")}${fmtCny(total, 2)}`;
					if (total !== null && total < (data.lowBalanceThreshold ?? DEFAULT_LOW_BALANCE_CNY)) figure.setAttribute("data-warn", "true");
				} else {
					figure.textContent = quotaFigure(item);
				}
				head.appendChild(figure);
				section.appendChild(head);
				if (item.kind === "balance") {
					block.appendChild(section);
					continue;
				}
				const windows = document.createElement("dl");
				windows.className = S.sourceWindows;
				for (const key of ["rolling", "weekly", "monthly"]) {
					const window = item.windows?.[key];
					if (window === void 0) continue;
					for (const cell of quotaWindowRow(dict, key, window, item.display === "cost" ? "cost" : "percent")) windows.appendChild(cell);
				}
				section.appendChild(windows);
				block.appendChild(section);
			}
			for (const item of failed) {
				const section = document.createElement("div");
				section.className = S.source;
				section.setAttribute("data-quota-source", item.id ?? item.provider);
				const head = document.createElement("div");
				head.className = S.sourceHead;
				const name = document.createElement("span");
				name.textContent = item.label ?? item.provider;
				head.appendChild(name);
				const value = document.createElement("span");
				value.className = S.sourceError;
				value.setAttribute("data-slot", "quota-error");
				value.textContent = item.error === "no-credential"
					? dict("noCredential", { ref: item.message ?? "" })
					: dict("unavailable");
				head.appendChild(value);
				section.appendChild(head);
				block.appendChild(section);
			}
			const actions = document.createElement("div");
			actions.className = S.panelActions;
			const settings = document.createElement("button");
			settings.type = "button";
			settings.className = S.linkBtn;
			settings.setAttribute("data-slot", "panel-settings");
			settings.textContent = dict("settingsOpen");
			settings.addEventListener("click", () => {
				if (typeof data.onOpenSettings === "function") data.onOpenSettings();
			});
			actions.appendChild(settings);
			block.appendChild(actions);
			return block;
		}
		//#endregion

		// The stats bar's own layout is never rewritten (see `runSync`): 0.1.5's
		// `.bOPqQW_root` is a centered flex row that caps and clips nothing, and
		// the ≤ 0.1.4 row that did need an inline widening patch is far outside
		// the supported range.
		//#endregion

		//#region SessionCostMerge
		//#region provider grouping + display currency
		/** The provider a session model belongs to (`opencode-go/<id>` or bare). */
		function providerOfModel(model) {
			if (typeof model !== "string" || model === "") return "unknown";
			const slash = model.indexOf("/");
			return slash > 0 ? model.slice(0, slash) : "deepseek";
		}
		/** Display currency + conversion rate from the live config. */
		function displayCurrencyOf(data) {
			const currency = data.displayCurrency === "USD" ? "USD" : "CNY";
			// A live rate wins; the configured one is the fallback (and the last
			// resort is a sane constant, so the panel never renders NaN).
			const live = Number(data.fxRate);
			const manual = Number(data.usdCnyRate);
			const rate = Number.isFinite(live) && live > 0 ? live : (Number.isFinite(manual) && manual > 0 ? manual : 7.1);
			return { currency, rate, live: Number.isFinite(live) && live > 0 };
		}
		/** One row's cost in the display currency, or null when unpriced. */
		function rowMoneyOf(row, data) {
			const { currency, rate } = displayCurrencyOf(data);
			if (typeof row.cost === "number" && row.price !== null && row.price !== void 0) {
				return currency === "USD" ? row.cost / rate : row.cost;
			}
			const prices = catalogPriceOf(data.catalog, row.model);
			if (prices === null) return null;
			const usd = estimateUsd(row, prices);
			return currency === "USD" ? usd : usd * rate;
		}
		/** The session total in the display currency, across every provider. */
		function sessionTotal(data) {
			let total = 0;
			let priced = 0;
			for (const row of Array.isArray(data.models) ? data.models : []) {
				const money = rowMoneyOf(row, data);
				if (money === null) continue;
				total += money;
				priced += 1;
			}
			// A summary without per-model rows (older host, or a payload still in
			// flight) still carries the folded total: fall back to it rather than
			// showing an empty figure.
			if (priced === 0 && data.costError === null && typeof data.cost === "number" && Number.isFinite(data.cost)) {
				const { currency, rate } = displayCurrencyOf(data);
				return { amount: currency === "USD" ? data.cost / rate : data.cost, priced: 1, ...displayCurrencyOf(data) };
			}
			return { amount: total, priced, ...displayCurrencyOf(data) };
		}
		/** `¥1.2345` / `$0.1700` for a display-currency amount. */
		function moneyText(data, amount) {
			const { currency } = displayCurrencyOf(data);
			return `${currency === "USD" ? "$" : "¥"}${fmtCny(amount, 4)}`;
		}
		/**
		 * The USD figure behind a catalog estimate, for the row's parenthetical.
		 * Empty when the row is not estimated or the display currency is USD
		 * already (no point printing the same number twice).
		 */
		function estimatedUsdSuffix(row, data) {
			if (row.price !== null && row.price !== void 0) return "";
			const prices = catalogPriceOf(data.catalog, row.model);
			if (prices === null) return "";
			if (displayCurrencyOf(data).currency === "USD") return "";
			const usd = estimateUsd(row, prices);
			return Number.isFinite(usd) ? ` ($${fmtCny(usd, 2)})` : "";
		}
		/** Provider groups in configured order, each with its rows and readings. */
		function providerGroups(data) {
			const models = Array.isArray(data.models) ? data.models : [];
			let items = orderedItems(data);
			// The panel must not lose the balance when `/sources` has not answered
			// yet (or failed): the DeepSeek reading is also carried directly.
			if (items.length === 0 && data.balance !== null && data.balance !== void 0 && data.hasBalance === true) {
				items = [{
					id: "deepseek",
					provider: "deepseek",
					label: providerLabel("deepseek"),
					ok: true,
					kind: "balance",
					balance: { ...data.balance, total: data.totalValue ?? data.balance.total }
				}];
			}
			const labels = new Map();
			const providerOfSource = new Map();
			for (const source of Array.isArray(data.sourceOrder) ? data.sourceOrder : []) {
				if (source === null || typeof source !== "object") continue;
				const id = source.id ?? source.provider;
				labels.set(id, source.label || providerLabel(source.provider));
				providerOfSource.set(id, source.provider ?? id);
			}
			const order = [];
			const groups = new Map();
			const group = (id) => {
				if (!groups.has(id)) {
					groups.set(id, { id, label: labels.get(id) ?? providerLabel(id), rows: [], items: [] });
					order.push(id);
				}
				return groups.get(id);
			};
			// Sections are keyed by SOURCE id, so two accounts of one provider stay
			// two sections in the configured order instead of collapsing into one.
			for (const id of labels.keys()) group(id);
			// Model rows carry no account: attribute them to the FIRST source that
			// serves their provider (`deepseek-official` also matches `deepseek`).
			const firstSourceOf = new Map();
			for (const [id, provider] of providerOfSource) {
				if (!firstSourceOf.has(provider)) firstSourceOf.set(provider, id);
			}
			const sourceForModel = (raw) => {
				if (firstSourceOf.has(raw)) return firstSourceOf.get(raw);
				for (const [provider, id] of firstSourceOf) if (raw.startsWith(provider)) return id;
				return raw;
			};
			for (const row of models) group(sourceForModel(providerOfModel(row.model))).rows.push(row);
			for (const item of items) {
				const section = group(item.id ?? item.provider ?? "unknown");
				section.items.push(item);
				// The reading carries the source's configured display name, which
				// the config list may not have (or may have changed since).
				if (typeof item.label === "string" && item.label !== "") section.label = item.label;
			}
			return order.map((id) => groups.get(id));
		}
		/** The panel body: one section per provider, models and readings together. */
		function buildProviderSections(dict, data) {
			// One grid for the whole body: every row shares the same value column,
			// so the right edges line up across providers and row types. A grid
			// per section made each section compute its own column width, which is
			// exactly what looked misaligned.
			const grid = document.createElement("dl");
			grid.className = S.providerRows;
			grid.setAttribute("data-slot", "provider-grid");
			const nodes = [grid];
			const addRow = (label, value, warn, slot) => {
				const dt = document.createElement("dt");
				dt.textContent = label;
				dt.setAttribute("data-slot", "row-label");
				const dd = document.createElement("dd");
				dd.textContent = value;
				dd.setAttribute("data-slot", slot ?? "row-value");
				if (warn) dd.setAttribute("data-warn", "true");
				grid.appendChild(dt);
				grid.appendChild(dd);
			};
			const groups = providerGroups(data);
			const hasAnyRows = groups.some((group) => group.rows.length > 0);
			for (const group of groups) {
				const head = document.createElement("div");
				head.className = S.providerHead;
				head.setAttribute("data-provider", group.id);
				const name = document.createElement("span");
				name.className = S.providerName;
				name.textContent = group.label;
				head.appendChild(name);
				const balance = group.items.find((item) => item.kind === "balance" && item.ok === true);
				const quota = group.items.find((item) => item.kind === "quota" && item.ok === true);
				const failed = group.items.find((item) => item.ok === false);
				const total = document.createElement("span");
				total.className = S.providerTotal;
				if (quota !== void 0) total.textContent = quotaFigure(quota);
				else if (failed !== void 0) {
					total.textContent = failed.error === "no-credential" ? dict("noCredential", { ref: failed.message ?? "" }) : dict("unavailable");
					total.setAttribute("data-slot", "quota-error");
				}
				head.appendChild(total);
				grid.appendChild(head);
				// The "no token usage yet" placeholder belongs to the session, not
				// to every provider: show it once, and only when nothing priced.
				if (!hasAnyRows && group === groups[0]) addRow(dict("tooltipNoModels"), "—", false);
				for (const row of group.rows) {
					const money = rowMoneyOf(row, data);
					const modelName = row.model.includes("/") ? row.model.slice(row.model.indexOf("/") + 1) : row.model;
					// A list-price estimate keeps its `≈` marker even after the
					// display-currency conversion: it is not the bill.
					const estimated = row.price === null || row.price === void 0;
					addRow(modelName, money === null ? dict("unpriced") : `${estimated ? "≈" : ""}${moneyText(data, money)}${estimatedUsdSuffix(row, data)}`, money === null);
				}
				if (balance !== void 0) {
					const total = numOrNull(balance.balance?.total);
					addRow(dict("tooltipBalance"), `${dict("currencySymbol")}${fmtCny(total, 2)}`, total !== null && total < (data.lowBalanceThreshold ?? DEFAULT_LOW_BALANCE_CNY), "panel-balance");
					if (numOrNull(balance.balance?.toppedUp) !== null) addRow(dict("tooltipToppedUp"), `${dict("currencySymbol")}${fmtCny(balance.balance.toppedUp, 2)}`);
					if (numOrNull(balance.balance?.granted) !== null) addRow(dict("tooltipGranted"), `${dict("currencySymbol")}${fmtCny(balance.balance.granted, 2)}`);
				}
				if (quota !== void 0) {
					for (const key of ["rolling", "weekly", "monthly"]) {
						const window = quota.windows?.[key];
						if (window === void 0) continue;
						// The percentage is the plan's own unit; the dollars are the
						// derived display cap, so both belong on the line.
						const parts = [`${Math.round(window.percent)}%`];
						if (numOrNull(window.usedUsd) !== null && numOrNull(window.limitUsd) !== null) {
						parts.push(`$${fmtCny(window.usedUsd, 2)} / $${fmtCny(window.limitUsd, 0)}`);
						}
						// The 5-hour window resets within the day; the weekly/monthly
						// ones need the date to be readable.
						const reset = resetTimeOf(window, key !== "rolling");
						if (reset !== "") parts.push(dict("quotaResets", { time: reset }));
						addRow(dict("quota" + key[0].toUpperCase() + key.slice(1)), parts.join(" · "), false, "quota-" + key);
					}
				}
			}
			// The Settings shortcut belongs under the update row (see
			// buildMergeNode's foot), not at the end of the readings.
			return nodes;
		}
		//#endregion

		//#region settings section
		/** Client-side provider catalog: what "添加来源" can add, and its defaults. */
		const SOURCE_CATALOG = {
			deepseek: {
				label: "DeepSeek",
				apiKeyEnv: "DEEPSEEK_API_KEY",
				baseURL: "https://api.deepseek.com"
			},
			"opencode-go": {
				label: "OpenCode GO",
				apiKeyEnv: "OPENCODE_API_KEY",
				baseURL: "https://opencode.ai/zen/go",
				windowLimits: true
			},
			// Plain Bearer balance APIs; the credential reference is only the
			// default, a source may point at any other reference.
			siliconflow: {
				label: "SiliconFlow",
				apiKeyEnv: "SILICONFLOW_API_KEY",
				baseURL: "https://api.siliconflow.cn/v1"
			},
			moonshot: {
				label: "Moonshot / Kimi",
				apiKeyEnv: "MOONSHOT_API_KEY",
				baseURL: "https://api.moonshot.ai/v1"
			},
			openrouter: {
				label: "OpenRouter",
				apiKeyEnv: "OPENROUTER_API_KEY",
				baseURL: "https://openrouter.ai/api/v1"
			}
		};
		/** Provider display label, falling back to the raw id. */
		function providerLabel(provider) {
			return SOURCE_CATALOG[provider]?.label ?? provider;
		}
		/** A free instance id for a provider (the provider id, then `-2`, `-3`…). */
		function freeSourceId(list, provider) {
			if (!list.some((source) => source.id === provider)) return provider;
			let index = 2;
			while (list.some((source) => source.id === `${provider}-${index}`)) index += 1;
			return `${provider}-${index}`;
		}
		/**
		 * The Settings section (also rendered by the panel's fallback overlay):
		 * the ordered source list, each row's credential/endpoint overrides, the
		 * GO window caps, and the quota display mode. Every edit writes through
		 * the shared config form (`configStore.set`), so it lands in the plugin's
		 * profile entry like the threshold always did.
		 */
		function SessionCostSettings(props = {}) {
			const dict = typeof props.t === "function" ? props.t : (key) => zh[key] ?? key;
			const config = react.useSyncExternalStore(configStore.subscribe, configStore.getSnapshot);
			// Optimistic list: ↑/↓ must move immediately instead of waiting for a
			// settings round trip per click (the write still lands, debounced).
			// The draft is dropped once the host confirms it, or on failure so
			// the stored order is what the user sees.
			const snapshotSources = config.balanceSources;
			const [draft, setDraft] = react.useState(null);
			const writeTimerRef = react.useRef(null);
			const sources = draft ?? snapshotSources;
			const [pending, setPending] = react.useState("");
			const commit = (next) => {
				setDraft(next);
				// Publish immediately: the merge reads order/window/display/
				// threshold from this list, so the pill follows the edit at once
				// instead of waiting for the settings round trip.
				setOptimisticSources(next);
				if (writeTimerRef.current !== null) window.clearTimeout(writeTimerRef.current);
				writeTimerRef.current = window.setTimeout(() => {
					writeTimerRef.current = null;
					const writing = next;
					Promise.resolve(configStore.set({ balanceSources: writing }))
						.catch(() => void 0)
						.finally(() => {
							setDraft((current) => (current === writing ? null : current));
							setOptimisticSources(null);
						});
				}, 200);
			};
			react.useEffect(() => () => {
				if (writeTimerRef.current !== null) {
					window.clearTimeout(writeTimerRef.current);
					writeTimerRef.current = null;
				}
				setOptimisticSources(null);
			}, []);
			// The effective rate table (defaults + overrides) comes from the host,
			// so the editor never has to duplicate the pricing table.
			const [priceRows, setPriceRows] = react.useState(null);
			/** Two tabs inside the section: sources + currency, and model prices. */
			const [tab, setTab] = react.useState("sources");
			react.useEffect(() => {
				let alive = true;
				fetchJson("/api/session-cost/pricing")
					.then((payload) => {
						if (alive) setPriceRows(Array.isArray(payload?.models) ? payload.models : []);
					})
					.catch(() => {
						// Keep the table hidden when the host does not answer.
					});
				return () => { alive = false; };
			}, []);
			/** Write one rate into the `pricing` override table. */
			const commitPrice = (row, key, raw) => {
				const value = Number(raw);
				const rates = { ...row.rates, [key]: Number.isFinite(value) && value >= 0 ? value : row.rates[key] };
				configStore.set({ pricing: { ...(config.pricing ?? {}), [row.id]: rates } });
			};
			// The gateway catalog (USD per 1M) for subscription models; the
			// overrides live in their own table so the two units never mix.
			const [catalogRows, setCatalogRows] = react.useState(null);
			react.useEffect(() => {
				let alive = true;
				fetchJson("/api/session-cost/catalog")
					.then((payload) => {
						if (!alive) return;
						const table = {};
						for (const item of Array.isArray(payload?.items) ? payload.items : []) {
							if (item?.ok !== true || item.models === null || typeof item.models !== "object") continue;
							for (const [id, rates] of Object.entries(item.models)) table[id] = rates;
						}
						setCatalogRows(Object.keys(table).sort((left, right) => left.localeCompare(right)).map((id) => ({ id, rates: table[id] })));
					})
					.catch(() => { /* keep the group hidden */ });
				return () => { alive = false; };
			}, []);
			const mergedCatalogRows = (catalogRows ?? []).map((row) => ({
				id: row.id,
				rates: { ...row.rates, ...((config.catalogPricing ?? {})[row.id] ?? {}) }
			}));
			const commitCatalogPrice = (row, key, raw) => {
				const value = Number(raw);
				const rates = { ...row.rates, [key]: Number.isFinite(value) && value >= 0 ? value : row.rates[key] };
				configStore.set({ catalogPricing: { ...(config.catalogPricing ?? {}), [row.id]: rates } });
			};
			const patchSource = (index, patch) => {
				commit(sources.map((source, at) => (at === index ? { ...source, ...patch } : source)));
			};
			const move = (index, delta) => {
				const target = index + delta;
				if (target < 0 || target >= sources.length) return;
				const next = sources.slice();
				const [item] = next.splice(index, 1);
				next.splice(target, 0, item);
				commit(next);
			};
			const available = Object.keys(SOURCE_CATALOG).filter((provider) => provider !== "");
			const chosen = available.includes(pending) ? pending : (available[0] ?? "");
			const add = () => {
				if (chosen === "") return;
				const catalog = SOURCE_CATALOG[chosen];
				commit(sources.concat([{
					id: freeSourceId(sources, chosen),
					provider: chosen,
					enabled: true,
					label: "",
					apiKeyEnv: "",
					baseURL: "",
					windowLimits: normalizeWindowLimits(void 0)
				}]));
			};
			// Text fields commit on blur/Enter: writing per keystroke would push a
			// settings revision on every character and fight the field itself.
			const commitText = (index, field) => (event) => {
				const value = typeof event?.target?.value === "string" ? event.target.value : "";
				patchSource(index, { [field]: value.trim() });
			};
			const onEnter = (event) => {
				if (event?.key === "Enter" && typeof event?.currentTarget?.blur === "function") event.currentTarget.blur();
			};
			const commitLimit = (index, key) => (event) => {
				const value = Number(event?.target?.value);
				const limits = { ...normalizeWindowLimits(sources[index]?.windowLimits) };
				limits[key] = positiveOr(value, DEFAULT_WINDOW_LIMITS[key]);
				patchSource(index, { windowLimits: limits });
			};
			const rows = sources.map((source, index) => {
				const catalog = SOURCE_CATALOG[source.provider] ?? {};
				return react_jsx_runtime.jsxs("div", {
					className: S.srcCard,
					"data-src-row": source.id,
					children: [
						react_jsx_runtime.jsxs("div", {
							className: S.srcHead,
							children: [
								react_jsx_runtime.jsx("input", {
									type: "checkbox",
									checked: source.enabled !== false,
									"aria-label": providerLabel(source.provider),
									onChange: () => patchSource(index, { enabled: source.enabled === false })
								}),
								react_jsx_runtime.jsx("span", {
									className: S.srcName,
									children: `${source.label || providerLabel(source.provider)}${source.enabled === false ? " (隐藏)" : ""}`
								}),
								react_jsx_runtime.jsx("button", {
									type: "button",
									className: S.iconBtn,
									disabled: index === 0,
									"aria-label": dict("settingsUp"),
									title: dict("settingsUp"),
									onClick: () => move(index, -1),
									children: "↑"
								}),
								react_jsx_runtime.jsx("button", {
									type: "button",
									className: S.iconBtn,
									disabled: index === sources.length - 1,
									"aria-label": dict("settingsDown"),
									title: dict("settingsDown"),
									onClick: () => move(index, 1),
									children: "↓"
								}),
								react_jsx_runtime.jsx("button", {
									type: "button",
									className: S.iconBtn,
									"aria-label": dict("settingsRemove"),
									title: dict("settingsRemove"),
									onClick: () => commit(sources.filter((_, at) => at !== index)),
									children: "×"
								})
							]
						}),
						react_jsx_runtime.jsxs("div", {
							className: S.field,
							children: [
								react_jsx_runtime.jsx("span", { children: dict("settingsLabel") }),
								react_jsx_runtime.jsx("input", {
									type: "text",
									className: S.input,
									defaultValue: source.label,
									placeholder: providerLabel(source.provider),
									onBlur: commitText(index, "label"),
									onKeyDown: onEnter
								}),
								react_jsx_runtime.jsx("span", { children: dict("settingsApiKeyEnv") }),
								react_jsx_runtime.jsx("input", {
									type: "text",
									className: S.input,
									defaultValue: source.apiKeyEnv,
									placeholder: catalog.apiKeyEnv ?? "",
									onBlur: commitText(index, "apiKeyEnv"),
									onKeyDown: onEnter
								}),
								react_jsx_runtime.jsx("span", { children: dict("settingsBaseURL") }),
								react_jsx_runtime.jsx("input", {
									type: "text",
									className: S.input,
									defaultValue: source.baseURL,
									placeholder: catalog.baseURL ?? "",
									onBlur: commitText(index, "baseURL"),
									onKeyDown: onEnter
								})
							]
						}),
						catalog.windowLimits === true ? react_jsx_runtime.jsxs("div", {
							className: S.field,
							children: [
								react_jsx_runtime.jsx("span", { children: dict("settingsDisplay") }),
								react_jsx_runtime.jsxs("select", {
									className: S.select,
									value: source.display,
									onChange: (event) => patchSource(index, { display: event.target.value === "cost" ? "cost" : "percent" }),
									children: [
										react_jsx_runtime.jsx("option", { value: "percent", children: dict("displayPercent") }),
										react_jsx_runtime.jsx("option", { value: "cost", children: dict("displayCost") })
									]
								}),
								react_jsx_runtime.jsx("span", { children: dict("settingsWindow") }),
								react_jsx_runtime.jsxs("select", {
									className: S.select,
									value: source.window,
									onChange: (event) => patchSource(index, { window: event.target.value }),
									children: [
										react_jsx_runtime.jsx("option", { value: "worst", children: dict("windowWorst") }),
										react_jsx_runtime.jsx("option", { value: "rolling", children: dict("windowRolling") }),
										react_jsx_runtime.jsx("option", { value: "weekly", children: dict("windowWeekly") }),
										react_jsx_runtime.jsx("option", { value: "monthly", children: dict("windowMonthly") })
									]
								}),
								react_jsx_runtime.jsx("span", { children: dict("settingsWarnPercent") }),
								react_jsx_runtime.jsxs("div", {
									className: S.addRow,
									children: [
										react_jsx_runtime.jsx("input", {
											type: "number",
											min: "0",
											max: "100",
											step: "1",
											className: S.input,
											"aria-label": dict("settingsWarnPercent"),
											defaultValue: String(source.threshold),
											onBlur: (event) => {
												const value = Number(event?.target?.value);
												patchSource(index, { threshold: Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 80 });
											},
											onKeyDown: onEnter
										}),
										react_jsx_runtime.jsx("span", { className: S.hint, children: "%" })
									]
								}),
								react_jsx_runtime.jsx("span", { children: dict("settingsLimits") }),
								react_jsx_runtime.jsxs("div", {
									className: S.addRow,
									children: ["rolling", "weekly", "monthly"].map((key) => react_jsx_runtime.jsx("input", {
										key,
										type: "number",
										min: "1",
										step: "1",
										className: S.input,
										defaultValue: String(normalizeWindowLimits(source.windowLimits)[key]),
										"aria-label": `${dict("settingsLimits")} ${key}`,
										onBlur: commitLimit(index, key),
										onKeyDown: onEnter
									}, key))
								})
							]
						}) : null,
						source.provider === "deepseek" ? react_jsx_runtime.jsxs("div", {
							className: S.field,
							children: [
								react_jsx_runtime.jsx("span", { children: dict("settingsThreshold") }),
								react_jsx_runtime.jsxs("div", {
									className: S.addRow,
									children: [
										react_jsx_runtime.jsx("input", {
											type: "number",
											min: "0",
											step: "1",
											className: S.input,
											"aria-label": dict("settingsThreshold"),
											title: dict("settingsThresholdHint"),
											defaultValue: String(config.lowBalanceThreshold),
											onBlur: (event) => configStore.set({ lowBalanceThreshold: sanitizeThreshold(event?.target?.value) }),
											onKeyDown: onEnter
										}),
										react_jsx_runtime.jsx("span", { className: S.hint, children: dict("settingsThresholdUnit") })
									]
								})
							]
						}) : null
					]
				}, source.id);
			});
			return react_jsx_runtime.jsxs("div", {
				className: S.settings,
				children: [
					react_jsx_runtime.jsxs("div", {
						className: S.tabs,
						children: [
							react_jsx_runtime.jsx("button", {
								type: "button",
								className: S.tab,
								"data-active": tab === "sources" ? "true" : "false",
								onClick: () => setTab("sources"),
								children: dict("tabSources")
							}),
							react_jsx_runtime.jsx("button", {
								type: "button",
								className: S.tab,
								"data-active": tab === "prices" ? "true" : "false",
								onClick: () => setTab("prices"),
								children: dict("tabPrices")
							})
						]
					}),
					tab === "sources" ? react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
					react_jsx_runtime.jsx("div", { className: S.settingsIntro, children: dict("settingsIntro") }),
					// The one global reading: what currency the totals are shown in.
					// Stored rates stay per provider; only the estimate conversion
					// uses the rate below.
					react_jsx_runtime.jsxs("div", {
						className: S.field,
						children: [
							react_jsx_runtime.jsx("span", { children: dict("settingsCurrency") }),
							react_jsx_runtime.jsxs("select", {
								className: S.select,
								value: config.displayCurrency,
								onChange: (event) => configStore.set({ displayCurrency: event.target.value === "USD" ? "USD" : "CNY" }),
								children: [
									react_jsx_runtime.jsx("option", { value: "CNY", children: dict("currencyCny") }),
									react_jsx_runtime.jsx("option", { value: "USD", children: dict("currencyUsd") })
								]
							}),
							react_jsx_runtime.jsx("span", { children: dict("settingsRate") }),
							react_jsx_runtime.jsx("input", {
								type: "number",
								min: "0.1",
								step: "0.01",
								className: S.input,
								defaultValue: String(config.usdCnyRate),
								onBlur: (event) => configStore.set({ usdCnyRate: positiveOr(event?.target?.value, 7.1) }),
								onKeyDown: onEnter
							})
						]
					}),
					react_jsx_runtime.jsx("div", { className: S.hint, children: dict("settingsRateHint") }),
					rows.length === 0 ? react_jsx_runtime.jsx("div", { className: S.hint, children: dict("settingsEmpty") }) : null,
					...rows
					] }) : null,
					tab === "prices" ? react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
					// Per-model rates, grouped by the provider that owns them.
					react_jsx_runtime.jsx("div", { className: S.settingsIntro, children: dict("settingsPrices") }),
					react_jsx_runtime.jsx("div", { className: S.hint, children: dict("priceHint") }),
					react_jsx_runtime.jsx("div", { className: S.priceGroup, children: dict("priceGroupDeepseek") }),
					priceRows === null ? null : react_jsx_runtime.jsxs("div", {
						className: S.priceRow,
						children: [
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: "" }),
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: dict("priceInput") }),
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: dict("priceCacheRead") }),
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: dict("priceCacheWrite") }),
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: dict("priceOutput") })
						]
					}),
					...(priceRows ?? []).map((row) => react_jsx_runtime.jsxs("div", {
						className: S.priceRow,
						"data-price-row": row.id,
						children: [
							react_jsx_runtime.jsx("span", { className: S.priceName, title: row.id, children: row.id }),
							...["input", "cacheRead", "cacheWrite", "output"].map((key) => react_jsx_runtime.jsx("input", {
								type: "number",
								min: "0",
								step: "0.001",
								className: S.priceInput,
								defaultValue: String(row.rates[key]),
								"aria-label": `${row.id} ${key}`,
								onBlur: (event) => commitPrice(row, key, event?.target?.value),
								onKeyDown: onEnter
							}, key))
						]
					}, row.id)),
					react_jsx_runtime.jsx("div", { className: S.priceGroup, children: dict("priceGroupGo") }),
					mergedCatalogRows.length === 0 ? null : react_jsx_runtime.jsxs("div", {
						className: S.priceRow,
						children: [
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: "" }),
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: dict("priceInput") }),
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: dict("priceCacheRead") }),
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: dict("priceCacheWrite") }),
							react_jsx_runtime.jsx("span", { className: S.priceHead, children: dict("priceOutput") })
						]
					}),
					...mergedCatalogRows.map((row) => react_jsx_runtime.jsxs("div", {
						className: S.priceRow,
						"data-price-row": "catalog:" + row.id,
						children: [
							react_jsx_runtime.jsx("span", { className: S.priceName, title: row.id, children: row.id }),
							...["input", "cacheRead", "cacheWrite", "output"].map((key) => react_jsx_runtime.jsx("input", {
								type: "number",
								min: "0",
								step: "0.001",
								className: S.priceInput,
								defaultValue: String(row.rates[key]),
								"aria-label": row.id + " " + key,
								onBlur: (event) => commitCatalogPrice(row, key, event?.target?.value),
								onKeyDown: onEnter
							}, key))
						]
					}, row.id))
					] }) : null,
					tab === "sources" ? react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, { children: [
					react_jsx_runtime.jsxs("div", {
						className: S.addRow,
						children: [
							react_jsx_runtime.jsx("select", {
								className: S.select,
								value: chosen,
								onChange: (event) => setPending(event.target.value),
								children: available.map((provider) => react_jsx_runtime.jsx("option", { value: provider, children: providerLabel(provider) }, provider))
							}),
							react_jsx_runtime.jsx("button", {
								type: "button",
								className: S.linkBtn,
								onClick: add,
								children: dict("settingsAdd")
							})
						]
					})					] }) : null

				]
			});
		}
		/** The client context, captured by `apply` for the Settings shortcut. */
		let clientCtx = null;
		//#region optimistic source list
		/**
		 * The settings page's in-flight source list, shared module-wide.
		 *
		 * Without it the panel only sees the Host-confirmed list, so a reorder
		 * (or a window/threshold change) appeared to do nothing until the write
		 * round-tripped — and the panel's own data comes from `/sources`, which
		 * refreshes on a five-minute timer. The settings page publishes its
		 * optimistic list here, the merge subscribes, and the confirmed config
		 * takes over again once the write settles.
		 */
		let optimisticSources = null;
		const optimisticListeners = new Set();
		function setOptimisticSources(next) {
			optimisticSources = next;
			for (const listener of [...optimisticListeners]) {
				try { listener(); } catch { /* contained: never break the fan-out */ }
			}
		}
		function subscribeOptimisticSources(listener) {
			optimisticListeners.add(listener);
			return () => { optimisticListeners.delete(listener); };
		}
		function getOptimisticSources() {
			return optimisticSources;
		}
		//#endregion
		/**
		 * Best-effort "open Settings on this section".
		 *
		 * DSH exposes no public navigation API for the Settings modal (the
		 * `openSettings(sectionId)` prop only reaches the `settings.notice` /
		 * `settings.launcher` seats, which are single-occupant and already taken
		 * by shipped UI). What it does leave reachable is the shell's store
		 * handle on the `sidebar.settings` registration, whose actions include
		 * `openSection`. That is undocumented surface, so this is guarded and
		 * returns false on any mismatch — the caller then shows its own overlay.
		 * @param sectionId - our `settings.section` id.
		 * @returns whether the host's panel was opened.
		 */
		function openSettingsSection(sectionId) {
			try {
				const entries = clientCtx?.slots?.entries?.("sidebar.settings") ?? [];
				for (const entry of entries) {
					const store = entry?.store;
					if (store === null || store === void 0) continue;
					const instance = typeof store.create === "function" ? store.create() : store;
					const actions = instance?.actions ?? store.actions;
					if (typeof actions?.openSection === "function") {
						actions.openSection(sectionId);
						return true;
					}
				}
			} catch {
				// Unsupported host shape: fall through to the local overlay.
			}
			return false;
		}
		//#endregion

		/**
		 * The conversation-bottom stats-bar merge (the only display mode since
		 * 0.1.5; the standalone bar was removed). Renders a hidden anchor in
		 * the composer dock and appends the cost/balance segments INTO the
		 * built-in stats bar, which may mount after this component does.
		 * @param props - `useSession`/`useProjection` from the slot runtime and
		 *   `t` bound by the slot runtime locale seat.
		 */
		function SessionCostMerge({ useSession, useProjection, t }) {
			const dict = t !== void 0 ? t : (key) => zh[key] ?? key;
			const sessionId = useSession((snapshot) => snapshot.sessionId);
			const tokenUsage = useProjection("tokenUsage");

			const [summary, setSummary] = react.useState(null);
			const [balance, setBalance] = react.useState(null);
			const [summaryError, setSummaryError] = react.useState(null);
			const [balanceError, setBalanceError] = react.useState(null);
			// `sources` is the full ordered payload from `/sources`; `balance` and
			// `balanceError` are the DeepSeek projection the readings grid and the
			// pill already know how to render.
			const [sources, setSources] = react.useState(null);
			// List-price table for subscription routes (USD per 1M tokens), used
			// only to explain an otherwise-未计价 model row.
			const [catalog, setCatalog] = react.useState(null);
			/** Live USD/CNY rate; null falls back to the configured rate. */
			const [fxRate, setFxRate] = react.useState(null);
			const [credentialRefName, setCredentialRefName] = react.useState("");
			// Fallback editor overlay, used when the host exposes no way to open
			// its Settings panel on our section (see `openSettingsSection`).
			const [settingsOpen, setSettingsOpen] = react.useState(false);
			const [refreshing, setRefreshing] = react.useState(false);
			const [justRefreshed, setJustRefreshed] = react.useState(null);
			// Panel open state, owned by React so it survives a merge-node
			// rebuild: the node is patched in place while its shape is stable,
			// but a shape change (a balance appearing, a segment erroring)
			// replaces it, and the replacement must re-open the same panel.
			const [panelOpen, setPanelOpen] = react.useState(false);
			const summaryLoaderRef = react.useRef(null);
			const sourcesLoaderRef = react.useRef(null);
			const debounceRef = react.useRef(null);
			if (summaryLoaderRef.current === null) summaryLoaderRef.current = createLoader();
			if (sourcesLoaderRef.current === null) sourcesLoaderRef.current = createLoader();

			const loadSummary = react.useCallback(async () => {
				if (sessionId === void 0 || sessionId === null || sessionId === "") return false;
				const seq = summaryLoaderRef.current.start();
				try {
					const payload = await fetchJson(`/api/session-cost/summary?session=${encodeURIComponent(sessionId)}`);
					if (summaryLoaderRef.current.isCurrent(seq)) {
						setSummary(payload);
						setSummaryError(null);
					}
					return true;
				} catch (err) {
					if (summaryLoaderRef.current.isCurrent(seq)) setSummaryError(err instanceof Error ? err.message : String(err));
					return false;
				}
			}, [sessionId]);

			const loadSources = react.useCallback(async (force = false) => {
				const seq = sourcesLoaderRef.current.start();
				try {
					const payload = await fetchJson(`/api/session-cost/sources${force ? "?refresh=1" : ""}`);
					if (!sourcesLoaderRef.current.isCurrent(seq)) return false;
					const items = Array.isArray(payload?.items) ? payload.items : [];
					setSources(items);
					const deepseek = items.find((item) => item !== null && typeof item === "object" && item.provider === "deepseek");
					if (deepseek === void 0) {
						setBalance(null);
						setBalanceError(null);
						setCredentialRefName("");
					} else if (deepseek.ok === true) {
						setBalance({ ok: true, balance: deepseek.balance, fetchedAt: payload.updatedAt });
						setBalanceError(null);
						setCredentialRefName("");
					} else {
						setBalance(null);
						setBalanceError(deepseek.error ?? "unavailable");
						setCredentialRefName(deepseek.error === "no-credential" ? deepseek.message ?? "" : "");
					}
					return true;
				} catch (err) {
					if (sourcesLoaderRef.current.isCurrent(seq)) {
						setSources(null);
						setBalanceError("unavailable");
					}
					return false;
				}
			}, []);

			const loadCatalog = react.useCallback(async (force = false) => {
				try {
					const payload = await fetchJson(`/api/session-cost/catalog${force ? "?refresh=1" : ""}`);
					const table = {};
					for (const item of Array.isArray(payload?.items) ? payload.items : []) {
						if (item?.ok !== true || item.models === null || typeof item.models !== "object") continue;
						for (const [id, prices] of Object.entries(item.models)) table[id] = prices;
					}
					setCatalog(table);
				} catch {
					// The catalog is an optional extra: keep the rows 未计价.
				}
			}, []);

			const loadFx = react.useCallback(async (force = false) => {
				try {
					const payload = await fetchJson(`/api/session-cost/fx${force ? "?refresh=1" : ""}`);
					const rate = Number(payload?.rate);
					setFxRate(payload?.ok === true && Number.isFinite(rate) && rate > 0 ? rate : null);
				} catch {
					// Keep the configured fallback.
					setFxRate(null);
				}
			}, []);

			const refreshAll = react.useCallback(async () => {
				setRefreshing(true);
				try {
					// The balance endpoint serves a 2-minute cache; the manual
					// refresh must force an upstream query, otherwise the numbers
					// (and the tooltip timestamp) never change and the button
					// looks dead. Only announce "updated" when both fetches
					// actually succeeded — failures already render their own
					// error states.
					const [summaryOk, sourcesOk] = await Promise.all([loadSummary(), loadSources(true), loadCatalog(true), loadFx(true)]);
					if (summaryOk && sourcesOk) setJustRefreshed(Date.now());
				} finally {
					setRefreshing(false);
				}
			}, [loadSummary, loadSources]);

			// Initial load + interval + visibility refetch while mounted.
			react.useEffect(() => {
				loadSummary();
				loadSources();
				loadCatalog();
				loadFx();
				const summaryTimer = window.setInterval(loadSummary, 30 * 1000);
				const sourcesTimer = window.setInterval(loadSources, 5 * 60 * 1000);
				const onVisible = () => {
					if (document.visibilityState === "visible") {
						loadSummary();
						loadSources();
					}
				};
				document.addEventListener("visibilitychange", onVisible);
				return () => {
					window.clearInterval(summaryTimer);
					window.clearInterval(sourcesTimer);
					document.removeEventListener("visibilitychange", onVisible);
				};
			}, [loadSummary, loadSources, loadCatalog, loadFx]);

			// Refetch the cost summary shortly after the client-side token
			// projection moves (a turn finished), debounced.
			react.useEffect(() => {
				if (tokenUsage === void 0 || tokenUsage === null) return;
				if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
				debounceRef.current = window.setTimeout(() => {
					debounceRef.current = null;
					loadSummary();
				}, 500);
				return () => {
					if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
				};
			}, [tokenUsage, loadSummary]);

			// Fade the "updated" confirmation out shortly after a manual refresh.
			react.useEffect(() => {
				if (justRefreshed === null) return;
				const timer = window.setTimeout(() => setJustRefreshed(null), 2500);
				return () => window.clearTimeout(timer);
			}, [justRefreshed]);

			// Low-balance threshold, owned by the panel's own field (it used to
			// be a card in 设置 → 插件 → 插件配置).
			const config = react.useSyncExternalStore(configStore.subscribe, configStore.getSnapshot);
			const lowBalanceThreshold = config.lowBalanceThreshold;
			// A content signature for the source list: the merge reads order,
			// enabled flags, display/window/threshold and labels from the live
			// config, so a settings edit must re-push the node (the payload alone
			// only changes every five minutes).
			const sourceSignature = react.useMemo(
				() => config.balanceSources.map((source) => `${source.id}:${source.enabled}:${source.display}:${source.window}:${source.threshold}:${source.label}`).join("|"),
				[config.balanceSources]
			);
			// The settings page's in-flight list, when it has one: the pill must
			// follow the edit the user just made, not the last confirmed write.
			const optimisticSources = react.useSyncExternalStore(subscribeOptimisticSources, getOptimisticSources);
			const anchorRef = react.useRef(null);
			const dictRef = react.useRef(dict);
			dictRef.current = dict;
			// React owns "is the panel open"; the DOM adapts on the next render.
			// The setter's identity is stable, so the data-push effect below can
			// depend on `panelOpen` alone.
			const togglePanel = react.useCallback((open) => setPanelOpen(open !== true), []);
			const openSettings = react.useCallback(() => {
				// Preferred: the host's own Settings panel, on our section. The
				// fallback renders the same editor in a local overlay, so the
				// button is never dead on a host without that seam.
				if (!openSettingsSection(SETTINGS_NS)) setSettingsOpen(true);
			}, []);

			const cost = summary !== null && summary.ok === true ? numOrNull(summary.cost) : null;
			const models = summary !== null && Array.isArray(summary.models) ? summary.models : [];
			const bal = balance !== null && balance.ok === true ? balance.balance : null;
			const totalValue = bal === null ? null : numOrNull(bal.total);
			const hasBalance = totalValue !== null;

			// Keep a hidden anchor in the dock and append the cost/balance
			// segments INTO the built-in stats bar's DOM (see
			// `startStatsRowObserver` for how the late-appearing bar is tracked,
			// why the observer must span a subtree and re-arm itself, and how the
			// reading survives a session where DSH renders no bar at all).
			//
			// The bar's own styles are left alone: 0.1.5's `.bOPqQW_root` is a
			// centered flex row (`width:100%`, `max-width:748px`, `gap:12px`,
			// no overflow clipping), so an appended segment is simply a third
			// item in that group and the row is wide enough to hold it.
			//
			// Installed ONCE per mount, with the data pushed in by the effect
			// below: reinstalling on every poll used to tear the merge node down
			// and rebuild it (closing an open panel on each 30 s refresh) and it
			// masked the fact that a disarmed observer never came back.
			// One STABLE state object, refreshed in place on every render. The
			// merge node now outlives many renders (it is patched in place), and
			// its handlers read `onToggle`/`onRefresh` from this object at CLICK
			// time — replacing the object would freeze them on whichever render
			// happened to build the node (a refresh button bound to a stale
			// session, a toggle driving an unmounted component).
			const mergeRef = react.useRef(null);
			const mergeInputRef = react.useRef(null);
			if (mergeInputRef.current === null) mergeInputRef.current = {};
			const input = mergeInputRef.current;
			input.cost = cost;
			input.models = models;
			input.balance = bal;
			input.totalValue = totalValue;
			input.hasBalance = hasBalance;
			input.costError = summaryError;
			input.balanceError = balanceError;
			input.balanceRef = credentialRefName === "" ? null : { message: credentialRefName };
			input.sources = sources;
			input.catalog = mergeCatalog(catalog, config.catalogPricing);
			input.displayCurrency = config.displayCurrency;
			input.usdCnyRate = config.usdCnyRate;
			input.fxRate = fxRate;
			input.sourceOrder = optimisticSources ?? config.balanceSources;
			input.refreshing = refreshing;
			input.justRefreshed = justRefreshed;
			input.lowBalanceThreshold = lowBalanceThreshold;
			input.open = panelOpen;
			input.onToggle = togglePanel;
			input.onRefresh = refreshAll;
			// The panel's threshold field writes straight into the plugin's
			// config form (entry `session-cost` — the value is durable, it just
			// has a new editor). Reading `configStore` here rather than capturing
			// a value keeps the write correct across renders, and the field's own
			// change handler reads this function at event time.
			input.onOpenSettings = openSettings;
			input.summary = summary;
			react.useEffect(() => {
				const handle = startStatsRowObserver(anchorRef.current, () => buildMergeNode(dictRef.current, mergeInputRef.current));
				mergeRef.current = handle;
				// Push straight from the stores, not from React's render cycle:
				// the merge node lives outside React (it is appended into the
				// built-in stats bar), and a settings edit only reached it when
				// some unrelated state happened to re-render this component —
				// which is why the pill needed a page refresh. Reading the live
				// config here also means order/display/window/threshold apply
				// even if the settings page is the only thing that re-rendered.
				const pushFromStores = () => {
					const input = mergeInputRef.current;
					input.sourceOrder = getOptimisticSources() ?? configStore.getSnapshot().balanceSources;
					if (mergeRef.current !== null) mergeRef.current.sync();
				};
				// A source added in Settings has no reading yet: refetch shortly
				// after a confirmed config change so it appears right away instead
				// of on the five-minute timer.
				let refetch = null;
				const onConfigChange = () => {
					pushFromStores();
					if (refetch !== null) window.clearTimeout(refetch);
					refetch = window.setTimeout(() => {
						refetch = null;
						loadSources();
					}, 500);
				};
				const offOptimistic = subscribeOptimisticSources(pushFromStores);
				const offConfig = configStore.subscribe(onConfigChange);
				return () => {
					offOptimistic();
					offConfig();
					if (refetch !== null) window.clearTimeout(refetch);
					mergeRef.current = null;
					handle.dispose();
				};
			}, []);
			react.useEffect(() => {
				const handle = mergeRef.current;
				if (handle !== null) handle.sync();
			}, [dict, lowBalanceThreshold, summary, balance, summaryError, balanceError, refreshing, justRefreshed, panelOpen, sources, sourceSignature, optimisticSources, catalog, config.catalogPricing, fxRate, config.displayCurrency, config.usdCnyRate]);

			// The merge effect writes into the stats row; this anchor is the
			// React-visible presence marker (display:none).
			return react_jsx_runtime.jsxs(react_jsx_runtime.Fragment, {
				children: [
					react_jsx_runtime.jsx("div", {
						ref: anchorRef,
						className: S.anchor,
						"data-session-cost-anchor": ""
					}),
					settingsOpen ? react_jsx_runtime.jsx("div", {
						className: S.overlay,
						onClick: (event) => {
							if (event.target === event.currentTarget) setSettingsOpen(false);
						},
						children: react_jsx_runtime.jsxs("div", {
							className: S.overlayCard,
							role: "dialog",
							"aria-modal": "true",
							"aria-label": dict("settingsTitle"),
							children: [
								react_jsx_runtime.jsxs("div", {
									className: S.overlayHead,
									children: [
										react_jsx_runtime.jsx("span", { className: S.overlayTitle, children: dict("settingsTitle") }),
										react_jsx_runtime.jsx("button", {
											type: "button",
											className: S.iconBtn,
											"aria-label": dict("settingsRemove"),
											onClick: () => setSettingsOpen(false),
											children: "×"
										})
									]
								}),
								react_jsx_runtime.jsx(SessionCostSettings, {})
							]
						})
					}) : null
				]
			});
		}
		//#endregion

		//#region plugin body
		/**
		 * Profile entry id this plugin's form is keyed by. DSH 0.2.0 replaced
		 * the plugin-owned settings namespace with schema-derived plugin
		 * CONFIG: the Host exports `Config`, the config form is keyed by the
		 * profile entry id — the `id` of the row our bundle patch inserts,
		 * which is what the browser asks for here. Spelled as a literal rather
		 * than imported: a client package must not depend on a Host package.
		 */
		const SETTINGS_NS = "session-cost";
		/** Services required by the client plugin body. */
		const inject = ["slots", "locale", "configForms"];

		/**
		 * Client plugin body: register the dictionaries and the composer-dock
		 * entry — the hidden anchor whose observer appends the cost/balance
		 * segments into the built-in stats bar, and whose click-open panel
		 * carries the low-balance threshold field. The field reads and writes
		 * the plugin's config form (`ctx.configForms.get("session-cost")`),
		 * which DSH derives from the Host's exported `Config` schema; the
		 * shared form owns the transport, revisions, and recovery.
		 *
		 * There is deliberately NO `settings.plugin.item` registration (the
		 * slot is gone in 0.2.0 anyway): the threshold used to live in
		 * 设置 → 插件 → 插件配置, but it only exists to color this panel and
		 * this pill, so it moved into the panel itself.
		 * @param ctx - client root context.
		 */
		function apply(ctx) {
			// The shared form for our entry: `getSnapshot()`/`subscribe()` for
			// reads, `set(field, value)` for writes. `createConfigStore` is
			// duck-typed over exactly that surface, so the store, the panel's
			// commit path, and the legacy localStorage migration are unchanged.
			const scope = ctx.configForms.get(SETTINGS_NS);
			configStore = createConfigStore(scope);
			migrateLegacyConfig(scope);
			clientCtx = ctx;
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "session-cost: dictionaries");
			ctx.slots.inject("conversation.composer.dock", () => ctx.slots.register({
				name: "conversation.composer.dock",
				id: "session-cost",
				order: 100,
				locale: NS
			}, SessionCostMerge));
			// The composition UI: an ordered source list, each source's
			// credential/endpoint overrides, and the quota display mode. The
			// label is a thunk so the nav row follows the active locale without
			// re-registering; the shell owns the page chrome and scrolling.
			const t = typeof ctx.locale?.bind === "function" ? ctx.locale.bind(NS) : (key) => zh[key] ?? key;
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: SETTINGS_NS,
				order: 100,
				label: () => t("settingsNav"),
				locale: NS
			}, SessionCostSettings));
		}
		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		exports.SessionCostMerge = SessionCostMerge;
		exports.findStatsRow = findStatsRow;
		exports.startStatsRowObserver = startStatsRowObserver;
		exports.buildMergeNode = buildMergeNode;
		exports.createConfigStore = createConfigStore;
		exports.fmtCny = fmtCny;
		exports.LOW_BALANCE_CNY = DEFAULT_LOW_BALANCE_CNY;
		exports.SessionCostSettings = SessionCostSettings;
		exports.openSettingsSection = openSettingsSection;
		exports.meterSegment = meterSegment;
		exports.buildSourcesBlock = buildSourcesBlock;
		return module.exports;
	}
});
