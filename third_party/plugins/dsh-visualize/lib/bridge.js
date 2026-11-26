import { A as refusedReading, C as followable, D as mediaHostsFrom, O as mediaItemsFrom, S as dataParamsFrom, T as isDataName, _ as MEDIA_ROUTE_PATH, g as DATA_ROUTE_PATH, h as ACTION_ROUTE_PATH, k as mediaRefsFrom, m as ACTION_NOT_SENT, s as visualizeMetaFrom, v as MEDIA_UNAVAILABLE, w as grantedParams, x as dataKey, y as actionArgsFrom } from "./shared-fragment.js";
import z from "@deepseek-ai/schemastery";
//#region src/bridge.ts
/** Cordis plugin name. */
const name = "dsh-visualize-bridge";
/** Schemastery configuration validated by the Loader. */
const Config = z.object({
	sources: z.array(z.string()).default([]),
	maxSources: z.natural().min(1).default(4),
	maxAnswerBytes: z.natural().min(256).default(4096),
	readTimeoutMs: z.natural().min(100).default(25e3),
	actions: z.array(z.string()).default([])
});
/** Failure text where a source gave none for the reader. */
const UNAVAILABLE = "暂时读不到";
/** Where a press asks for a tool no card may ask for here. */
const ACTION_UNOFFERED = "这张卡上的按钮在这里不能用";
/** Readings kept for sharing. */
const KEPT_READINGS = 100;
/** Cards whose call is remembered, and how long an unknown one stays unknown. */
const KEPT_CARDS = 500;
const UNKNOWN_MS = 3e4;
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
	lookup;
	registered = /* @__PURE__ */ new Map();
	watchers = /* @__PURE__ */ new Set();
	readings = /* @__PURE__ */ new Map();
	cards = /* @__PURE__ */ new Map();
	actor;
	/**
	* @param config - validated deployment configuration.
	* @param now - the clock.
	* @param lookup - the Host's record of calls; without one, only the calls of this run are known.
	*/
	constructor(config, now = Date.now, lookup = () => Promise.resolve(void 0)) {
		this.config = config;
		this.now = now;
		this.lookup = lookup;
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
		this.changed();
		return () => {
			if (this.registered.get(source.name) !== source) return;
			this.registered.delete(source.name);
			for (const key of this.readings.keys()) if (key.startsWith(`${source.name}\n`)) this.readings.delete(key);
			this.changed();
		};
	}
	/**
	* Take presses on cards' forms. One actor at a time.
	* @param actor - who hands a press to its conversation.
	* @returns its removal.
	*/
	registerActor(actor) {
		if (this.actor !== void 0) throw new Error("dsh-visualize: a card actor is already registered");
		this.actor = actor;
		this.changed();
		return () => {
			if (this.actor !== actor) return;
			this.actor = void 0;
			this.changed();
		};
	}
	/**
	* The tools a card's form may ask for now.
	* @returns the deployment's list where an actor takes presses, else none.
	*/
	actions() {
		return this.actor === void 0 ? [] : this.config.actions.filter(isDataName);
	}
	/**
	* Hand a reader's press to its conversation, for a caller the actor admits.
	* @param caller - the conversation of the card.
	* @param action - the tool asked for, with the form's values and the button's words.
	* @returns whether it was handed on, or why not.
	*/
	async act(caller, { action, args, label }) {
		const actor = this.actor;
		if (actor === void 0 || !this.actions().includes(action) || caller.sessionId === void 0) return {
			outcome: "refused",
			text: ACTION_UNOFFERED
		};
		let admitted = false;
		try {
			admitted = await actor.admits(caller);
		} catch {
			admitted = false;
		}
		if (!admitted) return {
			outcome: "refused",
			text: actor.rule
		};
		try {
			await actor.act({
				sessionId: caller.sessionId,
				action,
				args,
				label
			});
			return { outcome: "sent" };
		} catch (error) {
			return {
				outcome: "failed",
				text: failureText(error) === "暂时读不到" ? ACTION_NOT_SENT : failureText(error)
			};
		}
	}
	/**
	* Hear when a source is offered or withdrawn, so that what tells the model
	* about the sources is said again.
	* @param listener - called after each change; it reads {@link sources} itself.
	* @returns its removal.
	*/
	watch(listener) {
		this.watchers.add(listener);
		return () => {
			this.watchers.delete(listener);
		};
	}
	changed() {
		for (const listener of [...this.watchers]) listener();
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
	* Remember what a call that just made a card declared, for its later reads.
	* @param sessionId - the conversation of the call.
	* @param callId - the call.
	* @param data - what it declared, with the readings it was given.
	*/
	noteCard(sessionId, callId, data) {
		this.remember(`${sessionId}\n${callId}`, Promise.resolve(followable(data)), true);
	}
	/**
	* What a recorded call declared and was given.
	* @param sessionId - the conversation the call is said to belong to.
	* @param callId - the call.
	* @returns its declared sources, or undefined when that conversation has no such card.
	*/
	card(sessionId, callId) {
		const key = `${sessionId}\n${callId}`;
		const held = this.cards.get(key);
		if (held !== void 0 && (held.known || this.now() - held.at < UNKNOWN_MS)) return held.uses;
		const uses = this.lookup(sessionId, callId).then((data) => data === void 0 ? void 0 : followable(data), () => void 0);
		const entry = this.remember(key, uses, false);
		uses.then((found) => {
			entry.known = found !== void 0;
		});
		return uses;
	}
	remember(key, uses, known) {
		const entry = {
			at: this.now(),
			uses,
			known
		};
		this.cards.delete(key);
		this.cards.set(key, entry);
		while (this.cards.size > KEPT_CARDS) this.cards.delete(this.cards.keys().next().value);
		return entry;
	}
	/**
	* Read one source for a caller, or give the reading that is young enough. A
	* failure is a reading too, so a card and the model can say what is missing;
	* a refusal says nothing of the source.
	* @param source - a source from {@link sources}.
	* @param request - caller, parameters and zone.
	* @returns the reading and the model's line.
	*/
	async read(source, { caller, params, timeZone }) {
		if (!await this.admits(source, caller)) return this.refuse(source);
		const value = await this.shared(source, {
			params,
			sessionId: caller.sessionId,
			timeZone
		});
		return await this.admits(source, caller) ? value : this.refuse(source);
	}
	/**
	* A reading as a card's record keeps it: within the deployment's size
	* ceiling, rows dropped from the end, whatever the source's own ceiling
	* for the reads that follow.
	* @param source - the source read.
	* @param reading - the reading.
	* @returns the reading to record.
	*/
	recorded(source, reading) {
		if (!("data" in reading)) return reading;
		const data = boundData(reading.data, source.rows, this.config.maxAnswerBytes);
		return data === void 0 ? {
			at: reading.at,
			failure: UNAVAILABLE
		} : {
			at: reading.at,
			data
		};
	}
	/**
	* Links to outputs of a source, for a caller it admits. Nothing is shared or
	* kept: each link is fresh, and is never recorded.
	* @param source - a source from {@link sources} that has media.
	* @param request - caller, references and size.
	* @returns one item per reference, in order; a refusal or failure is a failure item for each.
	*/
	async media(source, { caller, refs, size }) {
		const media = source.media;
		const hosts = mediaHostsFrom(media?.hosts) ?? [];
		const failed = (failure) => refs.map((ref) => ({
			ref,
			failure
		}));
		if (media === void 0 || hosts.length === 0) return failed(MEDIA_UNAVAILABLE);
		if (!await this.admits(source, caller)) return failed(source.rule);
		let items;
		try {
			items = await media.read(refs, size, {
				sessionId: caller.sessionId,
				signal: AbortSignal.timeout(this.config.readTimeoutMs)
			});
		} catch (error) {
			return failed(failureText(error) === "暂时读不到" ? MEDIA_UNAVAILABLE : failureText(error));
		}
		if (!await this.admits(source, caller)) return failed(source.rule);
		return mediaItemsFrom(items, refs, hosts);
	}
	async admits(source, caller) {
		try {
			return await source.admits(caller);
		} catch {
			return false;
		}
	}
	refuse(source) {
		return {
			reading: refusedReading(this.now()),
			summary: source.rule
		};
	}
	shared(source, request) {
		const key = `${source.name}\n${dataKey(source.name, request.params)}\n${request.sessionId ?? ""}\n${request.timeZone ?? ""}`;
		const known = this.readings.get(key);
		if (known?.pending !== void 0) return known.pending;
		const freshMs = typeof source.freshMs === "function" ? source.freshMs(request.params) : source.freshMs;
		if (known?.value !== void 0 && this.now() - known.at < freshMs) return Promise.resolve(known.value);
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
			const maxBytes = Math.max(source.maxBytes ?? 0, this.config.maxAnswerBytes);
			const data = boundData(answer.data, source.rows, maxBytes);
			if (data === void 0) throw new Error(`dsh-visualize: source "${source.name}" answered more than ${String(maxBytes)} bytes`);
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
* Answer one read from a card's browser half. The page names a call; what it
* may read is what the Host recorded for that call in that conversation.
* @param bridge - the registry.
* @param request - an authenticated request from the owner's dsh web page.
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
	const sessionId = short(body["sessionId"]);
	const callId = short(body["callId"]);
	if (sessionId === void 0 || callId === void 0) return reply({ code: "invalid" }, 400);
	const uses = await bridge.card(sessionId, callId);
	const granted = uses === void 0 ? void 0 : grantedParams(uses, source.name, params);
	if (granted === void 0) return reply({ code: uses === void 0 ? "no-card" : "not-declared" }, 403);
	const { reading } = await bridge.read(source, {
		caller: { sessionId },
		params: granted,
		timeZone: short(body["timeZone"])
	});
	return reply({ reading });
}
const MAX_PARAM_TEXT = 200;
/**
* Answer one request for links from a card's browser half. The page names a
* call; links are given only for a source that call declared and was not refused.
* @param bridge - the registry.
* @param request - an authenticated request from the owner's dsh web page.
* @returns `{ items }`, or an error status.
*/
async function handleMediaRequest(bridge, request) {
	const text = await request.text();
	if (text.length > MAX_MEDIA_REQUEST_CHARS) return reply({ code: "invalid" }, 400);
	let body;
	try {
		const parsed = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null) return reply({ code: "invalid" }, 400);
		body = parsed;
	} catch {
		return reply({ code: "invalid" }, 400);
	}
	const refs = mediaRefsFrom(body["refs"]);
	const size = body["size"];
	if (!isDataName(body["source"]) || refs === void 0 || size !== "thumb" && size !== "full") return reply({ code: "invalid" }, 400);
	const source = bridge.source(body["source"]);
	if (source?.media === void 0) return reply({ code: "not-offered" }, 404);
	const short = (value) => typeof value === "string" && value !== "" && value.length <= MAX_PARAM_TEXT ? value : void 0;
	const sessionId = short(body["sessionId"]);
	const callId = short(body["callId"]);
	if (sessionId === void 0 || callId === void 0) return reply({ code: "invalid" }, 400);
	const uses = await bridge.card(sessionId, callId);
	if (uses === void 0 || !uses.some((use) => use.source === source.name)) return reply({ code: uses === void 0 ? "no-card" : "not-declared" }, 403);
	return reply({ items: await bridge.media(source, {
		caller: { sessionId },
		refs,
		size
	}) });
}
/** Largest media request body the route reads: 120 references of 200 characters, and the rest. */
const MAX_MEDIA_REQUEST_CHARS = 32768;
/** Largest press body the route reads: the form's values, and the rest. */
const MAX_ACTION_REQUEST_CHARS = 12288;
/**
* Hand one press from a card's browser half to its conversation. The page
* names a call; a press counts only for a card the Host recorded in that
* conversation, for a tool the deployment lists.
* @param bridge - the registry.
* @param request - an authenticated request from the owner's dsh web page.
* @returns the outcome, or an error status.
*/
async function handleActionRequest(bridge, request) {
	const text = await request.text();
	if (text.length > MAX_ACTION_REQUEST_CHARS) return reply({ code: "invalid" }, 400);
	let body;
	try {
		const parsed = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null) return reply({ code: "invalid" }, 400);
		body = parsed;
	} catch {
		return reply({ code: "invalid" }, 400);
	}
	const args = actionArgsFrom(body["args"]);
	const label = typeof body["label"] === "string" ? body["label"].slice(0, 40) : "";
	if (!isDataName(body["action"]) || args === void 0) return reply({ code: "invalid" }, 400);
	if (!bridge.actions().includes(body["action"])) return reply({ code: "not-offered" }, 404);
	const short = (value) => typeof value === "string" && value !== "" && value.length <= MAX_PARAM_TEXT ? value : void 0;
	const sessionId = short(body["sessionId"]);
	const callId = short(body["callId"]);
	if (sessionId === void 0 || callId === void 0) return reply({ code: "invalid" }, 400);
	if (await bridge.card(sessionId, callId) === void 0) return reply({ code: "no-card" }, 403);
	return reply(await bridge.act({ sessionId }, {
		action: body["action"],
		args,
		label
	}));
}
/**
* Find a call's card in the record of its conversation.
* @param events - the conversation's events, in log order.
* @param callId - the call.
* @returns its declared sources with the readings it was given, or undefined when the call made no card.
*/
function recordedCard(events, callId) {
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const { type, data } = events[index];
		if (type !== "tool/result") continue;
		const { message, meta: recorded } = data;
		if (message?.source?.callId !== callId) continue;
		const meta = message.isError === true ? void 0 : visualizeMetaFrom(recorded);
		return meta === void 0 ? void 0 : meta.data ?? [];
	}
}
/**
* Provide the registry and, where the Host has the `/api` channel, the route
* the cards read through. The channel authenticates the browser, checks Host
* and Origin, and lets only the owner reach the route.
* @param ctx - registrant context.
* @param config - validated deployment configuration.
*/
function apply(ctx, config) {
	const bridge = new VisualizeBridge(config, Date.now, async (sessionId, callId) => {
		const query = ctx.get("sessionQuery");
		if (typeof query?.observeSession !== "function") return void 0;
		const observation = await query.observeSession(sessionId, {
			signal: AbortSignal.timeout(config.readTimeoutMs),
			projectionMode: "none"
		});
		try {
			return recordedCard(observation.events, callId);
		} finally {
			observation[Symbol.dispose]();
		}
	});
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
		scope.effect(() => register({
			path: MEDIA_ROUTE_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => await handleMediaRequest(bridge, request)
		}), "dsh-visualize: output links route");
		scope.effect(() => register({
			path: ACTION_ROUTE_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => await handleActionRequest(bridge, request)
		}), "dsh-visualize: card press route");
	});
}
//#endregion
export { ACTION_UNOFFERED, Config, UNAVAILABLE, VisualizeBridge, apply, boundData, handleActionRequest, handleDataRequest, handleMediaRequest, name, recordedCard };
