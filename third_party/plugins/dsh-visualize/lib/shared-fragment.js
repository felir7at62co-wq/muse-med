//#region src/data-protocol.ts
/**
* What a card, the card's browser half and the Host agree on about live data:
* the declared uses persisted with a card, the readings behind them, and the
* messages between a frame and the card around it. Pure, so the node half,
* the browser half and the specs load it unchanged.
*
* A frame never reaches a service. It asks the card around it for a source
* the call declared; the card reads it through the Host and posts the
* readings in. Everything here is read-only.
*
* @module @nagi-ovo/dsh-visualize/data-protocol
*/
/** Exact route on the host's authenticated `/api` channel that reads one source. */
const DATA_ROUTE_PATH = "/api/dsh-visualize/data";
/** Exact route on the host's authenticated `/api` channel that turns output references into links. */
const MEDIA_ROUTE_PATH = "/api/dsh-visualize/media";
/** Failure text of a source this conversation may not have. */
const REFUSED_TEXT = "这段对话里看不到";
/**
* The reading of a source the asking conversation may not have. It says only that.
* @param at - when it was refused.
* @returns the reading.
*/
function refusedReading(at) {
	return {
		at,
		failure: REFUSED_TEXT,
		refused: true
	};
}
/**
* Whether a reading says the conversation may not have the source.
* @param reading - the reading.
* @returns true for a refusal, false for data and for any other failure.
*/
function isRefused(reading) {
	return "failure" in reading && reading.refused === true;
}
/**
* The declared sources a card may go on reading: not the ones its call was refused.
* @param data - the sources as recorded.
* @returns the rest, in order.
*/
function followable(data) {
	return data.filter((entry) => !isRefused(entry.reading));
}
/** Failure text of an output whose link could not be had. */
const MEDIA_UNAVAILABLE = "暂时打不开";
/** An origin a card may load outputs from: https, a host name, an optional port, nothing else. */
const MEDIA_HOST = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::[0-9]{1,5})?$/u;
/**
* Narrow recorded media origins.
* @param value - the raw value.
* @returns the well-formed origins, at most 4, or undefined where none are.
*/
function mediaHostsFrom(value) {
	if (!Array.isArray(value)) return void 0;
	const hosts = value.filter((entry) => typeof entry === "string" && MEDIA_HOST.test(entry)).slice(0, 4);
	return hosts.length === 0 ? void 0 : hosts;
}
/**
* Whether a link is one a card of these origins may show.
* @param url - the link.
* @param hosts - the card's media origins.
* @returns true for an https link whose origin is one of them.
*/
function isMediaLink(url, hosts) {
	try {
		const parsed = new URL(url);
		return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "" && hosts.includes(parsed.origin);
	} catch {
		return false;
	}
}
/**
* Narrow one media answer for the references asked, in their order.
* @param value - the raw items.
* @param refs - the references asked.
* @param hosts - origins a link may come from.
* @returns one item per reference; anything malformed is a failure.
*/
function mediaItemsFrom(value, refs, hosts) {
	const items = Array.isArray(value) ? value : [];
	return refs.map((ref, index) => {
		const item = items[index];
		if (typeof item !== "object" || item === null || item["ref"] !== ref) return {
			ref,
			failure: MEDIA_UNAVAILABLE
		};
		if (typeof item["failure"] === "string") return {
			ref,
			failure: item["failure"].slice(0, 200) || "暂时打不开"
		};
		const { url, expiresAt, kind } = item;
		if (typeof url !== "string" || !isMediaLink(url, hosts) || typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || kind !== "image" && kind !== "video") return {
			ref,
			failure: MEDIA_UNAVAILABLE
		};
		const measure = (name) => {
			const found = item[name];
			return typeof found === "number" && Number.isFinite(found) && found > 0 ? found : void 0;
		};
		const w = measure("w");
		const h = measure("h");
		const sec = measure("sec");
		return {
			ref,
			url,
			expiresAt,
			kind,
			...w === void 0 ? {} : { w },
			...h === void 0 ? {} : { h },
			...sec === void 0 ? {} : { sec }
		};
	});
}
/**
* Narrow output references off the wire.
* @param value - the raw value.
* @returns 1–{@link MAX_MEDIA_REFS} distinct short references, or undefined.
*/
function mediaRefsFrom(value) {
	if (!Array.isArray(value) || value.length === 0 || value.length > 120) return void 0;
	if (!value.every((ref) => typeof ref === "string" && ref !== "" && ref.length <= 200)) return void 0;
	const refs = value;
	return new Set(refs).size === refs.length ? refs : void 0;
}
const NAME = /^[a-z][a-z0-9_]{0,39}$/u;
/**
* Whether a value names a source or a parameter.
* @param value - the raw value.
* @returns true for a lowercase identifier.
*/
function isDataName(value) {
	return typeof value === "string" && NAME.test(value);
}
/**
* Narrow raw parameters.
* @param value - the raw value; absent reads as none.
* @returns the parameters, or undefined when one is malformed.
*/
function dataParamsFrom(value) {
	if (value === void 0 || value === null) return {};
	if (typeof value !== "object" || Array.isArray(value)) return void 0;
	const entries = Object.entries(value);
	if (entries.length > 8) return void 0;
	const params = {};
	for (const [name, entry] of entries) {
		if (!isDataName(name)) return void 0;
		if (entry === void 0 || entry === null || entry === "") continue;
		if (typeof entry === "string" ? entry.length > 200 : typeof entry === "number" ? !Number.isFinite(entry) : typeof entry !== "boolean") return void 0;
		params[name] = entry;
	}
	return params;
}
/**
* One text for one read, whatever order its parameters were given in.
* @param source - the source name.
* @param params - its parameters.
* @returns the key.
*/
function dataKey(source, params) {
	return JSON.stringify([source, ...Object.keys(params).sort().map((name) => [name, params[name]])]);
}
/**
* What a frame may read for one request: the declared parameters, plus what
* the request adds to them.
* @param uses - the card's declared sources.
* @param source - the source asked for.
* @param params - the parameters asked for.
* @returns the parameters to read with, or undefined when the card declared no such read.
*/
function grantedParams(uses, source, params) {
	for (const use of uses) {
		if (use.source !== source) continue;
		if (Object.entries(use.params).some(([name, value]) => Object.hasOwn(params, name) && params[name] !== value)) continue;
		return {
			...params,
			...use.params
		};
	}
}
/**
* Narrow one reading off the wire or out of persisted meta.
* @param value - the raw value.
* @returns the reading, or undefined when malformed.
*/
function dataReadingFrom(value) {
	if (typeof value !== "object" || value === null) return void 0;
	const { at, data, failure, refused } = value;
	if (typeof at !== "number" || !Number.isFinite(at)) return void 0;
	if (refused === true) return refusedReading(at);
	if (typeof failure === "string") return {
		at,
		failure
	};
	return typeof data === "object" && data !== null && !Array.isArray(data) ? {
		at,
		data
	} : void 0;
}
/**
* Narrow the declared sources in persisted meta. A malformed entry is dropped
* on its own: that source answers nothing, the card still renders.
* @param value - the raw value.
* @returns every well-formed entry.
*/
function cardDataFrom(value) {
	if (!Array.isArray(value)) return [];
	return value.flatMap((entry) => {
		if (typeof entry !== "object" || entry === null) return [];
		const { source, label, params, reading, mediaHosts } = entry;
		const fixed = dataParamsFrom(params);
		const recorded = dataReadingFrom(reading);
		if (!isDataName(source) || typeof label !== "string" || fixed === void 0 || recorded === void 0) return [];
		const hosts = isRefused(recorded) ? void 0 : mediaHostsFrom(mediaHosts);
		return [{
			source,
			label,
			params: fixed,
			reading: recorded,
			...hosts === void 0 ? {} : { mediaHosts: hosts }
		}];
	});
}
/** Exact route on the host's authenticated `/api` channel that hands a reader's press on a card to its conversation. */
const ACTION_ROUTE_PATH = "/api/dsh-visualize/act";
/** Where a press was not handed on, or no answer came, and nothing more is known. */
const ACTION_NOT_SENT = "没有送出，请再按一次";
/**
* Narrow a form's values.
* @param value - the raw value.
* @returns the values, or undefined when one is malformed or they are too many or too long.
*/
function actionArgsFrom(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return void 0;
	const entries = Object.entries(value);
	if (entries.length > 16) return void 0;
	const args = {};
	for (const [name, entry] of entries) {
		if (!isDataName(name)) return void 0;
		if (typeof entry === "string") {
			if (entry.length > 4e3) return void 0;
		} else if (typeof entry === "number") {
			if (!Number.isFinite(entry)) return void 0;
		} else if (Array.isArray(entry)) {
			if (entry.length > 12 || !entry.every((item) => typeof item === "string" && item.length <= 200)) return void 0;
		} else if (typeof entry !== "boolean") return;
		args[name] = entry;
	}
	return JSON.stringify(args).length <= 8e3 ? args : void 0;
}
/**
* The tools a card's forms ask for, by their `data-viz-call` attribute.
* @param fragment - the card's markup.
* @returns each name once, in order; a value that is not a name is kept as it is, for the caller to refuse.
*/
function actionsOf(fragment) {
	const found = [...fragment.matchAll(/(?<![A-Za-z0-9_-])data-viz-call\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gu)];
	return [...new Set(found.map((match) => (match[1] ?? match[2] ?? match[3] ?? "").trim()))];
}
//#endregion
//#region src/style.ts
/**
* Card style presets: the user-chosen half of a card's look. The base
* contract (fragment rules, CSP, size, theme-variable use, the 11px floor,
* lint) belongs to the plugin and no style can change it; a style only
* supplies
*
* - hard style, injected by the frame shell and therefore deterministic:
*   values for the frame's `--dsh-viz-*` hooks (one `light-dark()` value
*   covers both appearances, because the frame's `color-scheme` follows the
*   host), an optional webfont stylesheet, a small scoped CSS block, and the
*   chart defaults `dshViz.chartDefaults` applies on top of the tokens;
* - soft style, a short prose guide (`assets/styles/<id>.md`) the skill
*   provider appends to the skill body, which overrides only the taste
*   guidance in `references/design.md`.
*
* Every preset leaves the background transparent so the card sits on the
* host's chat surface. Values were contrast- and colour-vision-checked
* against the host surfaces (light #ffffff/#f5f6f7, dark #151517/#232324).
*
* Pure and DOM-free: the node half reads ids and prose paths, the browser
* card reads the hard style for the id persisted in each card's meta.
*
* @module @nagi-ovo/dsh-visualize/style
*/
/** Every built-in style id, in settings order; the first is the default. */
const STYLE_IDS = [
	"whale",
	"editorial",
	"paper",
	"sketch",
	"terminal"
];
/** The style a card takes when its meta names none, or one this build lacks. */
const DEFAULT_STYLE = "whale";
const SYSTEM_SANS = "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif";
/** `light-dark()` shorthand for the tables below. */
function ld(light, dark) {
	return `light-dark(${light}, ${dark})`;
}
/** Six series as `--dsh-viz-series-N` entries. */
function series(pairs) {
	return Object.fromEntries(pairs.map(([light, dark], i) => [`series-${i + 1}`, ld(light, dark)]));
}
const GOOGLE_FONTS = "https://fonts.googleapis.com/css2?";
/** The built-in styles by id. */
const STYLES = {
	whale: {
		id: "whale",
		label: "鲸蓝 · Whale (default)",
		vars: {},
		chart: {}
	},
	editorial: {
		id: "editorial",
		label: "报刊 · Editorial",
		vars: {
			"foreground": ld("#1a1a1a", "#f2efe9"),
			"muted-foreground": ld("#5f5f5f", "#a8a39b"),
			"card": ld("rgb(140 110 60 / 6%)", "rgb(255 235 205 / 5%)"),
			"border": ld("rgb(0 0 0 / 12%)", "rgb(255 255 255 / 14%)"),
			"primary": ld("#b24032", "#f07a62"),
			"primary-foreground": ld("#ffffff", "#151517"),
			...series([
				["#b24032", "#f07a62"],
				["#28659d", "#78ade8"],
				["#26826b", "#5eccab"],
				["#a87810", "#e3b04b"],
				["#7a4e8c", "#c395d2"],
				["#6e6259", "#b2a696"]
			]),
			"context": ld("#8a8a8a", "#6f6f6f"),
			"grid": ld("rgb(0 0 0 / 8%)", "rgb(255 255 255 / 9%)"),
			"axis": ld("rgb(26 26 26 / 60%)", "rgb(242 239 233 / 60%)"),
			"font-display": "'Source Serif 4', 'Noto Serif SC', 'Songti SC', serif",
			"font-sans": "'Libre Franklin', 'PingFang SC', 'Noto Sans SC', system-ui, sans-serif",
			"radius": "2px"
		},
		fontHref: `${GOOGLE_FONTS}family=Source+Serif+4:opsz,wght@8..60,400;8..60,600&family=Libre+Franklin:wght@400;500;600&family=Noto+Serif+SC:wght@500;700&display=swap`,
		extraCss: "h1, h2, h3 { font-weight: 600; letter-spacing: -0.005em; }",
		chart: {
			pointRadius: 0,
			valueAxisLine: false
		}
	},
	paper: {
		id: "paper",
		label: "论文 · Paper",
		vars: {
			"foreground": ld("#111111", "#ececec"),
			"muted-foreground": ld("#555555", "#a6a6a6"),
			"card": ld("rgb(0 0 0 / 2.5%)", "rgb(255 255 255 / 4%)"),
			"border": ld("rgb(0 0 0 / 18%)", "rgb(255 255 255 / 18%)"),
			"primary": ld("#0072b2", "#58b6ed"),
			"primary-foreground": ld("#ffffff", "#111111"),
			...series([
				["#0072b2", "#58b6ed"],
				["#d55e00", "#e8743b"],
				["#0c9c67", "#35b67e"],
				["#c774a4", "#da91bd"],
				["#9d7d36", "#e69f00"],
				["#3b3b3b", "#d0d0d0"]
			]),
			"grid": ld("rgb(0 0 0 / 6%)", "rgb(255 255 255 / 7%)"),
			"grid-axes": "none",
			"axis": ld("rgb(17 17 17 / 70%)", "rgb(236 236 236 / 70%)"),
			"line-width": "1.5",
			"font-display": "'STIX Two Text', 'Noto Serif SC', 'Songti SC', serif",
			"font-sans": "'STIX Two Text', 'Noto Serif SC', 'Songti SC', serif",
			"radius": "2px"
		},
		fontHref: `${GOOGLE_FONTS}family=STIX+Two+Text:wght@400;500;600&family=Noto+Serif+SC:wght@400;600&display=swap`,
		chart: {
			pointRadius: 3,
			pointStyles: [
				"circle",
				"triangle",
				"rect",
				"rectRot",
				"crossRot",
				"star"
			],
			dashes: [
				[],
				[6, 3],
				[2, 2],
				[
					8,
					3,
					2,
					3
				]
			]
		}
	},
	sketch: {
		id: "sketch",
		label: "手绘 · Sketch",
		vars: {
			"foreground": ld("#1e1e1e", "#ececec"),
			"muted-foreground": ld("#5c5f66", "#a6a7ab"),
			"card": ld("rgb(250 176 5 / 9%)", "rgb(250 176 5 / 7%)"),
			"border": ld("rgb(30 30 30 / 35%)", "rgb(236 236 236 / 35%)"),
			"primary": ld("#2d71b7", "#74c0fc"),
			"primary-foreground": ld("#ffffff", "#1e1e1e"),
			...series([
				["#2d71b7", "#74c0fc"],
				["#cb1913", "#ff8787"],
				["#36a047", "#91ea91"],
				["#7048e8", "#9775fa"],
				["#e8590c", "#ffa94d"],
				["#108f6c", "#55e6c6"]
			]),
			"grid-axes": "none",
			"axis": ld("rgb(30 30 30 / 60%)", "rgb(236 236 236 / 60%)"),
			"line-width": "2.5",
			"font-display": "'Kalam', 'LXGW WenKai TC', 'Kaiti SC', 'STKaiti', cursive",
			"font-sans": "'Kalam', 'LXGW WenKai TC', 'Kaiti SC', 'STKaiti', cursive",
			"font-mono": "'LXGW WenKai Mono TC', ui-monospace, monospace",
			"font-size-base": "15px",
			"radius": "10px"
		},
		fontHref: `${GOOGLE_FONTS}family=Kalam:wght@400;700&family=LXGW+WenKai+TC:wght@400;700&family=LXGW+WenKai+Mono+TC:wght@400&display=swap`,
		extraCss: `.card { border-width: 1.5px; border-radius: 255px 15px 225px 15px / 15px 225px 15px 255px; }
.viz-stat-value, table { font-family: ${SYSTEM_SANS}; }`,
		chart: {
			tension: .35,
			pointRadius: 0,
			axisWidth: 1.5
		}
	},
	terminal: {
		id: "terminal",
		label: "终端 · Terminal",
		vars: {
			"foreground": ld("#1f2328", "#d6dccf"),
			"muted-foreground": ld("#59636e", "#8f9a8c"),
			"card": ld("rgb(0 0 0 / 3.5%)", "rgb(50 216 135 / 5%)"),
			"border": ld("rgb(0 0 0 / 16%)", "rgb(214 220 207 / 16%)"),
			"primary": ld("#177a46", "#32d887"),
			"primary-foreground": ld("#ffffff", "#0d0f0d"),
			...series([
				["#1e9157", "#32d887"],
				["#8c5e03", "#f2b33d"],
				["#3a757f", "#8ac9d4"],
				["#9b0b9e", "#e07ce0"],
				["#cf222e", "#ff6b6b"],
				["#0a50ae", "#79a8ff"]
			]),
			"grid": ld("rgb(0 0 0 / 10%)", "rgb(214 220 207 / 10%)"),
			"grid-axes": "both",
			"grid-dash": "2 4",
			"line-width": "1.5",
			"font-display": "'JetBrains Mono', 'LXGW WenKai Mono TC', 'Sarasa Mono SC', ui-monospace, 'SF Mono', monospace",
			"font-sans": "'JetBrains Mono', 'LXGW WenKai Mono TC', 'Sarasa Mono SC', ui-monospace, 'SF Mono', monospace",
			"font-mono": "'JetBrains Mono', 'LXGW WenKai Mono TC', 'Sarasa Mono SC', ui-monospace, 'SF Mono', monospace",
			"font-size-base": "13px",
			"radius": "0px"
		},
		fontHref: `${GOOGLE_FONTS}family=JetBrains+Mono:wght@400;500;700&family=LXGW+WenKai+Mono+TC:wght@400;700&display=swap`,
		extraCss: "body { font-variant-numeric: tabular-nums; }",
		chart: {
			tension: 0,
			pointRadius: 2,
			pointStyles: ["rect"]
		}
	}
};
/**
* `globalThis` property the node half sets on every DSH web page it serves —
* `{ style }`, the configured card style — so the browser half knows the
* active style before any card in the page has settled.
*/
const PAGE_CONFIG_GLOBAL = "__DSH_VISUALIZE_CONFIG__";
/**
* Path of the node half's style-file route on the host's `/api` channel,
* which the settings page calls (style-files.ts).
*/
const STYLE_FILES_PATH = "/api/dsh-visualize/style-files";
/**
* Narrow a persisted or configured value to a style id. Wire data may come
* from an older card (no style) or a newer build (an id this one lacks); both
* render in the default rather than declining the card.
* @param value - the raw value.
* @returns a known style id.
*/
function styleIdFrom(value) {
	return typeof value === "string" && STYLE_IDS.includes(value) ? value : DEFAULT_STYLE;
}
//#endregion
//#region src/fragment.ts
/**
* Pure fragment contract shared by the tool (validation at execute time), the
* browser card (meta narrowing at render time), and the specs. No I/O and no
* DOM so both halves and vitest can load it unchanged.
*
* A *fragment* is the model-authored inline-HTML body of one visualization:
* literal markup without a document skeleton. The card owns the skeleton — it
* wraps the fragment in a sandboxed iframe document with its own CSP — so a
* fragment that ships its own `<!doctype>`/`<html>`/`<head>`/`<body>` would
* nest documents and is rejected loudly instead of rendered broken (see
* `lint.ts` for that rule and the rest of the contract's rule table).
*
* @module @nagi-ovo/dsh-visualize/fragment
*/
/**
* Wire name of the tool, the keyed toolview, and the streaming-preview match.
* Lives in this pure module so the browser half can import it without pulling
* the node-side tool implementation into the client bundle.
*/
const VISUALIZE_TOOL_NAME = "visualize";
/** Every {@link VisualizeMode}, in the order the tool schema lists them. */
const VISUALIZE_MODES = [
	"inline",
	"wide",
	"page"
];
/**
* Narrow one wire value to a {@link VisualizeMode}.
* @param value - the raw value.
* @returns whether it names a known mode.
*/
function isVisualizeMode(value) {
	return value === "inline" || value === "wide" || value === "page";
}
/** Every {@link CardImageType}. */
const CARD_IMAGE_TYPES = [
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
	"image/svg+xml"
];
/**
* Exact route on the host's authenticated `/api` channel (dsh 0.1.7+) that
* serves a stored card image by its {@link CardImage.id}.
*/
const IMAGE_ROUTE_PATH = "/api/dsh-visualize/image";
/**
* Characters of real card content quoted back when a patch fails to apply, so
* the model can correct `old_str` from the true bytes without re-reading the
* whole card.
*/
const PATCH_CONTEXT_CHARS = 160;
/**
* Shortest matching prefix of a failed `old_str` still worth reporting as a
* location hint; below this any HTML shares enough characters to point
* somewhere misleading.
*/
const MIN_ANCHOR_CHARS = 12;
/**
* Replace one exact, unique occurrence of `oldStr` in a rendered card's
* fragment. Iterating by patch instead of re-emitting the whole fragment is
* what keeps a small correction small: the model re-states only the changed
* region, and the card's markup never enters its output twice.
*
* A patch that does not resolve to exactly one site is refused rather than
* guessed at, because both wrong outcomes are silent — a near-miss would edit
* markup the model never saw, and an ambiguous match would edit an arbitrary
* one of several sites. The thrown message carries the surrounding real
* content so the caller can correct `old_str` within the same turn.
*
* @param base - the current fragment of the card being patched.
* @param oldStr - exact text to replace, whitespace included.
* @param newStr - replacement text; empty deletes the matched region.
* @returns the patched fragment.
* @throws Error naming why the patch did not apply; the tool surfaces it as `isError`.
*/
function applyFragmentPatch(base, oldStr, newStr) {
	if (oldStr.length === 0) throw new Error("invalid visualization patch: old_str is empty — pass the exact card text to replace");
	const first = base.indexOf(oldStr);
	if (first === -1) throw new Error(`invalid visualization patch: old_str does not appear in the card. ${nearestAnchor(base, oldStr)}`);
	if (base.indexOf(oldStr, first + oldStr.length) !== -1) throw new Error(`invalid visualization patch: old_str appears ${countOccurrences(base, oldStr)} times in the card — extend it with neighbouring lines until exactly one site matches`);
	return base.slice(0, first) + newStr + base.slice(first + oldStr.length);
}
/**
* Describe where a failed `old_str` stopped matching: the longest prefix of it
* that does occur, and the card's real text at that site. Prefix occurrence is
* monotone in length, so the longest one is a binary search.
* @param base - the current fragment of the card being patched.
* @param oldStr - the `old_str` that failed to match.
* @returns a sentence naming the divergence point, or advising a full re-render.
*/
function nearestAnchor(base, oldStr) {
	let matched = 0;
	let beyond = oldStr.length;
	while (matched < beyond) {
		const mid = Math.ceil((matched + beyond) / 2);
		if (base.includes(oldStr.slice(0, mid))) matched = mid;
		else beyond = mid - 1;
	}
	if (matched < MIN_ANCHOR_CHARS) return "None of it matched, so the card is not in the state you assumed — re-render the whole card instead.";
	const at = base.indexOf(oldStr.slice(0, matched));
	return `Its first ${matched} characters do match, at offset ${at}, where the card actually reads ${JSON.stringify(base.slice(at, at + PATCH_CONTEXT_CHARS))} — correct old_str against that and retry.`;
}
/**
* Count non-overlapping occurrences of a needle, matching the replacement
* semantics {@link applyFragmentPatch} would apply.
* @param base - the text to scan.
* @param needle - the non-empty needle to count.
* @returns the number of non-overlapping occurrences.
*/
function countOccurrences(base, needle) {
	let count = 0;
	for (let at = base.indexOf(needle); at !== -1; at = base.indexOf(needle, at + needle.length)) count += 1;
	return count;
}
/**
* Narrow one persisted `tool/result` meta value to a {@link VisualizeMeta}.
* Wire data cannot be trusted to match the compiled shape (an older or newer
* host may have logged it), so a mismatch declines to `undefined` — the caller
* falls back to the generic presentation instead of throwing on replay.
* @param meta - the raw persisted meta value.
* @returns the narrowed descriptor, or `undefined` for the generic path.
*/
function visualizeMetaFrom(meta) {
	if (typeof meta !== "object" || meta === null) return void 0;
	const record = meta;
	if (record["kind"] !== "visualize") return void 0;
	const { fragment, title, mode, path, summary } = record;
	if (typeof fragment !== "string" || typeof title !== "string" || typeof path !== "string") return void 0;
	if (!isVisualizeMode(mode)) return void 0;
	return {
		kind: "visualize",
		fragment,
		title,
		mode,
		path,
		...summaryField(summary),
		style: styleIdFrom(record["style"]),
		...imagesField(record["images"]),
		...dataField(record["data"])
	};
}
/**
* The declared live sources as a spreadable field.
* @param data - the raw wire value.
* @returns `{ data }` with every well-formed entry, or an empty object.
*/
function dataField(data) {
	const list = cardDataFrom(data);
	return list.length > 0 ? { data: list } : {};
}
/**
* The optional image references as a spreadable field. A malformed entry is
* dropped on its own: that image shows its placeholder, the card still renders.
* @param images - the raw wire value.
* @returns `{ images }` with every well-formed entry, or an empty object.
*/
function imagesField(images) {
	if (!Array.isArray(images)) return {};
	const list = images.flatMap((entry) => {
		if (typeof entry !== "object" || entry === null) return [];
		const { src, id, type, bytes } = entry;
		if (typeof src !== "string" || typeof id !== "string" || typeof bytes !== "number") return [];
		if (!CARD_IMAGE_TYPES.includes(type)) return [];
		return [{
			src,
			id,
			type,
			bytes
		}];
	});
	return list.length > 0 ? { images: list } : {};
}
/**
* The optional summary as a spreadable field: a missing or malformed one is
* dropped rather than declining the whole card over a caption.
* @param summary - the raw wire value.
* @returns `{ summary }` for a non-blank string, otherwise an empty object.
*/
function summaryField(summary) {
	return typeof summary === "string" && summary.trim().length > 0 ? { summary: summary.trim() } : {};
}
//#endregion
export { refusedReading as A, followable as C, mediaHostsFrom as D, isRefused as E, mediaItemsFrom as O, dataParamsFrom as S, isDataName as T, MEDIA_ROUTE_PATH as _, applyFragmentPatch as a, actionsOf as b, DEFAULT_STYLE as c, STYLE_FILES_PATH as d, STYLE_IDS as f, DATA_ROUTE_PATH as g, ACTION_ROUTE_PATH as h, VISUALIZE_TOOL_NAME as i, mediaRefsFrom as k, PAGE_CONFIG_GLOBAL as l, ACTION_NOT_SENT as m, IMAGE_ROUTE_PATH as n, isVisualizeMode as o, styleIdFrom as p, VISUALIZE_MODES as r, visualizeMetaFrom as s, CARD_IMAGE_TYPES as t, STYLES as u, MEDIA_UNAVAILABLE as v, grantedParams as w, dataKey as x, actionArgsFrom as y };
