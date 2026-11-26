import z from "@deepseek-ai/schemastery";
import { Context } from "@deepseek-ai/cordis";

//#region src/data-protocol.d.ts
/** Which file of an output a link is for: a small image or a frame, or the file itself. */
type MediaSize = 'thumb' | 'full';
/** A link to one output, valid until `expiresAt` (ms), or why there is none. */
type MediaItem = {
  ref: string;
  url: string;
  expiresAt: number;
  kind: 'image' | 'video';
  w?: number;
  h?: number;
  sec?: number;
} | {
  ref: string;
  failure: string;
};
/** Parameters of one read: names the source knows, scalar values. */
type DataParams = Record<string, string | number | boolean>;
/** Any JSON. */
type DataJson = string | number | boolean | null | DataJson[] | {
  [key: string]: DataJson;
};
/** JSON a source answers with. */
type DataValue = Record<string, DataJson>;
/** One reading of a source: its data, or why there is none. */
type DataReading = {
  at: number;
  data: DataValue;
} | {
  at: number;
  failure: string;
  refused?: true;
};
/** One source a card declared, and the reading its call recorded. */
interface CardData {
  source: string;
  /** The source's name for the reader, shown in the card header. */
  label: string;
  /** Parameters the declaration fixed; the frame may add others, never change these. */
  params: DataParams;
  /** What the source answered when the card was made, so replay draws the card as it was. */
  reading: DataReading;
  /**
   * Origins the source's output links come from, recorded when the card was
   * made; the card's document lets images and media load from them and from
   * nowhere else. Absent for a source without outputs, and for a refused one.
   */
  mediaHosts?: string[];
}
/** One value of a form: text, a number, a switch, or several choices. */
type ActionValue = string | number | boolean | string[];
/** The values of a form, by control name. */
type ActionArgs = Record<string, ActionValue>;
/** What became of a press: handed to the conversation, or why not. */
type ActionOutcome = {
  outcome: 'sent';
} | {
  outcome: 'refused' | 'failed';
  text: string;
};
//#endregion
//#region src/bridge.d.ts
/** Cordis plugin name. */
declare const name = "dsh-visualize-bridge";
/** Who asks for a reading, as the Host knows it. */
interface DataCaller {
  /** The conversation the card belongs to. */
  readonly sessionId: string | undefined;
  /**
   * The messages of that conversation, newest last, while the call that makes a
   * card runs. A later read has none: the turn that made the card is over, and
   * was asked about when it ran.
   */
  readonly messages?: (() => readonly unknown[]) | undefined;
}
/** What one read is for. */
interface DataReadRequest {
  readonly params: DataParams;
  /** The conversation the card belongs to, for sources that mean something inside one. */
  readonly sessionId?: string | undefined;
  /** The reader's time zone, for sources that group by day. */
  readonly timeZone?: string | undefined;
  readonly signal: AbortSignal;
}
/** What a source answers. */
interface DataAnswer {
  /** JSON for the card; bounded by the bridge. */
  readonly data: DataValue;
  /** One line for the model, with the numbers that matter. */
  readonly summary: string;
}
/** A service a card can read. */
interface DataSource {
  /** Name a card declares, a lowercase identifier. */
  readonly name: string;
  /** Name for the reader, shown in the card header. */
  readonly label: string;
  /** For the model: what it reports, its parameters, and its fields. */
  readonly description: string;
  /**
   * An answer younger than this is given again instead of asking the service;
   * a function decides per read, for a source whose parameters ask for things
   * that change at different speeds.
   */
  readonly freshMs: number | ((params: DataParams) => number);
  /** Field of `data` holding rows; rows go from its end until the answer fits, and `more` counts them. */
  readonly rows?: string | undefined;
  /**
   * Size ceiling in bytes of one answer a card's browser half reads, where it
   * is above the deployment's. What is recorded with a card stays within the
   * deployment's ceiling.
   */
  readonly maxBytes?: number | undefined;
  /** Links to the outputs its rows name, where it has any. */
  readonly media?: DataMedia | undefined;
  /** For the model, where a call gets nothing: who may have this source. */
  readonly rule: string;
  /**
   * Whether this caller may have the source now. Asked before every read, also
   * one that would be answered from an earlier reading, and again before the
   * answer is given.
   */
  admits(caller: DataCaller): boolean | Promise<boolean>;
  /**
   * Read the service now. An error whose `expose` is true has a message for
   * the reader; any other reads as unavailable.
   */
  read(request: DataReadRequest): Promise<DataAnswer>;
}
/** The outputs a source's rows name by reference, and how to get links to them. */
interface DataMedia {
  /** Origins its links come from, such as `https://bucket.example.com`; a card loads images and media from these alone. */
  readonly hosts: readonly string[];
  /**
   * Links for references, in their order: each for one file and short-lived.
   * Who may see which output is the service's to decide; a failure's text is
   * for the reader. The links go to the card's browser half only, never into
   * a record or to the model.
   */
  read(refs: readonly string[], size: MediaSize, request: {
    readonly sessionId?: string | undefined;
    readonly signal: AbortSignal;
  }): Promise<readonly MediaItem[]>;
}
/** A reader's press on a card's form, for the conversation the card is in. */
interface CardAction {
  readonly sessionId: string;
  /** The tool the form asks for, one the deployment lists. */
  readonly action: string;
  /** The form's values, as the reader left them. */
  readonly args: ActionArgs;
  /** The pressed button's words. */
  readonly label: string;
}
/**
 * Who hands a press to the conversation. A card never calls a tool itself: the
 * actor puts the reader's request into the conversation as the reader's own
 * message, and the conversation's agent makes the call, with every check the
 * tool has.
 */
interface CardActor {
  /** For the reader, where a press is refused: who may press. */
  readonly rule: string;
  /** Whether a press in this conversation may be handed on now. */
  admits(caller: DataCaller): boolean | Promise<boolean>;
  /** Hand it on; resolves once the conversation has it. An error whose `expose` is true has a message for the reader. */
  act(action: CardAction): Promise<void>;
}
/** One read through the bridge: what the card gets, and the model's line. */
interface BridgeReading {
  readonly reading: DataReading;
  readonly summary: string;
}
/** Deployment configuration. */
interface Config {
  /** Sources cards may use, by name, in the order the skill lists them. None by default. */
  sources: string[];
  /** Sources one card may declare. */
  maxSources: number;
  /** Size ceiling in bytes of one answer, as recorded with the card. */
  maxAnswerBytes: number;
  /** How long one read may take. */
  readTimeoutMs: number;
  /** Tools a card's form may ask for, by name. None by default. */
  actions: string[];
}
/** Schemastery configuration validated by the Loader. */
declare const Config: z<Config>;
/** Failure text where a source gave none for the reader. */
declare const UNAVAILABLE = "\u6682\u65F6\u8BFB\u4E0D\u5230";
/** Where a press asks for a tool no card may ask for here. */
declare const ACTION_UNOFFERED = "\u8FD9\u5F20\u5361\u4E0A\u7684\u6309\u94AE\u5728\u8FD9\u91CC\u4E0D\u80FD\u7528";
/** What a call declared and was given. */
type CardUse = Pick<CardData, 'source' | 'params'>;
/** Find a call in the Host's record of its conversation; undefined when it made no card. */
type CardLookup = (sessionId: string, callId: string) => Promise<readonly CardData[] | undefined>;
/**
 * Fit an answer into the size ceiling by dropping rows from its end.
 * @param data - the answer.
 * @param rows - the field holding its rows, if any.
 * @param maxBytes - the ceiling.
 * @returns the answer, or undefined when it does not fit without rows either.
 */
declare function boundData(data: DataValue, rows: string | undefined, maxBytes: number): DataValue | undefined;
/** The registry of sources and the reads of them. */
declare class VisualizeBridge {
  private readonly config;
  private readonly now;
  private readonly lookup;
  private readonly registered;
  private readonly watchers;
  private readonly readings;
  private readonly cards;
  private actor;
  /**
   * @param config - validated deployment configuration.
   * @param now - the clock.
   * @param lookup - the Host's record of calls; without one, only the calls of this run are known.
   */
  constructor(config: Config, now?: () => number, lookup?: CardLookup);
  /** Sources one card may declare. */
  get maxSources(): number;
  /**
   * Offer a service to cards. It is readable only when the deployment lists it.
   * @param source - the source.
   * @returns its removal.
   */
  register(source: DataSource): () => void;
  /**
   * Take presses on cards' forms. One actor at a time.
   * @param actor - who hands a press to its conversation.
   * @returns its removal.
   */
  registerActor(actor: CardActor): () => void;
  /**
   * The tools a card's form may ask for now.
   * @returns the deployment's list where an actor takes presses, else none.
   */
  actions(): string[];
  /**
   * Hand a reader's press to its conversation, for a caller the actor admits.
   * @param caller - the conversation of the card.
   * @param action - the tool asked for, with the form's values and the button's words.
   * @returns whether it was handed on, or why not.
   */
  act(caller: DataCaller, {
    action,
    args,
    label
  }: Omit<CardAction, 'sessionId'>): Promise<ActionOutcome>;
  /**
   * Hear when a source is offered or withdrawn, so that what tells the model
   * about the sources is said again.
   * @param listener - called after each change; it reads {@link sources} itself.
   * @returns its removal.
   */
  watch(listener: () => void): () => void;
  private changed;
  /**
   * The sources cards may use now.
   * @returns the registered ones the deployment lists, in its order.
   */
  sources(): DataSource[];
  /**
   * A source cards may use.
   * @param source - its name.
   * @returns the source, or undefined when the deployment does not list it or nothing registered it.
   */
  source(source: string): DataSource | undefined;
  /**
   * Remember what a call that just made a card declared, for its later reads.
   * @param sessionId - the conversation of the call.
   * @param callId - the call.
   * @param data - what it declared, with the readings it was given.
   */
  noteCard(sessionId: string, callId: string, data: readonly CardData[]): void;
  /**
   * What a recorded call declared and was given.
   * @param sessionId - the conversation the call is said to belong to.
   * @param callId - the call.
   * @returns its declared sources, or undefined when that conversation has no such card.
   */
  card(sessionId: string, callId: string): Promise<readonly CardUse[] | undefined>;
  private remember;
  /**
   * Read one source for a caller, or give the reading that is young enough. A
   * failure is a reading too, so a card and the model can say what is missing;
   * a refusal says nothing of the source.
   * @param source - a source from {@link sources}.
   * @param request - caller, parameters and zone.
   * @returns the reading and the model's line.
   */
  read(source: DataSource, {
    caller,
    params,
    timeZone
  }: {
    readonly caller: DataCaller;
    readonly params: DataParams;
    readonly timeZone?: string | undefined;
  }): Promise<BridgeReading>;
  /**
   * A reading as a card's record keeps it: within the deployment's size
   * ceiling, rows dropped from the end, whatever the source's own ceiling
   * for the reads that follow.
   * @param source - the source read.
   * @param reading - the reading.
   * @returns the reading to record.
   */
  recorded(source: DataSource, reading: DataReading): DataReading;
  /**
   * Links to outputs of a source, for a caller it admits. Nothing is shared or
   * kept: each link is fresh, and is never recorded.
   * @param source - a source from {@link sources} that has media.
   * @param request - caller, references and size.
   * @returns one item per reference, in order; a refusal or failure is a failure item for each.
   */
  media(source: DataSource, {
    caller,
    refs,
    size
  }: {
    readonly caller: DataCaller;
    readonly refs: readonly string[];
    readonly size: MediaSize;
  }): Promise<MediaItem[]>;
  private admits;
  private refuse;
  private shared;
  private ask;
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Services generated cards may read. */
    visualizeBridge: VisualizeBridge;
  }
}
/**
 * Answer one read from a card's browser half. The page names a call; what it
 * may read is what the Host recorded for that call in that conversation.
 * @param bridge - the registry.
 * @param request - an authenticated request from the owner's dsh web page.
 * @returns `{ reading }`, or an error status.
 */
declare function handleDataRequest(bridge: VisualizeBridge, request: Request): Promise<Response>;
/**
 * Answer one request for links from a card's browser half. The page names a
 * call; links are given only for a source that call declared and was not refused.
 * @param bridge - the registry.
 * @param request - an authenticated request from the owner's dsh web page.
 * @returns `{ items }`, or an error status.
 */
declare function handleMediaRequest(bridge: VisualizeBridge, request: Request): Promise<Response>;
/**
 * Hand one press from a card's browser half to its conversation. The page
 * names a call; a press counts only for a card the Host recorded in that
 * conversation, for a tool the deployment lists.
 * @param bridge - the registry.
 * @param request - an authenticated request from the owner's dsh web page.
 * @returns the outcome, or an error status.
 */
declare function handleActionRequest(bridge: VisualizeBridge, request: Request): Promise<Response>;
/**
 * Find a call's card in the record of its conversation.
 * @param events - the conversation's events, in log order.
 * @param callId - the call.
 * @returns its declared sources with the readings it was given, or undefined when the call made no card.
 */
declare function recordedCard(events: readonly {
  readonly type: string;
  readonly data: unknown;
}[], callId: string): readonly CardData[] | undefined;
/**
 * Provide the registry and, where the Host has the `/api` channel, the route
 * the cards read through. The channel authenticates the browser, checks Host
 * and Origin, and lets only the owner reach the route.
 * @param ctx - registrant context.
 * @param config - validated deployment configuration.
 */
declare function apply(ctx: Context, config: Config): void;
//#endregion
export { CardData as S, handleActionRequest as _, CardLookup as a, name as b, DataAnswer as c, DataReadRequest as d, DataSource as f, boundData as g, apply as h, CardActor as i, DataCaller as l, VisualizeBridge as m, BridgeReading as n, CardUse as o, UNAVAILABLE as p, CardAction as r, Config as s, ACTION_UNOFFERED as t, DataMedia as u, handleDataRequest as v, recordedCard as x, handleMediaRequest as y };