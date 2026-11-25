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
* Narrow one reading off the wire or out of persisted meta.
* @param value - the raw value.
* @returns the reading, or undefined when malformed.
*/
function dataReadingFrom(value) {
	if (typeof value !== "object" || value === null) return void 0;
	const { at, data, failure } = value;
	if (typeof at !== "number" || !Number.isFinite(at)) return void 0;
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
		const { source, label, params, reading } = entry;
		const fixed = dataParamsFrom(params);
		const recorded = dataReadingFrom(reading);
		if (!isDataName(source) || typeof label !== "string" || fixed === void 0 || recorded === void 0) return [];
		return [{
			source,
			label,
			params: fixed,
			reading: recorded
		}];
	});
}
//#endregion
export { isDataName as a, dataParamsFrom as i, cardDataFrom as n, dataKey as r, DATA_ROUTE_PATH as t };
