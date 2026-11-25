import { a as isDataName, i as dataParamsFrom, r as dataKey, t as DATA_ROUTE_PATH } from "./shared-data-protocol.js";
import z from "@deepseek-ai/schemastery";
//#region src/bridge.ts
/** Cordis plugin name. */
const name = "dsh-visualize-bridge";
/** Schemastery configuration validated by the Loader. */
const Config = z.object({
	sources: z.array(z.string()).default([]),
	maxSources: z.natural().min(1).default(4),
	maxAnswerBytes: z.natural().min(256).default(4096),
	readTimeoutMs: z.natural().min(100).default(25e3)
});
/** Failure text where a source gave none for the reader. */
const UNAVAILABLE = "暂时读不到";
/** Readings kept for sharing. */
const KEPT_READINGS = 100;
const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value) ?? "");
/**
* Fit an answer into the size ceiling by dropping rows from its end.
* @param data - the answer.
* @param rows - the field holding its rows, if any.
* @param maxBytes - the ceiling.
* @returns the answer, or undefined when it does not fit without rows either.
*/
function boundData(data, rows, maxBytes) {
	const all = rows === void 0 ? void 0 : data[rows];
	if (bytesOf(data) <= maxBytes) return data;
	if (rows === void 0 || !Array.isArray(all)) return void 0;
	const kept = [...all];
	while (kept.length > 0) {
		kept.pop();
		const bounded = {
			...data,
			[rows]: kept,
			more: all.length - kept.length
		};
		if (bytesOf(bounded) <= maxBytes) return bounded;
	}
}
const failureText = (error) => {
	const { expose, message } = error ?? {};
	return expose === true && typeof message === "string" && message !== "" ? message.slice(0, 200) : UNAVAILABLE;
};
/** The registry of sources and the reads of them. */
var VisualizeBridge = class {
	config;
	now;
	registered = /* @__PURE__ */ new Map();
	readings = /* @__PURE__ */ new Map();
	constructor(config, now = Date.now) {
		this.config = config;
		this.now = now;
	}
	/** Sources one card may declare. */
	get maxSources() {
		return this.config.maxSources;
	}
	/**
	* Offer a service to cards. It is readable only when the deployment lists it.
	* @param source - the source.
	* @returns its removal.
	*/
	register(source) {
		if (!isDataName(source.name)) throw new Error(`dsh-visualize: invalid source name ${JSON.stringify(source.name)}`);
		if (this.registered.has(source.name)) throw new Error(`dsh-visualize: source "${source.name}" is already registered`);
		this.registered.set(source.name, source);
		return () => {
			if (this.registered.get(source.name) !== source) return;
			this.registered.delete(source.name);
			for (const key of this.readings.keys()) if (key.startsWith(`${source.name}\n`)) this.readings.delete(key);
		};
	}
	/**
	* The sources cards may use now.
	* @returns the registered ones the deployment lists, in its order.
	*/
	sources() {
		return this.config.sources.flatMap((entry) => {
			const source = this.registered.get(entry);
			return source === void 0 ? [] : [source];
		});
	}
	/**
	* A source cards may use.
	* @param source - its name.
	* @returns the source, or undefined when the deployment does not list it or nothing registered it.
	*/
	source(source) {
		return this.config.sources.includes(source) ? this.registered.get(source) : void 0;
	}
	/**
	* Read one source, or give the reading that is young enough. A failure is a
	* reading too, so a card and the model can say what is missing.
	* @param source - a source from {@link sources}.
	* @param request - parameters, conversation and zone.
	* @returns the reading and the model's line.
	*/
	read(source, request) {
		const key = `${source.name}\n${dataKey(source.name, request.params)}\n${request.sessionId ?? ""}\n${request.timeZone ?? ""}`;
		const known = this.readings.get(key);
		if (known?.pending !== void 0) return known.pending;
		if (known?.value !== void 0 && this.now() - known.at < source.freshMs) return Promise.resolve(known.value);
		const pending = this.ask(source, request).then((value) => {
			this.readings.delete(key);
			if ("data" in value.reading && this.registered.get(source.name) === source) this.readings.set(key, {
				at: this.now(),
				value
			});
			while (this.readings.size > KEPT_READINGS) this.readings.delete(this.readings.keys().next().value);
			return value;
		});
		this.readings.set(key, {
			...known,
			at: known?.at ?? 0,
			pending
		});
		return pending;
	}
	async ask(source, request) {
		try {
			const answer = await source.read({
				...request,
				signal: AbortSignal.timeout(this.config.readTimeoutMs)
			});
			const data = boundData(answer.data, source.rows, this.config.maxAnswerBytes);
			if (data === void 0) throw new Error(`dsh-visualize: source "${source.name}" answered more than ${String(this.config.maxAnswerBytes)} bytes`);
			return {
				reading: {
					at: this.now(),
					data
				},
				summary: answer.summary
			};
		} catch (error) {
			const failure = failureText(error);
			return {
				reading: {
					at: this.now(),
					failure
				},
				summary: failure
			};
		}
	}
};
/** Largest request body the route reads. */
const MAX_REQUEST_CHARS = 4096;
const reply = (value, status = 200) => Response.json(value, {
	status,
	headers: { "cache-control": "no-store" }
});
/**
* Answer one read from a card's browser half.
* @param bridge - the registry.
* @param request - an authenticated request from the dsh web page.
* @returns `{ reading }`, or an error status.
*/
async function handleDataRequest(bridge, request) {
	const text = await request.text();
	if (text.length > MAX_REQUEST_CHARS) return reply({ code: "invalid" }, 400);
	let body;
	try {
		const parsed = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null) return reply({ code: "invalid" }, 400);
		body = parsed;
	} catch {
		return reply({ code: "invalid" }, 400);
	}
	const params = dataParamsFrom(body["params"]);
	if (!isDataName(body["source"]) || params === void 0) return reply({ code: "invalid" }, 400);
	const source = bridge.source(body["source"]);
	if (source === void 0) return reply({ code: "not-offered" }, 404);
	const short = (value) => typeof value === "string" && value !== "" && value.length <= MAX_PARAM_TEXT ? value : void 0;
	const { reading } = await bridge.read(source, {
		params,
		sessionId: short(body["sessionId"]),
		timeZone: short(body["timeZone"])
	});
	return reply({ reading });
}
const MAX_PARAM_TEXT = 200;
/**
* Provide the registry and, where the Host has the `/api` channel, the route
* the cards read through. The channel authenticates the browser and checks
* Host and Origin before the route runs.
* @param ctx - registrant context.
* @param config - validated deployment configuration.
*/
function apply(ctx, config) {
	const bridge = new VisualizeBridge(config);
	ctx.provide("visualizeBridge", bridge);
	ctx.inject(["connection"], (scope) => {
		const fetch = scope.get("connection")?.fetch;
		if (typeof fetch?.register !== "function") return;
		const register = fetch.register.bind(fetch);
		scope.effect(() => register({
			path: DATA_ROUTE_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => await handleDataRequest(bridge, request)
		}), "dsh-visualize: live data route");
	});
}
//#endregion
export { Config, UNAVAILABLE, VisualizeBridge, apply, boundData, handleDataRequest, name };
