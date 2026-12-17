"use strict";
var EditCard = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // main.ts
  var main_exports = {};
  __export(main_exports, {
    mount: () => mount
  });

  // util.ts
  var $ = (id) => document.getElementById(id);
  function make(tag, className = "", content = "") {
    const node = document.createElement(tag);
    if (className !== "") node.className = className;
    if (content !== "") node.textContent = content;
    return node;
  }
  var still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  var noHover = () => matchMedia("(hover: none)").matches;
  var typing = (target) => target instanceof HTMLElement && target.closest("textarea,input") !== null;
  var PATHS = {
    undo: '<path d="M7.500 4 4 7.500 7.500 11"/><path d="M4 7.500h7.200a4.300 4.300 0 0 1 0 8.600H8"/>',
    redo: '<path d="M12.500 4 16 7.500 12.500 11"/><path d="M16 7.500H8.800a4.300 4.300 0 0 0 0 8.600H12"/>',
    play: '<path class="solid" d="M6.500 3.600v12.800a.6.600 0 0 0 .920.500l9.900-6.400a.6.600 0 0 0 0-1l-9.900-6.400a.6.600 0 0 0-.920.500Z"/>',
    pause: '<path class="solid" d="M5.500 4h3v12h-3zM11.500 4h3v12h-3z"/>',
    single: '<rect x="3" y="4" width="14" height="12" rx="2.500"/><path class="solid" d="M8.300 7.300v5.400l4.200-2.700z"/>',
    split: '<path d="M10 3v14"/><path d="M6.500 6.500 3 10l3.500 3.500M13.500 6.500 17 10l-3.500 3.500"/>',
    join: '<path d="M2.500 10H8M17.500 10H12"/><path d="M5 7l3 3-3 3M15 7l-3 3 3 3"/>',
    remove: '<path d="M4 5.500h12M8 5.500V4h4v1.500M5.500 5.500l.7 9.300A1.300 1.300 0 0 0 7.500 16h5a1.300 1.300 0 0 0 1.300-1.200l.7-9.300M8.500 8.500v4.500M11.500 8.500v4.500"/>',
    mute: '<path d="M4 8v4h2.500L10 15V5L6.500 8z"/><path d="m13 8 4 4M17 8l-4 4"/>',
    cite: '<path d="M7 5.500 3.500 9 7 12.500"/><path d="M3.500 9h8a5 5 0 0 1 5 5v1"/>',
    again: '<path d="M15.800 8.200A6 6 0 1 0 16 11.500"/><path d="M16.300 4.300v4h-4"/>',
    check: '<path d="m4.500 10.500 3.600 3.500 7.400-8"/>',
    close: '<path d="m5.500 5.500 9 9M14.500 5.500l-9 9"/>',
    compare: '<rect x="3" y="4.500" width="6" height="11" rx="1.500"/><rect x="11" y="4.500" width="6" height="11" rx="1.500"/>',
    send: '<path d="M10 16V4.500M5.200 9.300 10 4.500l4.800 4.800"/>',
    plus: '<path d="M10 4v12M4 10h12"/>',
    alert: '<path d="M10 6v4.800M10 13.800v.1"/><circle cx="10" cy="10" r="7"/>'
  };
  var icon = (name) => `<svg viewBox="0 0 20 20" aria-hidden="true">${PATHS[name] ?? ""}</svg>`;
  function springEasing(stiffness, damping) {
    const w0 = Math.sqrt(stiffness);
    const zeta = damping / (2 * w0);
    const at = (t) => {
      if (zeta >= 1) return 1 - (1 + w0 * t) * Math.exp(-w0 * t);
      const wd = w0 * Math.sqrt(1 - zeta * zeta);
      return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + zeta * w0 / wd * Math.sin(wd * t));
    };
    let end = 0.05;
    while (end < 2 && Math.abs(1 - at(end)) > 1e-3) end += 0.01;
    const points2 = Array.from({ length: 25 }, (_value, index) => (index === 24 ? 1 : at(end * index / 24)).toFixed(4));
    return { duration: Math.round(end * 1e3), easing: `linear(${points2.join(",")})` };
  }
  var SHAPE = springEasing(400, 31.2);
  var TAP = springEasing(900, 48);
  var LIST = springEasing(484, 35.2);
  var POP = springEasing(500, 22);
  var GLIDE = springEasing(1e3, 63);
  function play(node, frames, curve, options = {}) {
    if (still()) return void 0;
    return node.animate(frames, { duration: curve.duration, easing: curve.easing, fill: "backwards", ...options });
  }
  function flip(nodes2, change, curve = LIST) {
    if (still()) {
      change();
      return;
    }
    const before3 = /* @__PURE__ */ new Map();
    for (const node of nodes2()) before3.set(node, node.getBoundingClientRect());
    change();
    for (const node of nodes2()) {
      const was = before3.get(node);
      if (was === void 0) continue;
      const now2 = node.getBoundingClientRect();
      const dx = was.left - now2.left, dy = was.top - now2.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      node.animate([{ transform: `translate(${String(dx)}px,${String(dy)}px)` }, { transform: "none" }], { duration: curve.duration, easing: curve.easing });
    }
  }
  var clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  function clock(ms) {
    const tenths = Math.floor(ms / 100 + 1e-6);
    return `${String(Math.floor(tenths / 600))}:${String(Math.floor(tenths / 10) % 60).padStart(2, "0")}.${String(tenths % 10)}`;
  }
  var seconds = (ms) => (ms / 1e3).toFixed(1);
  function happened(el, name) {
    return new Promise((resolve) => {
      el.addEventListener(name, () => {
        resolve();
      }, { once: true });
    });
  }
  function say(message) {
    $("say").textContent = message;
  }
  function arrange(parent, children) {
    const keep = new Set(children);
    for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
    children.forEach((child, index) => {
      if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null);
    });
  }

  // skeleton.ts
  var button = (id, name, label, extra = "") => `<button class="btn" id="${id}" type="button" title="${label}"${extra}>${icon(name)}<span>${label}</span></button>`;
  var MARKUP = `<section class="card" aria-label="剪辑">
  <header class="top">
    <h1><span id="title"></span><span id="episodes" class="eps" hidden></span> <span id="selectionCount" class="selection-count" hidden></span></h1>
    <div class="group">
      <button class="btn icon" id="undo" type="button" aria-label="撤销" title="撤销">${icon("undo")}</button>
      <button class="btn icon" id="redo" type="button" aria-label="重做" title="重做">${icon("redo")}</button>
    </div>
  </header>
  <div class="view" id="view">
    <div class="pics">
      <div class="pic old" id="old" hidden><video playsinline muted preload="auto"></video><span class="badge used" id="oldNo"></span></div>
      <div class="pic main" id="pic">
        <video class="seq" playsinline preload="auto"></video><video class="seq" playsinline preload="auto"></video><video class="look" playsinline preload="auto"></video>
        <span class="badge" id="lookNo" hidden></span>
        <button class="out" id="out" type="button" aria-label="回到剪辑" title="回到剪辑" hidden>${icon("close")}</button>
      </div>
    </div>
    <div class="shelf" id="shelf" role="listbox" aria-label="这个镜头的各版" hidden></div>
  </div>
  <div class="tools" role="toolbar" aria-label="剪辑">
    <div class="group leading">
      <span class="clock"><b id="now">0:00.0</b> / <span id="total">0:00.0</span></span>
      <button class="playing" id="play" type="button" aria-label="播放全片"></button>
      <button class="btn multi" id="multi" type="button" aria-pressed="false" title="选择多个镜头">多选</button>
    </div>
    <div class="group edit-actions">
      ${button("split", "split", "分割")}
      ${button("join", "join", "合并")}
      ${button("remove", "remove", "删除")}
      ${button("mute", "mute", "静音", ' aria-pressed="false"')}
    </div>
    <div class="group request-actions">
      <button class="pill black" id="cite" type="button">引用</button>
      <button class="pill white" id="again" type="button">再出一版</button>
    </div>
    <div class="side">
      <button class="btn" id="compare" type="button" aria-pressed="false" hidden>${icon("compare")}<span>对比</span></button>
      <button class="btn use" id="adopt" type="button" hidden>${icon("check")}<span>采用</span></button>
    </div>
  </div>
  <p id="generationIssue" class="generation-issue" role="status" hidden></p>
  <div class="strip" id="strip">
    <div class="lane" id="lane">
      <div class="ruler" id="ruler" role="slider" tabindex="0" aria-label="播放定位" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"></div>
      <div class="track" id="track" role="listbox" aria-multiselectable="true" aria-label="镜头"></div>
      <div class="marks" id="marks"></div>
      <div class="head" id="head"></div>
    </div>
  </div>
  <div class="sr" id="say" role="status" aria-live="polite"></div>
</section>`;
  var root = document.getElementById("root") ?? document.body;
  root.innerHTML = MARKUP;

  // ../src/cut.ts
  var MIN_CLIP_MS = 100;
  function rangeOf(take2, span) {
    const scale2 = (take2.hi - take2.lo) / (take2.to - take2.from);
    return [Math.round(take2.lo + (span.from - take2.from) * scale2), Math.round(take2.lo + (span.to - take2.from) * scale2)];
  }
  function covers(take2, span) {
    return take2.video === span.video && take2.from <= span.from + 1 && take2.to >= span.to - 1;
  }
  function rowOf({ id, span, take: take2, shot, inMs, outMs, volume }) {
    const [lo, hi] = rangeOf(take2, span);
    const start2 = inMs === void 0 || !Number.isFinite(inMs) ? lo : Math.max(lo, Math.min(Math.round(inMs), hi - Math.min(MIN_CLIP_MS, hi - lo)));
    const end = outMs === void 0 || !Number.isFinite(outMs) ? hi : Math.max(start2 + Math.min(MIN_CLIP_MS, hi - start2), Math.min(Math.round(outMs), hi));
    const level = volume === void 0 || !Number.isFinite(volume) || volume < 0 ? 1 : volume;
    const row = { id, video: span.video, from: span.from, to: span.to, take: take2.key, source: take2.source, lo, hi, inMs: start2, outMs: end, volume: level, volumeBeforeMute: level > 0 ? level : 1, trims: {} };
    return shot === void 0 ? row : { ...row, shot };
  }
  function clipOf(row) {
    const { id, video, from, to, take: take2, source, lo, hi, inMs, outMs, volume, shot } = row;
    const clip = { id, video, from, to, take: take2, source, lo, hi, inMs, outMs, volume };
    return shot === void 0 ? clip : { ...clip, shot };
  }
  var listOf = (rows) => `${JSON.stringify(rows.map(clipOf), null, 2)}
`;
  function changed(rows, id, change) {
    const index = rows.findIndex((row2) => row2.id === id);
    const row = rows[index];
    return row === void 0 ? void 0 : rows.with(index, change(row));
  }
  function pieceId(rows, id) {
    const root2 = id.replace(/~\d+$/u, "");
    let index = 2;
    while (rows.some((row) => row.id === `${root2}~${String(index)}`)) index += 1;
    return `${root2}~${String(index)}`;
  }
  var Cut = class {
    #present;
    #past = [];
    #future = [];
    /** The list before the outermost open gesture. */
    #base;
    #depth = 0;
    /**
     * @param clips - The clips of the first video, in order.
     */
    constructor(clips) {
      this.#present = clips.map(rowOf);
    }
    #edit(change) {
      const before3 = this.#present;
      const after2 = change(before3);
      if (after2 === void 0 || listOf(after2) === listOf(before3)) return false;
      this.#present = after2;
      if (this.#depth === 0) {
        this.#past.push(before3);
        this.#future = [];
      }
      return true;
    }
    /**
     * The list, in order.
     * @returns One row per clip.
     */
    clips() {
      return this.#present.map(clipOf);
    }
    /**
     * The list as text, for whoever builds on it.
     * @returns Indented JSON of {@link Cut.clips}, with a closing newline.
     */
    toJson() {
      return listOf(this.#present);
    }
    /**
     * One clip.
     * @param id - The clip's id.
     * @returns The clip, or undefined when there is none with this id.
     */
    clip(id) {
      return this.clips().find((clip) => clip.id === id);
    }
    /** Length of the whole cut. */
    get durationMs() {
      return this.#present.reduce((sum2, row) => sum2 + row.outMs - row.inMs, 0);
    }
    /**
     * A video arrives at the end of the list. Nobody edited, so undo and redo keep it.
     * @param clips - The clips of the new video, in order.
     */
    arrive(clips) {
      const added = clips.map(rowOf);
      const append = (rows) => [...rows, ...added];
      this.#present = append(this.#present);
      this.#past = this.#past.map(append);
      this.#future = this.#future.map(append);
      if (this.#base !== void 0) this.#base = append(this.#base);
    }
    /**
     * Show the clips that use one version in another, without an undo step: a placeholder whose video has arrived, or a version
     * chosen somewhere else. Each clip shows the whole stretch the new version gives it; undo and redo keep the change. The same
     * version from another file (a version that played through a preview and is now a file of the project) keeps the trim, at the
     * same place in the picture.
     * @param key - The key of the version the clips use now.
     * @param take - The version they use from now on; it has to show the stretch of each clip.
     * @param only - Only these clips, when given.
     * @returns The ids of the clips that changed.
     */
    retake(key, take2, only) {
      const changed2 = /* @__PURE__ */ new Set();
      const swap = (rows) => rows.map((row) => {
        if (row.take !== key || only !== void 0 && !only.has(row.id) || !covers(take2, row)) return row;
        const [lo, hi] = rangeOf(take2, row);
        if (key === take2.key) {
          if (row.source === take2.source && row.lo === lo && row.hi === hi) return row;
          changed2.add(row.id);
          const scale2 = (hi - lo) / Math.max(1, row.hi - row.lo);
          const inMs = Math.min(hi - 1, Math.max(lo, Math.round(lo + (row.inMs - row.lo) * scale2)));
          const outMs = Math.max(inMs + 1, Math.min(hi, Math.round(lo + (row.outMs - row.lo) * scale2)));
          return { ...row, source: take2.source, lo, hi, inMs, outMs };
        }
        changed2.add(row.id);
        return { ...row, take: take2.key, source: take2.source, lo, hi, inMs: lo, outMs: hi, trims: {} };
      });
      this.#present = swap(this.#present);
      this.#past = this.#past.map(swap);
      this.#future = this.#future.map(swap);
      if (this.#base !== void 0) this.#base = swap(this.#base);
      return [...changed2];
    }
    /**
     * Move the in-point inside the shot. Later clips follow.
     * @param id - The clip.
     * @param inMs - The wanted point in the media file; it is held inside the shot and short of the out-point.
     * @returns Whether the clip changed.
     */
    trimLeft(id, inMs) {
      if (!Number.isFinite(inMs)) return false;
      return this.#edit((rows) => changed(rows, id, (row) => {
        const next = Math.max(row.lo, Math.min(Math.round(inMs), Math.max(row.inMs, row.outMs - MIN_CLIP_MS)));
        return { ...row, inMs: next };
      }));
    }
    /**
     * Move the out-point inside the shot. Later clips follow.
     * @param id - The clip.
     * @param outMs - The wanted point in the media file; it is held inside the shot and after the in-point.
     * @returns Whether the clip changed.
     */
    trimRight(id, outMs) {
      if (!Number.isFinite(outMs)) return false;
      return this.#edit((rows) => changed(rows, id, (row) => {
        const shortest = Math.min(MIN_CLIP_MS, row.outMs - row.inMs);
        return { ...row, outMs: row.inMs + Math.max(shortest, Math.min(row.hi, Math.round(outMs)) - row.inMs) };
      }));
    }
    /**
     * Split a clip at a point of its media.
     * @param id - The clip.
     * @param mediaMs - The point in the media file.
     * @returns The id of the right-hand clip, or undefined when a piece would be shorter than {@link MIN_CLIP_MS}.
     */
    splitClip(id, mediaMs) {
      const index = this.#present.findIndex((row2) => row2.id === id);
      const row = this.#present[index];
      if (row === void 0 || !Number.isFinite(mediaMs)) return void 0;
      const at = Math.round(mediaMs);
      if (at - row.inMs < MIN_CLIP_MS || row.outMs - at < MIN_CLIP_MS) return void 0;
      const newId = pieceId(this.#present, id);
      const clock2 = row.from + (at - row.lo) * (row.to - row.from) / (row.hi - row.lo);
      const left = { ...row, outMs: at, to: clock2, hi: at, trims: {} };
      const right = { ...row, id: newId, inMs: at, from: clock2, lo: at, trims: {} };
      return this.#edit((rows) => rows.toSpliced(index, 1, left, right)) ? newId : void 0;
    }
    /**
     * Split the clip under a point of the sequence.
     * @param sequenceMs - Time since the start of the cut.
     * @returns The id of the right-hand clip, or undefined when no clip can be split there.
     */
    splitAt(sequenceMs) {
      const at = Math.round(sequenceMs);
      let start2 = 0;
      for (const row of this.#present) {
        const end = start2 + row.outMs - row.inMs;
        if (start2 < at && at < end) return this.splitClip(row.id, row.inMs + at - start2);
        start2 = end;
      }
      return void 0;
    }
    /**
     * The next clip, when it goes on where this one stops: same video, same shot, same version, no cut between them in the media.
     * @param id - The clip.
     * @returns The next clip, or undefined.
     */
    continuation(id) {
      const index = this.#present.findIndex((row) => row.id === id);
      const left = this.#present[index], right = this.#present[index + 1];
      if (left === void 0 || right === void 0) return void 0;
      const goesOn = left.video === right.video && left.shot === right.shot && left.take === right.take && left.source === right.source && left.hi === right.lo && Math.abs(left.to - right.from) < 1;
      return goesOn ? clipOf(right) : void 0;
    }
    /**
     * Make one shot of a clip and the one that continues it. What was trimmed away between them comes back.
     * @param id - The left-hand clip.
     * @returns Whether the two were joined.
     */
    join(id) {
      const index = this.#present.findIndex((row) => row.id === id);
      const left = this.#present[index], right = this.continuation(id);
      if (left === void 0 || right === void 0) return false;
      return this.#edit((rows) => rows.toSpliced(index, 2, { ...left, to: right.to, hi: right.hi, outMs: right.outMs, trims: {} }));
    }
    /**
     * Use another version of the shot. Each version keeps the trim it had when it was last used.
     * @param id - The clip.
     * @param take - The version; it has to show the whole stretch of the clip.
     * @returns Whether the clip changed.
     */
    adopt(id, take2) {
      return this.#edit((rows) => changed(rows, id, (row) => {
        if (row.take === take2.key || !covers(take2, row)) return row;
        const [lo, hi] = rangeOf(take2, row);
        const trims = { ...row.trims, [row.take]: [row.inMs, row.outMs] };
        const [inMs, outMs] = trims[take2.key] ?? [lo, hi];
        return { ...row, source: take2.source, take: take2.key, lo, hi, inMs, outMs, trims };
      }));
    }
    /**
     * Move one clip to a place in the list.
     * @param id - The clip.
     * @param index - The place, counted without the clip itself.
     * @returns Whether the order changed.
     */
    move(id, index) {
      return this.#edit((rows) => {
        const row = rows.find((other) => other.id === id);
        if (row === void 0) return void 0;
        return rows.filter((other) => other !== row).toSpliced(Math.max(0, Math.min(index, rows.length - 1)), 0, row);
      });
    }
    /**
     * Remove a clip; later clips close the gap.
     * @param id - The clip.
     * @returns Whether the clip was there.
     */
    remove(id) {
      return this.#edit((rows) => rows.filter((row) => row.id !== id));
    }
    /**
     * Mute or unmute a clip.
     * @param id - The clip.
     * @param muted - True to mute, false to bring back the level it had.
     * @returns Whether the clip changed.
     */
    mute(id, muted) {
      return this.#edit((rows) => changed(rows, id, (row) => {
        if (row.volume === 0 === muted) return row;
        return muted ? { ...row, volumeBeforeMute: row.volume, volume: 0 } : { ...row, volume: row.volumeBeforeMute > 0 ? row.volumeBeforeMute : 1 };
      }));
    }
    /** Whether there is an edit to undo. */
    get canUndo() {
      return this.#past.length > 0;
    }
    /** Whether there is an undone edit to redo. */
    get canRedo() {
      return this.#future.length > 0;
    }
    /**
     * Take back the last undo step. Does nothing during a gesture.
     * @returns Whether the list changed.
     */
    undo() {
      const previous = this.#depth === 0 ? this.#past.pop() : void 0;
      if (previous === void 0) return false;
      this.#future.push(this.#present);
      this.#present = previous;
      return true;
    }
    /**
     * Redo the last undone step. Does nothing during a gesture.
     * @returns Whether the list changed.
     */
    redo() {
      const next = this.#depth === 0 ? this.#future.pop() : void 0;
      if (next === void 0) return false;
      this.#past.push(this.#present);
      this.#present = next;
      return true;
    }
    /** Start a drag: every edit until {@link Cut.endGesture} becomes one undo step. */
    beginGesture() {
      if (this.#depth === 0) this.#base = this.#present;
      this.#depth += 1;
    }
    /** End a drag. A drag that came back to where it started leaves no undo step. */
    endGesture() {
      if (this.#depth === 0) return;
      this.#depth -= 1;
      const base = this.#base;
      if (this.#depth > 0 || base === void 0) return;
      this.#base = void 0;
      if (listOf(base) === listOf(this.#present)) {
        this.#present = base;
        return;
      }
      this.#past.push(base);
      this.#future = [];
    }
    /**
     * Several edits as one undo step.
     * @param edits - Calls the edit operations.
     * @returns Whether the list changed.
     */
    group(edits) {
      const list = this.toJson();
      this.beginGesture();
      try {
        edits();
      } finally {
        this.endGesture();
      }
      return this.toJson() !== list;
    }
  };

  // media.ts
  var strips = /* @__PURE__ */ new Map();
  var stills = /* @__PURE__ */ new Map();
  var lengths = /* @__PURE__ */ new Map();
  var draws = [];
  var queued = false;
  var onPictures = (draw) => {
    draws.push(draw);
  };
  function arrived() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      for (const draw of draws) draw();
    });
  }
  var previewHost = () => window.museClipPreview;
  var urlOf = (source) => source;
  var mediaLength = (source) => lengths.get(source) ?? 0;
  function setLength(source, ms) {
    if (source !== "" && ms > 0) lengths.set(source, ms);
  }
  var TILE_HEIGHT = 64;
  var DISPLAY_HEIGHT = 31;
  var USUAL_PIXELS_PER_SECOND = 40;
  var MIN_INTERVAL_MS = 300;
  var MAX_INTERVAL_MS = 1500;
  var MAX_TILES = 1500;
  var MAX_STRIP_WIDTH = 6e4;
  function intervalOf(durationMs, aspect) {
    const wanted = Math.round(DISPLAY_HEIGHT * aspect / USUAL_PIXELS_PER_SECOND * 1e3);
    const most = Math.max(1, Math.min(MAX_TILES, Math.floor(MAX_STRIP_WIDTH / Math.max(1, TILE_HEIGHT * aspect))));
    return Math.max(Math.min(Math.max(wanted, MIN_INTERVAL_MS), MAX_INTERVAL_MS), Math.ceil(durationMs / most));
  }
  function want(source) {
    if (source === "" || strips.has(source) || stills.has(source)) return;
    const host2 = previewHost();
    if (host2?.previewable(source) !== true) {
      still2(source);
      return;
    }
    strips.set(source, "loading");
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      const tileH = image.naturalHeight;
      const width2 = (aspect2) => 2 * Math.round(tileH * aspect2 / 2);
      const aspect = [9 / 16, 3 / 4, 1, 4 / 3, 16 / 9].find((candidate) => width2(candidate) > 0 && image.naturalWidth % width2(candidate) === 0) ?? 9 / 16;
      const tileW = width2(aspect);
      strips.set(source, { image, count: Math.max(1, Math.round(image.naturalWidth / tileW)), intervalMs: intervalOf(mediaLength(source), aspect), tileW, tileH });
      arrived();
    };
    image.onerror = () => {
      strips.set(source, "failed");
      still2(source);
    };
    image.src = host2.filmstrip(source);
  }
  function still2(source) {
    if (stills.has(source)) return;
    stills.set(source, "loading");
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "use-credentials";
    const fail = () => {
      stills.set(source, "failed");
      video.removeAttribute("src");
      video.load();
    };
    video.onerror = fail;
    video.onloadedmetadata = () => {
      video.currentTime = Math.min(0.12, Math.max(0, video.duration - 0.05));
    };
    video.onseeked = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 144;
      canvas.height = 256;
      const context = canvas.getContext("2d");
      if (context === null) {
        fail();
        return;
      }
      const scale2 = Math.max(canvas.width / Math.max(1, video.videoWidth), canvas.height / Math.max(1, video.videoHeight));
      const sw = canvas.width / scale2, sh = canvas.height / scale2;
      try {
        context.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
      } catch {
        fail();
        return;
      }
      stills.set(source, canvas);
      video.removeAttribute("src");
      video.load();
      arrived();
    };
    video.src = source;
  }
  function drawFrame(context, source, ms, lo, hi, x, y, width2, height) {
    want(source);
    const strip2 = strips.get(source);
    if (strip2 !== void 0 && typeof strip2 !== "string") {
      const step2 = strip2.intervalMs;
      const last = strip2.count - 1;
      const first = Math.ceil((lo + 1) / step2), end = Math.floor((hi - 20) / step2);
      const near = Math.round(ms / step2);
      const index = Math.max(0, Math.min(last, first <= end ? Math.max(first, Math.min(end, near)) : near));
      const scale3 = Math.max(width2 / strip2.tileW, height / strip2.tileH);
      const sw2 = width2 / scale3, sh2 = height / scale3;
      context.drawImage(strip2.image, index * strip2.tileW + (strip2.tileW - sw2) / 2, (strip2.tileH - sh2) / 2, sw2, sh2, x, y, width2, height);
      return;
    }
    const frame = stills.get(source);
    if (frame === void 0 || typeof frame === "string") return;
    const scale2 = Math.max(width2 / frame.width, height / frame.height);
    const sw = width2 / scale2, sh = height / scale2;
    context.drawImage(frame, (frame.width - sw) / 2, (frame.height - sh) / 2, sw, sh, x, y, width2, height);
  }
  function poster(source, lo, hi, width2, height) {
    const canvas = document.createElement("canvas");
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width2 * ratio);
    canvas.height = Math.round(height * ratio);
    const context = canvas.getContext("2d");
    if (context !== null) drawFrame(context, source, lo + 120, lo, hi, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  // state.ts
  var versions = [];
  var version = (key) => versions.find((item) => item.key === key);
  var versionsOf = (span) => versions.filter((item) => item.waiting === void 0 && covers(item, span));
  var numberOf = (span, key) => versionsOf(span).findIndex((item) => item.key === key) + 1;
  var jobsOf = (span) => versionsOf(span).filter((item) => item.state === "queued" || item.state === "running");
  var freshOf = (span) => versionsOf(span).some((item) => item.fresh);
  var takeRange = (take2, span) => rangeOf(take2, span);
  function putVersion(take2, rest = {}) {
    const had = version(take2.key);
    if (had !== void 0) {
      Object.assign(had, take2, rest);
      if (rest.waiting === void 0) delete had.waiting;
      return had;
    }
    const item = { ...take2, state: "ready", progress: 1, reason: "", fresh: false, ...rest };
    versions.push(item);
    return item;
  }
  function clearVersions() {
    versions.length = 0;
  }
  var points = {};
  var cut = new Cut([]);
  function setCut(next) {
    cut = next;
  }
  var state = {
    layout: [],
    selected: void 0,
    /** Further selected clips. */
    also: /* @__PURE__ */ new Set(),
    /** The reader took every clip out of the selection; nothing is selected again by itself. */
    selectionCleared: false,
    playhead: 0,
    /** A version on the big picture instead of the cut. */
    view: void 0,
    /** A drag is going on. */
    busy: false,
    /** The reader has touched the strip. */
    touched: false
  };
  var placed = (id) => state.layout.find((item) => item.clip.id === id);
  var chosen = () => placed(state.selected);
  var total = () => cut.durationMs;
  function placedAt(ms) {
    return state.layout.find((item) => ms < item.end) ?? state.layout.at(-1);
  }
  var picked = () => state.layout.filter((item) => item.clip.id === state.selected || state.also.has(item.clip.id));
  var draws2 = [];
  var onChange = (draw) => {
    draws2.push(draw);
  };
  function refresh() {
    let at = 0;
    state.layout = cut.clips().map((clip, index) => {
      const item = { clip, start: at, end: at + clip.outMs - clip.inMs, index };
      at = item.end;
      return item;
    });
    state.playhead = Math.max(0, Math.min(state.playhead, at));
    if (chosen() === void 0 && !state.selectionCleared) state.selected = placedAt(Math.min(state.playhead, Math.max(0, at - 1)))?.clip.id;
    for (const id of [...state.also]) if (id === state.selected || placed(id) === void 0) state.also.delete(id);
    const view2 = state.view;
    if (view2 !== void 0) {
      const clip = placed(view2.clip)?.clip, take2 = version(view2.key);
      if (clip === void 0 || take2 === void 0 || !covers(take2, clip) || state.selected !== view2.clip) state.view = void 0;
    }
    for (const draw of draws2) draw();
  }
  var before = [];
  var after = [];
  var onEdit = (run2, done) => {
    before.push(run2);
    after.push(done);
  };
  function edit(change, around2 = (draw) => {
    draw();
  }) {
    for (const run2 of before) run2();
    state.view = void 0;
    let changed2 = false;
    around2(() => {
      changed2 = change();
      refresh();
    });
    if (changed2) for (const run2 of after) run2();
    return changed2;
  }

  // stage.ts
  var pic = $("pic");
  var old = $("old");
  var view = $("view");
  var shelf = $("shelf");
  var Screen = class {
    el;
    source = "";
    token = 0;
    ready = false;
    constructor(el) {
      this.el = el;
    }
    /** Whether this frame is already on screen, so that playback can start without a seek. */
    shows(clip, ms) {
      return this.source === clip.source && this.el.readyState >= 2 && !this.el.seeking && Math.abs(this.el.currentTime - (ms + 1) / 1e3) < 3e-3;
    }
    level(clip) {
      this.el.volume = Math.min(1, clip.volume);
      this.el.muted = clip.volume === 0;
    }
    /** Show one frame. Resolves to false when a later call replaced this one. */
    async cue(clip, ms) {
      const token = ++this.token;
      this.ready = false;
      this.level(clip);
      if (this.source !== clip.source) {
        this.source = clip.source;
        this.el.src = urlOf(clip.source);
      }
      if (this.el.readyState < 1) await happened(this.el, "loadedmetadata");
      if (token !== this.token) return false;
      const target = Math.max(0, Math.min((ms + 1) / 1e3, Math.max(0, this.el.duration - 0.02)));
      if (Math.abs(this.el.currentTime - target) > 5e-4 || this.el.readyState < 2) {
        this.el.currentTime = target;
        await happened(this.el, "seeked");
      }
      if (token !== this.token) return false;
      this.ready = true;
      return true;
    }
  };
  var screens = [...pic.querySelectorAll("video.seq")].map((el) => new Screen(el));
  var front = 0;
  var frontScreen = () => screens[front];
  var backScreen = () => screens[1 - front];
  function showFront() {
    screens.forEach((screen, index) => {
      screen.el.classList.toggle("front", index === front && state.layout.length > 0);
    });
  }
  function showFrame(clip, ms) {
    if (clip === void 0) {
      showFront();
      return;
    }
    void frontScreen().cue(clip, ms).then((shown3) => {
      if (shown3) showFront();
    });
  }
  function showPlayhead() {
    const at = placedAt(state.playhead);
    if (at === void 0) {
      showFront();
      return;
    }
    showFrame(at.clip, at.clip.inMs + Math.max(0, Math.min(state.playhead - at.start, at.end - at.start - 1)));
  }
  var run;
  var moved = [];
  var onPlayhead = (draw) => {
    moved.push(draw);
  };
  function drawPlayhead(follow) {
    for (const draw of moved) draw(follow);
  }
  var playingIndex = () => run?.index ?? -1;
  var isPlaying = () => run !== void 0 || looking.on;
  var continues = (left, right) => right !== void 0 && left.clip.source === right.clip.source && Math.abs(right.clip.inMs - left.clip.outMs) <= 1 && left.clip.volume === right.clip.volume;
  var unlocked = false;
  function unlock() {
    if (unlocked) return;
    unlocked = true;
    const other = backScreen().el;
    other.muted = true;
    other.play().then(() => {
      if (frontScreen().el !== other) other.pause();
    }, () => void 0);
    frontScreen().el.play().catch(() => void 0);
  }
  async function start(mode) {
    stop();
    closeTake();
    const own = chosen();
    if (mode === "single") {
      if (own === void 0) return;
      state.playhead = own.start;
    } else if (state.playhead >= total() - 1) state.playhead = 0;
    const at = mode === "single" ? own : placedAt(state.playhead);
    if (at === void 0) return;
    const mine = { mode, index: at.index, waiting: true };
    run = mine;
    const ms = at.clip.inMs + state.playhead - at.start;
    const screen = frontScreen();
    const there = screen.shows(at.clip, ms);
    unlock();
    refresh();
    if (there) {
      screen.token += 1;
      screen.level(at.clip);
    } else if (!await screen.cue(at.clip, ms) || run !== mine) return;
    showFront();
    cueNext();
    try {
      await screen.el.play();
    } catch {
      if (run === mine) stop();
      return;
    }
    if (run !== mine) return;
    mine.waiting = false;
    requestAnimationFrame(() => {
      tick(mine);
    });
  }
  function cueNext() {
    if (run === void 0 || run.mode === "single") return;
    let index = run.index;
    while (continues(state.layout[index], state.layout[index + 1])) index += 1;
    const next = state.layout[index + 1];
    if (next !== void 0) void backScreen().cue(next.clip, next.clip.inMs);
  }
  function stop() {
    looking.pause();
    if (run === void 0) return;
    run = void 0;
    for (const screen of screens) screen.el.pause();
    refresh();
  }
  function tick(mine) {
    if (run !== mine) return;
    let at = state.layout[mine.index];
    if (at === void 0) {
      stop();
      return;
    }
    const el = frontScreen().el;
    if (!mine.waiting) {
      const ms = el.currentTime * 1e3;
      while (mine.mode === "all" && ms >= at.clip.outMs && continues(at, state.layout[mine.index + 1])) {
        mine.index += 1;
        at = state.layout[mine.index];
        drawPlaying();
      }
      state.playhead = Math.max(at.start, Math.min(at.end, at.start + ms - at.clip.inMs));
      if (ms >= at.clip.outMs - 8 && !(mine.mode === "all" && continues(at, state.layout[mine.index + 1])) || el.ended) {
        if (mine.mode === "single" || mine.index + 1 >= state.layout.length) {
          state.playhead = at.end;
          stop();
          drawPlayhead(true);
          return;
        }
        mine.waiting = true;
        if (!backScreen().ready) el.pause();
      }
    }
    if (mine.waiting && backScreen().ready) {
      mine.index += 1;
      mine.waiting = false;
      front = 1 - front;
      state.playhead = state.layout[mine.index].start;
      frontScreen().el.play().catch(() => {
        if (run === mine) stop();
      });
      showFront();
      el.pause();
      cueNext();
      drawPlaying();
    }
    drawPlayhead(true);
    requestAnimationFrame(() => {
      tick(mine);
    });
  }
  var playingDraws = [];
  var onPlaying = (draw) => {
    playingDraws.push(draw);
  };
  function drawPlaying() {
    for (const draw of playingDraws) draw();
  }
  function seek(ms) {
    stop();
    closeTake();
    state.playhead = Math.max(0, Math.min(ms, total()));
    drawPlayhead(false);
    showPlayhead();
  }
  var Loop = class {
    el;
    source = "";
    lo = 0;
    hi = 0;
    token = 0;
    constructor(el) {
      this.el = el;
    }
    get at() {
      return Math.max(0, this.el.currentTime * 1e3 - this.lo);
    }
    get length() {
      return this.hi - this.lo;
    }
    get done() {
      return this.el.currentTime * 1e3 >= this.hi - 12 || this.el.ended;
    }
    async cue(source, lo, hi) {
      const token = ++this.token;
      this.lo = lo;
      this.hi = hi;
      if (this.source !== source) {
        this.source = source;
        this.el.src = urlOf(source);
      }
      if (this.el.readyState < 1) await happened(this.el, "loadedmetadata");
      if (token !== this.token) return false;
      this.el.currentTime = (lo + 1) / 1e3;
      await happened(this.el, "seeked");
      return token === this.token;
    }
    rewind() {
      this.el.currentTime = (this.lo + 1) / 1e3;
    }
    drop() {
      this.token += 1;
      this.el.pause();
    }
  };
  var look = new Loop(pic.querySelector("video.look"));
  var before2 = new Loop(old.querySelector("video"));
  before2.el.muted = true;
  var looking = {
    on: false,
    play() {
      if (this.on || state.view === void 0) return;
      this.on = true;
      if (look.done) look.rewind();
      if (state.view.compare && before2.done) before2.rewind();
      look.el.play().catch(() => {
        this.pause();
      });
      if (state.view.compare) before2.el.play().catch(() => void 0);
      requestAnimationFrame(loop);
      refresh();
    },
    pause() {
      if (!this.on) return;
      this.on = false;
      look.el.pause();
      before2.el.pause();
      refresh();
    }
  };
  function loop() {
    if (!looking.on || state.view === void 0) return;
    const pair = state.view.compare;
    if (look.done) look.el.pause();
    if (pair && before2.done) before2.el.pause();
    if (look.done && (!pair || before2.done)) {
      look.rewind();
      look.el.play().catch(() => {
        looking.pause();
      });
      if (pair) {
        before2.rewind();
        before2.el.play().catch(() => void 0);
      }
    }
    drawPlayhead(false);
    requestAnimationFrame(loop);
  }
  async function openTake(clipId, key, compare = false) {
    const clip = placed(clipId)?.clip, take2 = version(key);
    if (clip === void 0 || take2?.state !== "ready") return;
    stop();
    take2.fresh = false;
    const [lo, hi] = takeRange(take2, clip);
    const mine = { clip: clipId, key, compare: compare && key !== clip.take };
    state.view = mine;
    refresh();
    if (!await look.cue(take2.source, lo, hi) || state.view !== mine) return;
    look.el.muted = clip.volume === 0;
    view.classList.add("looking");
    if (mine.compare) {
      if (!await before2.cue(clip.source, clip.inMs, clip.outMs) || state.view !== mine) return;
      look.rewind();
    }
    looking.play();
  }
  function closeTake() {
    if (state.view === void 0 && !view.classList.contains("looking")) return;
    looking.pause();
    look.drop();
    before2.drop();
    state.view = void 0;
    view.classList.remove("looking");
    refresh();
  }
  function toggleCompare() {
    const mine = state.view;
    if (mine === void 0) return;
    void openTake(mine.clip, mine.key, !mine.compare);
  }
  function adopt(clipId, key, change) {
    const take2 = version(key), at = placed(clipId);
    if (take2?.state !== "ready" || at === void 0) return;
    take2.fresh = false;
    state.playhead = at.start;
    const number = numberOf(at.clip, key);
    if (change(() => cut.adopt(clipId, take2))) say(`镜头 ${String(at.index + 1)} 采用第 ${String(number)} 版`);
    else {
      closeTake();
      refresh();
    }
  }
  function toggle() {
    if (state.view !== void 0) {
      if (looking.on) looking.pause();
      else looking.play();
    } else if (run === void 0) void start("all");
    else stop();
  }
  var playButton = $("play");
  var now = $("now");
  var length = $("total");
  var ruler = $("ruler");
  var compared = false;
  onChange(() => {
    const mine = state.view, clip = mine === void 0 ? void 0 : placed(mine.clip)?.clip;
    if (mine === void 0) {
      view.classList.remove("looking");
      look.drop();
      before2.drop();
      looking.on = false;
    }
    const pair = mine?.compare === true;
    if (pair !== compared) {
      compared = pair;
      const from = pic.getBoundingClientRect(), side = shelf.getBoundingClientRect();
      old.hidden = !pair;
      view.classList.toggle("compare", pair);
      const to = pic.getBoundingClientRect();
      if (!still()) {
        const scale2 = from.height / Math.max(1, to.height);
        play(pic, [{ transform: `translate(${String(from.left + from.width / 2 - to.left - to.width / 2)}px,${String(from.top + from.height / 2 - to.top - to.height / 2)}px) scale(${String(scale2)})` }, { transform: "none" }], SHAPE);
        const moved2 = side.left - shelf.getBoundingClientRect().left;
        if (side.width > 0 && Math.abs(moved2) > 1) play(shelf, [{ transform: `translateX(${String(moved2)}px)` }, { transform: "none" }], SHAPE);
        if (pair) play(old, [{ opacity: 0, transform: "translateX(24px) scale(.94)" }, { opacity: 1, transform: "none" }], SHAPE);
      }
    }
    $("lookNo").textContent = clip === void 0 || mine === void 0 ? "" : String(numberOf(clip, mine.key));
    $("oldNo").innerHTML = clip === void 0 ? "" : `${String(numberOf(clip, clip.take))}${icon("check")}`;
    const other = mine !== void 0 && clip?.take !== mine.key;
    $("compare").hidden = !other;
    $("adopt").hidden = !other;
    $("lookNo").hidden = mine === void 0;
    $("out").hidden = mine === void 0;
    $("compare").setAttribute("aria-pressed", String(pair));
    const on = isPlaying();
    playButton.innerHTML = icon(on ? "pause" : "play");
    const label = on ? "暂停" : mine === void 0 ? "播放全片" : "播放这一版";
    playButton.setAttribute("aria-label", label);
    playButton.title = label;
    playButton.disabled = state.layout.length === 0;
  });
  onPlayhead(() => {
    const mine = state.view;
    now.textContent = clock(mine === void 0 ? state.playhead : Math.min(look.at, look.length));
    length.textContent = clock(mine === void 0 ? total() : look.length);
    ruler.setAttribute("aria-valuemax", String(Math.max(0, total() / 1e3)));
    ruler.setAttribute("aria-valuenow", String(state.playhead / 1e3));
    ruler.setAttribute("aria-valuetext", clock(state.playhead));
  });
  onEdit(stop, showPlayhead);
  playButton.onclick = toggle;
  $("compare").onclick = toggleCompare;
  $("out").onclick = () => {
    closeTake();
    showPlayhead();
  };
  function warm() {
    showPlayhead();
    const next = state.layout[1];
    if (next !== void 0) void backScreen().cue(next.clip, next.clip.inMs);
  }

  // strip.ts
  var PAD = 16;
  var CLIP_H = 76;
  var strip = $("strip");
  var lane = $("lane");
  var ruler2 = $("ruler");
  var track = $("track");
  var marks = $("marks");
  var head = $("head");
  var landing = false;
  var emptyWords = "没有镜头";
  var pixels = 0.024;
  var scale = () => pixels;
  function fit() {
    pixels = clamp((strip.clientWidth - PAD * 2) / Math.max(1, total()), 0.02, 0.044);
  }
  var nodes = /* @__PURE__ */ new Map();
  var drawn = /* @__PURE__ */ new Map();
  var tile = (id) => nodes.get(id);
  var tiles = () => state.layout.map((item) => nodes.get(item.clip.id)).filter(Boolean);
  function drawStrip(canvas, clip, width2) {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(width2 * ratio));
    canvas.height = Math.round(CLIP_H * ratio);
    canvas.style.width = `${String(width2)}px`;
    const context = canvas.getContext("2d");
    if (context === null) return;
    const step2 = CLIP_H * 9 / 16;
    for (let x = 0; x < width2; x += step2) {
      const ms = clip.inMs + Math.min(x + step2 / 2, width2 - 1) / scale();
      drawFrame(context, clip.source, ms, clip.inMs, clip.outMs, x * ratio, 0, step2 * ratio, CLIP_H * ratio);
    }
  }
  function makeTile(id) {
    const node = make("div", "clip");
    node.dataset.id = id;
    node.tabIndex = 0;
    node.setAttribute("role", "option");
    node.innerHTML = `<div class="box"><canvas></canvas><span class="tag"></span><span class="len"></span><span class="off">${icon("mute")}</span><span class="job"><b></b></span><i class="bar"><i></i></i><i class="dot"></i></div><i class="grip l" data-edge="l"></i><i class="grip r" data-edge="r"></i>`;
    nodes.set(id, node);
    return node;
  }
  function drawJobs() {
    for (const { clip } of state.layout) {
      const node = nodes.get(clip.id);
      if (node === void 0) continue;
      const own = version(clip.take);
      const waiting = own?.waiting;
      const job = waiting === void 0 ? jobsOf(clip).at(-1) : void 0;
      node.classList.toggle("pending", waiting !== void 0);
      node.classList.toggle("stopped", waiting !== void 0 && own?.state === "failed");
      node.classList.toggle("making", job !== void 0);
      node.classList.toggle("running", job?.state === "running" || waiting !== void 0 && own?.state === "running");
      node.classList.toggle("fresh", job === void 0 && waiting === void 0 && freshOf(clip));
      node.querySelector(".job b").textContent = waiting ?? (job === void 0 ? "" : job.state === "queued" ? "排队" : "生成中");
    }
  }
  var cited = /* @__PURE__ */ new Set();
  onChange(() => {
    const live = new Set(state.layout.map((item) => item.clip.id));
    for (const id of [...nodes.keys()]) {
      if (live.has(id)) continue;
      nodes.get(id).remove();
      nodes.delete(id);
      drawn.delete(id);
    }
    const many = picked().length > 1;
    const selectionCount = $("selectionCount");
    selectionCount.hidden = !many;
    selectionCount.textContent = many ? `已选 ${String(picked().length)} 镜` : "";
    const failed = picked().flatMap(({ clip, index }) => {
      const own = version(clip.take);
      const item = own?.waiting !== void 0 ? own : versionsOf(clip).at(-1);
      return item?.state === "failed" ? [{ item, index }] : [];
    }).at(-1);
    const issue2 = $("generationIssue");
    issue2.hidden = failed === void 0;
    issue2.textContent = failed === void 0 ? "" : `镜头 ${String(failed.index + 1)}：${failed.item.reason === "" ? "生成失败" : failed.item.reason}`;
    state.layout.forEach(({ clip, index }) => {
      const node = nodes.get(clip.id) ?? makeTile(clip.id);
      if (track.children[index] !== node) track.insertBefore(node, track.children[index] ?? null);
      const width2 = (clip.outMs - clip.inMs) * scale();
      node.style.width = `${String(width2)}px`;
      const selected = clip.id === state.selected;
      node.classList.toggle("selected", selected);
      node.classList.toggle("also", state.also.has(clip.id));
      node.classList.toggle("narrow", width2 < 46);
      node.classList.toggle("tiny", width2 < 26);
      node.classList.toggle("cited", cited.has(clip.id));
      const before3 = state.layout[index - 1]?.clip, next = state.layout[index + 1]?.clip;
      node.classList.toggle("starts", before3 !== void 0 && before3.video !== clip.video);
      node.classList.toggle("ends", next !== void 0 && next.video !== clip.video);
      node.setAttribute("aria-selected", String(selected || state.also.has(clip.id)));
      node.querySelector(".tag").textContent = String(index + 1);
      node.querySelector(".len").textContent = `${seconds(clip.outMs - clip.inMs)}s`;
      node.classList.toggle("muted", clip.volume === 0);
      node.setAttribute("aria-label", `镜头 ${String(index + 1)}，${seconds(clip.outMs - clip.inMs)} 秒${clip.volume === 0 ? "，静音" : ""}`);
      const key = `${clip.source}|${String(clip.inMs)}|${String(clip.outMs)}|${String(scale())}`;
      const had = drawn.get(clip.id);
      if (had !== key) {
        const canvas = node.querySelector("canvas");
        if (had !== void 0 && had.split("|")[0] !== clip.source && !still()) fadeOld(canvas);
        drawStrip(canvas, clip, Math.max(1, width2));
        drawn.set(clip.id, key);
      }
    });
    let empty = track.querySelector(".empty");
    if (state.layout.length === 0) {
      if (empty === null) {
        empty = make("div", "empty");
        track.append(empty);
      }
      empty.textContent = emptyWords;
    } else empty?.remove();
    drawRuler();
    drawMarks();
    drawJobs();
    for (const id of ["split", "remove", "mute", "cite", "again"]) $(id).disabled = chosen() === void 0;
    $("join").disabled = state.selected === void 0 || cut.continuation(state.selected) === void 0;
    const muted = picked().length > 0 && picked().every((item) => item.clip.volume === 0);
    $("mute").setAttribute("aria-pressed", String(muted));
    $("mute").title = muted ? "取消静音" : "静音";
    $("mute").setAttribute("aria-label", muted ? "取消静音" : "静音");
    $("undo").disabled = !cut.canUndo;
    $("redo").disabled = !cut.canRedo;
    track.classList.toggle("many", many);
    drawPlaying2();
    drawPlayhead(false);
  });
  function fadeOld(canvas) {
    const copy = make("canvas", "was");
    copy.width = canvas.width;
    copy.height = canvas.height;
    copy.style.width = canvas.style.width;
    copy.getContext("2d")?.drawImage(canvas, 0, 0);
    canvas.after(copy);
    const gone = copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, easing: "ease-out", fill: "forwards" });
    gone.onfinish = () => {
      copy.remove();
    };
  }
  function drawPlaying2() {
    const index = playingIndex();
    state.layout.forEach((item, at) => {
      nodes.get(item.clip.id)?.classList.toggle("playing", at === index);
    });
  }
  onPlaying(drawPlaying2);
  function drawRuler() {
    const end = total();
    const step2 = scale() < 0.03 ? 5e3 : 2e3;
    const want2 = Math.floor(end / step2) + 1;
    const key = `${String(want2)}|${String(scale())}`;
    if (ruler2.dataset.key === key) return;
    ruler2.dataset.key = key;
    ruler2.replaceChildren(...Array.from({ length: want2 }, (_value, index) => {
      const label = make("span", "", `${String(index * step2 / 1e3)}s`);
      label.style.left = `${String(PAD + index * step2 * scale())}px`;
      return label;
    }));
  }
  onPlayhead((follow) => {
    const x = PAD + state.playhead * scale();
    head.style.transform = `translateX(${String(x)}px)`;
    head.hidden = state.layout.length === 0;
    if (follow && (x < strip.scrollLeft + 16 || x > strip.scrollLeft + strip.clientWidth - 40)) strip.scrollLeft = Math.max(0, x - strip.clientWidth / 3);
  });
  var markNodes = /* @__PURE__ */ new Map();
  function drawMarks() {
    const wanted = [];
    const put = (key, kind, at, label, act) => {
      let node = markNodes.get(key);
      if (node === void 0) {
        node = make("button", `mark ${kind}`);
        node.type = "button";
        node.innerHTML = `<i></i><span>${icon(kind === "seam" ? "join" : "split")}</span>`;
        node.title = label;
        node.setAttribute("aria-label", label);
        markNodes.set(key, node);
      }
      node.onclick = act;
      node.style.left = `${String(at * scale())}px`;
      wanted.push(node);
    };
    if (!landing) {
      for (const { clip, start: start2, end } of state.layout) {
        if (cut.continuation(clip.id) !== void 0) put(`s|${clip.id}`, "seam", end, "合成一个镜头", () => {
          join(clip.id);
        });
        const known = points[clip.video];
        if (known === void 0 || clip.take !== `${clip.video}0`) continue;
        for (const ms of [...known.cuts, ...known.maybe]) {
          if (ms - clip.inMs < MIN_CLIP_MS || clip.outMs - ms < MIN_CLIP_MS) continue;
          put(`p|${clip.video}|${String(ms)}`, "peak", start2 + ms - clip.inMs, "在这里分开", () => {
            splitHere(clip.id, ms);
          });
        }
      }
    }
    for (const [key, node] of markNodes) if (!wanted.includes(node)) markNodes.delete(key);
    arrange(marks, wanted);
  }
  function splitHere(id, ms) {
    const at = placed(id);
    if (at === void 0) return;
    state.playhead = at.start + ms - at.clip.inMs;
    let made;
    if (edit(() => {
      made = cut.splitClip(id, ms);
      if (made !== void 0) {
        state.selected = made;
        state.also.clear();
      }
      return made !== void 0;
    })) apart(id, made);
  }
  function splitAtPlayhead() {
    let made;
    const left = placedAt(state.playhead)?.clip.id;
    if (edit(() => {
      made = cut.splitAt(state.playhead);
      if (made !== void 0) {
        state.selected = made;
        state.also.clear();
      }
      return made !== void 0;
    })) apart(left, made);
  }
  function apart(left, right) {
    const a = nodes.get(left)?.querySelector(".box"), b = nodes.get(right)?.querySelector(".box");
    if (a instanceof Element) play(a, [{ clipPath: "inset(0 0 0 0)", transform: "translateX(-5px)" }, { transform: "none" }], POP);
    if (b instanceof Element) play(b, [{ transform: "translateX(5px)" }, { transform: "none" }], POP);
  }
  function join(id) {
    const seam = placed(id)?.end;
    if (edit(() => {
      const done = cut.join(id);
      if (done) {
        state.selected = id;
        state.also.clear();
      }
      return done;
    })) {
      if (seam !== void 0) state.playhead = Math.min(seam, total());
      drawPlayhead(false);
      showPlayhead();
      const box = nodes.get(id)?.querySelector(".box");
      if (box instanceof Element) play(box, [{ transform: "scaleX(.985)" }, { transform: "none" }], POP);
    }
  }
  function joinSelected() {
    if (state.selected !== void 0) join(state.selected);
  }
  function removeSelected() {
    const gone = picked();
    const first = gone[0];
    if (first === void 0) return;
    edit(() => {
      const changed2 = cut.group(() => {
        for (const { clip } of gone) cut.remove(clip.id);
      });
      const rest = cut.clips();
      state.also.clear();
      const at = Math.min(first.index, rest.length - 1);
      state.selected = rest[at]?.id;
      state.playhead = rest.slice(0, Math.max(0, at)).reduce((sum2, clip) => sum2 + clip.outMs - clip.inMs, 0);
      return changed2;
    }, (draw) => {
      flip(tiles, draw);
    });
  }
  function toggleMute() {
    const all = picked();
    const muted = all.every((item) => item.clip.volume === 0);
    edit(() => cut.group(() => {
      for (const { clip } of all) cut.mute(clip.id, !muted);
    }));
  }
  function undo() {
    edit(() => cut.undo(), (draw) => {
      flip(tiles, draw);
    });
  }
  function redo() {
    edit(() => cut.redo(), (draw) => {
      flip(tiles, draw);
    });
  }
  function trimToPlayhead(edge) {
    const at = placedAt(state.playhead);
    if (at === void 0) return;
    const ms = at.clip.inMs + state.playhead - at.start;
    edit(() => {
      const changed2 = edge === "l" ? cut.trimLeft(at.clip.id, ms) : cut.trimRight(at.clip.id, ms);
      if (changed2) {
        state.selected = at.clip.id;
        if (edge === "l") state.playhead = at.start;
      }
      return changed2;
    }, (draw) => {
      flip(tiles, draw);
    });
  }
  function shiftSelected(step2) {
    const own = chosen();
    if (own === void 0) return;
    edit(() => {
      const changed2 = cut.move(own.clip.id, own.index + step2);
      if (changed2) state.playhead = cut.clips().slice(0, own.index + step2).reduce((sum2, clip) => sum2 + clip.outMs - clip.inMs, 0);
      return changed2;
    }, (draw) => {
      flip(tiles, draw);
    });
    reveal(own.clip.id);
  }
  var selectingMany = false;
  function setSelectingMany(on) {
    selectingMany = on;
  }
  var isSelectingMany = () => selectingMany;
  function select(id, how = "only") {
    if (how === "range" && chosen() === void 0) how = "only";
    if (how === "only") {
      state.selectionCleared = false;
      state.selected = id;
      state.also.clear();
    } else if (how === "toggle") {
      if (id === state.selected) {
        const other = [...state.also].at(-1);
        if (other !== void 0) {
          state.also.delete(other);
          state.selected = other;
        } else {
          state.selected = void 0;
          state.selectionCleared = true;
        }
      } else if (state.also.has(id)) state.also.delete(id);
      else {
        state.selectionCleared = false;
        if (state.selected !== void 0) state.also.add(state.selected);
        state.selected = id;
        state.also.delete(id);
      }
    } else {
      const from = chosen()?.index ?? 0, to = placed(id)?.index ?? 0;
      state.also = new Set(state.layout.slice(Math.min(from, to), Math.max(from, to) + 1).map((item) => item.clip.id).filter((other) => other !== state.selected));
    }
    refresh();
  }
  function reveal(id) {
    const at = placed(id);
    if (at === void 0) return;
    const left = PAD + at.start * scale(), right = PAD + at.end * scale();
    if (left >= strip.scrollLeft + 8 && right <= strip.scrollLeft + strip.clientWidth - 8) return;
    strip.scrollTo({ left: Math.max(0, (left + right - strip.clientWidth) / 2), behavior: still() ? "auto" : "smooth" });
  }
  var laneMs = (clientX) => (clientX - track.getBoundingClientRect().left) / scale();
  ruler2.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step2 = (event.shiftKey ? 1e3 : 100) * (event.key === "ArrowLeft" ? -1 : 1);
    const position = event.key === "Home" ? 0 : event.key === "End" ? total() : state.playhead + step2;
    seek(position);
    drawPlayhead(true);
  });
  ruler2.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || state.busy) return;
    state.touched = true;
    const preserveSelection = selectingMany || picked().length > 1;
    ruler2.setPointerCapture(event.pointerId);
    const to = (next) => {
      if (next.pointerId !== event.pointerId) return;
      let ms = laneMs(next.clientX);
      for (const { clip, start: start2 } of state.layout) {
        if (clip.take !== `${clip.video}0`) continue;
        for (const point of points[clip.video]?.maybe ?? []) {
          const at = start2 + point - clip.inMs;
          if (point > clip.inMs && point < clip.outMs && Math.abs(at - ms) * scale() < 4) ms = at;
        }
      }
      seek(ms);
      const own = placedAt(state.playhead);
      if (!preserveSelection && own !== void 0 && own.clip.id !== state.selected) select(own.clip.id);
    };
    to(event);
    const end = (next) => {
      if (next.pointerId !== event.pointerId) return;
      ruler2.removeEventListener("pointermove", to);
      ruler2.removeEventListener("pointerup", end);
      ruler2.removeEventListener("pointercancel", end);
    };
    ruler2.addEventListener("pointermove", to);
    ruler2.addEventListener("pointerup", end);
    ruler2.addEventListener("pointercancel", end);
  });
  function trim(event, node, edge) {
    const id = node.dataset.id;
    const grip = event.target;
    stop();
    state.view = void 0;
    select(id);
    const from = chosen();
    if (from === void 0) return;
    const origin = event.clientX;
    const scrollFrom = strip.scrollLeft;
    let moved2 = false;
    state.busy = true;
    lane.style.minWidth = `${String(lane.offsetWidth)}px`;
    cut.beginGesture();
    grip.setPointerCapture(event.pointerId);
    document.documentElement.classList.add("trimming");
    const move = (next) => {
      if (next.pointerId !== event.pointerId) return;
      const delta = (next.clientX - origin + strip.scrollLeft - scrollFrom) / scale();
      if (Math.abs(next.clientX - origin) > 1) moved2 = true;
      if (!moved2) return;
      const changed2 = edge === "l" ? cut.trimLeft(id, from.clip.inMs + delta) : cut.trimRight(id, from.clip.outMs + delta);
      if (!changed2) return;
      refresh();
      const now2 = chosen();
      if (edge === "l") lane.style.transform = `translateX(${String((now2.clip.inMs - from.clip.inMs) * scale())}px)`;
      state.playhead = edge === "l" ? now2.start : now2.end;
      drawPlayhead(false);
      showFrame(now2.clip, edge === "l" ? now2.clip.inMs : now2.clip.outMs - 1);
    };
    const end = (next) => {
      if (next.pointerId !== event.pointerId) return;
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
      document.documentElement.classList.remove("trimming");
      cut.endGesture();
      state.busy = false;
      lane.style.minWidth = "";
      const shifted = lane.style.transform;
      lane.style.transform = "";
      if (shifted !== "") play(lane, [{ transform: shifted }, { transform: "none" }], GLIDE);
      const now2 = chosen();
      if (moved2 && now2 !== void 0) state.playhead = edge === "l" ? now2.start : Math.max(now2.start, now2.end - 1);
      refresh();
      showPlayhead();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  }
  var carry;
  function drag(event, node) {
    const id = node.dataset.id;
    const touch = event.pointerType === "touch";
    const originX = event.clientX, originY = event.clientY;
    let lifted = false;
    let target = -1;
    let pointerX = originX, pointerY = originY;
    let ghost;
    let grab = { x: 0, y: 0 };
    let outside = false;
    let order = [];
    const lift = () => {
      const own = placed(id);
      if (own === void 0) return;
      lifted = true;
      state.busy = true;
      stop();
      if (id !== state.selected && !state.also.has(id)) select(id);
      order = state.layout.filter((item) => item.clip.id !== id);
      target = own.index;
      const box = node.getBoundingClientRect();
      const width2 = Math.min(box.width, 132);
      ghost = make("div", "ghost");
      ghost.style.width = `${String(width2)}px`;
      ghost.style.height = `${String(CLIP_H)}px`;
      const canvas = make("canvas");
      drawStrip(canvas, own.clip, width2);
      ghost.append(canvas);
      document.body.append(ghost);
      grab = { x: (originX - box.left) * width2 / box.width, y: originY - box.top };
      node.classList.add("lifted");
      document.documentElement.classList.add("dragging");
      for (const other of tiles()) other.style.transition = still() ? "none" : `transform ${String(LIST.duration)}ms ${LIST.easing}`;
      play(ghost, [{ scale: "1" }, { scale: "1.06" }], POP);
      place();
      requestAnimationFrame(creep);
    };
    const creep = () => {
      if (!lifted) return;
      const box = strip.getBoundingClientRect();
      if (!outside) {
        const speed = pointerX < box.left + 36 ? -8 : pointerX > box.right - 36 ? 8 : 0;
        if (speed !== 0) {
          strip.scrollLeft += speed;
          place();
        }
      }
      requestAnimationFrame(creep);
    };
    const place = () => {
      if (ghost === void 0) return;
      const x = pointerX - grab.x, y = pointerY - grab.y - (touch ? 34 : 0);
      ghost.style.transform = `translate(${String(x)}px,${String(y)}px)`;
      const over = carry?.over(pointerX, pointerY) === true;
      if (over !== outside) {
        outside = over;
        carry?.hint(over);
        ghost.classList.toggle("citing", over);
      }
      const own = placed(id);
      const width2 = own.end - own.start;
      const middle = laneMs(pointerX - grab.x + ghost.offsetWidth / 2);
      let at = 0, best = 0, nearest = Number.POSITIVE_INFINITY;
      for (let index = 0; index <= order.length; index += 1) {
        const far = Math.abs(at + width2 / 2 - middle);
        if (far < nearest) {
          nearest = far;
          best = index;
        }
        const other = order[index];
        if (other !== void 0) at += other.end - other.start;
      }
      target = outside ? own.index : best;
      let x2 = 0;
      order.forEach((other, index) => {
        if (index === target) x2 += width2;
        nodes.get(other.clip.id).style.transform = `translateX(${String((x2 - other.start) * scale())}px)`;
        x2 += other.end - other.start;
      });
      const slot = order.slice(0, target).reduce((sum2, other) => sum2 + other.end - other.start, 0);
      node.style.transform = `translateX(${String((slot - own.start) * scale())}px)`;
      marks.classList.add("hide");
    };
    const settle = () => {
      for (const other of tiles()) {
        other.style.transition = "";
        other.style.transform = "";
      }
      marks.classList.remove("hide");
    };
    const listen = (on) => {
      const call = on ? addEventListener : removeEventListener;
      call("pointermove", move);
      call("pointerup", up);
      call("pointercancel", cancel);
      call("keydown", escape, true);
    };
    const release = () => {
      if (hold !== void 0) clearTimeout(hold);
      listen(false);
      document.documentElement.classList.remove("dragging");
      carry?.hint(false);
      if (!lifted) return;
      lifted = false;
      state.busy = false;
      const flying = ghost;
      ghost = void 0;
      if (flying === void 0) return;
      const from = flying.getBoundingClientRect(), to = (nodes.get(id) ?? node).getBoundingClientRect();
      const done = () => {
        flying.remove();
        node.classList.remove("lifted");
      };
      if (still()) {
        done();
        return;
      }
      flying.style.transform = `translate(${String(to.left)}px,${String(to.top)}px)`;
      const flight = flying.animate([
        { transform: `translate(${String(from.left)}px,${String(from.top)}px)`, width: `${String(from.width)}px` },
        { transform: `translate(${String(to.left)}px,${String(to.top)}px)`, width: `${String(to.width)}px` }
      ], { duration: SHAPE.duration, easing: SHAPE.easing });
      flight.onfinish = done;
      flight.oncancel = done;
    };
    const hold = touch ? setTimeout(() => {
      lift();
      navigator.vibrate?.(8);
    }, 260) : void 0;
    const move = (next) => {
      if (next.pointerId !== event.pointerId) return;
      pointerX = next.clientX;
      pointerY = next.clientY;
      if (!lifted) {
        const far = Math.hypot(pointerX - originX, pointerY - originY);
        if (touch) {
          if (far > 8) release();
        } else if (far > 5) lift();
        return;
      }
      place();
    };
    const up = (next) => {
      if (next.pointerId !== event.pointerId) return;
      if (!lifted) {
        release();
        const how = event.shiftKey ? "range" : event.metaKey || event.ctrlKey || selectingMany ? "toggle" : "only";
        select(id, how);
        if (how === "only") seek(laneMs(next.clientX));
        return;
      }
      if (outside && ghost !== void 0) {
        const box = ghost.getBoundingClientRect();
        settle();
        release();
        carry?.drop(id, box);
        return;
      }
      const index = target;
      settle();
      edit(() => {
        const changed2 = cut.move(id, index);
        if (changed2) state.playhead = cut.clips().slice(0, index).reduce((sum2, clip) => sum2 + clip.outMs - clip.inMs, 0);
        return changed2;
      });
      release();
    };
    const cancel = (next) => {
      if (next.pointerId !== event.pointerId) return;
      if (lifted) settle();
      release();
    };
    const escape = (next) => {
      if (next.key !== "Escape" || !lifted) return;
      next.stopPropagation();
      settle();
      release();
    };
    listen(true);
  }
  function boxSelect(event, node) {
    const originX = event.clientX, originY = event.clientY;
    const prior = picked().map(({ clip }) => clip.id);
    let box;
    let moved2 = false;
    const cleanup = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      removeEventListener("keydown", escape, true);
      box?.remove();
    };
    const restore2 = () => {
      state.selected = prior[0];
      state.also = new Set(prior.slice(1));
      state.selectionCleared = prior.length === 0;
      refresh();
    };
    const move = (next) => {
      if (next.pointerId !== event.pointerId) return;
      if (!moved2 && Math.hypot(next.clientX - originX, next.clientY - originY) < 5) return;
      if (box === void 0) {
        moved2 = true;
        state.touched = true;
        box = make("div", "selection-box");
        document.body.append(box);
      }
      const left = Math.min(originX, next.clientX), right = Math.max(originX, next.clientX);
      const top = Math.min(originY, next.clientY), bottom = Math.max(originY, next.clientY);
      Object.assign(box.style, { left: `${String(left)}px`, top: `${String(top)}px`, width: `${String(right - left)}px`, height: `${String(bottom - top)}px` });
      const hits = tiles().filter((item) => {
        const rect = item.getBoundingClientRect();
        return rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top;
      }).map((item) => item.dataset.id).filter((id) => id !== void 0);
      const ids = event.metaKey || event.ctrlKey ? [.../* @__PURE__ */ new Set([...prior, ...hits])] : hits;
      state.selected = ids[0];
      state.also = new Set(ids.slice(1));
      state.selectionCleared = ids.length === 0;
      refresh();
    };
    const up = (next) => {
      if (next.pointerId !== event.pointerId) return;
      cleanup();
      if (!moved2 && node?.dataset.id !== void 0) select(node.dataset.id, event.shiftKey ? "range" : "toggle");
    };
    const cancel = (next) => {
      if (next.pointerId === event.pointerId) {
        cleanup();
        restore2();
      }
    };
    const escape = (next) => {
      if (next.key === "Escape") {
        next.stopPropagation();
        cleanup();
        restore2();
      }
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
    addEventListener("keydown", escape, true);
  }
  track.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || state.busy || !(event.target instanceof Element)) return;
    const node = event.target.closest(".clip");
    const edge = event.target.dataset.edge;
    const many = event.pointerType === "mouse" && (selectingMany || event.shiftKey);
    if (landing) {
      if (edge === "l" || edge === "r") return;
      if (many) {
        event.preventDefault();
        boxSelect(event, node);
      } else if (node !== null && node.dataset.id !== void 0) {
        state.touched = true;
        const how = event.metaKey || event.ctrlKey || selectingMany ? "toggle" : "only";
        select(node.dataset.id, how);
        if (how === "only") seek(laneMs(event.clientX));
      }
      return;
    }
    if (node !== null && (edge === "l" || edge === "r")) {
      state.touched = true;
      event.preventDefault();
      trim(event, node, edge);
    } else if (many) {
      event.preventDefault();
      boxSelect(event, node);
    } else if (node !== null && node.dataset.id !== void 0) {
      state.touched = true;
      drag(event, node);
    }
  });
  strip.addEventListener("wheel", () => {
    state.touched = true;
  }, { passive: true });
  strip.addEventListener("touchstart", () => {
    state.touched = true;
  }, { passive: true });
  track.addEventListener("touchmove", (event) => {
    if (state.busy && event.cancelable) event.preventDefault();
  }, { passive: false });
  track.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  });
  track.addEventListener("dragstart", (event) => {
    event.preventDefault();
  });
  track.addEventListener("keydown", (event) => {
    const id = event.target instanceof HTMLElement ? event.target.dataset.id : void 0;
    if (id === void 0 || event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    select(id, event.shiftKey ? "range" : event.metaKey || event.ctrlKey || selectingMany ? "toggle" : "only");
    const at = placed(id);
    if (at !== void 0 && !(event.metaKey || event.ctrlKey)) seek(at.start);
  });
  async function land(ids) {
    const runs = [];
    let last = -2;
    for (const item of state.layout) {
      const node = nodes.get(item.clip.id);
      if (!ids.includes(item.clip.id) || node === void 0) continue;
      if (item.index !== last + 1 || runs.length === 0) runs.push([]);
      runs.at(-1).push(node);
      last = item.index;
    }
    if (still() || runs.length === 0) return;
    landing = true;
    drawMarks();
    await Promise.all(runs.map((mine) => landRun(mine)));
    landing = false;
    refresh();
  }
  async function landRun(mine) {
    const widths = mine.map((node) => node.getBoundingClientRect().width);
    const whole = Math.max(1, widths.reduce((sum2, width2) => sum2 + width2, 0));
    const RUN = 720, PAUSE = 260, LINE = 130;
    let x = 0;
    const parts = mine.map((node, index) => {
      const box = node.querySelector(".box");
      const from = x / whole, to = (x + widths[index]) / whole;
      x += widths[index];
      const cutAt = RUN + PAUSE + index * LINE;
      const last = mine.length - 1;
      const joined = `${index === 0 ? "10px" : "0"} ${index === last ? "10px" : "0"} ${index === last ? "10px" : "0"} ${index === 0 ? "10px" : "0"}`;
      box.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: Math.max(60, RUN * (to - from)), delay: RUN * from, easing: "linear", fill: "backwards" });
      for (const name of [".tag", ".len"]) {
        node.querySelector(name)?.animate([{ opacity: 0, transform: "scale(.5)" }, { opacity: 1, transform: "none" }], { duration: POP.duration, easing: POP.easing, delay: RUN + PAUSE + mine.length * LINE + 120 + index * 50, fill: "backwards" });
      }
      if (index > 0) {
        const line = make("i", "cutline");
        node.append(line);
        line.animate([{ transform: "scaleY(0)", opacity: 1 }, { transform: "scaleY(1)", opacity: 1 }], { duration: 200, delay: cutAt, easing: "cubic-bezier(.3,.7,.2,1)", fill: "backwards" });
        line.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, delay: RUN + PAUSE + mine.length * LINE + 140, fill: "both" }).onfinish = () => {
          line.remove();
        };
      }
      const spread = (index - last / 2) * 5;
      return { box, joined, spread };
    });
    const partAt = RUN + PAUSE + mine.length * LINE + 120;
    await Promise.all(parts.map(async ({ box, joined, spread }) => {
      box.style.borderRadius = joined;
      box.style.left = "0";
      box.style.right = "0";
      const part = box.animate([
        { borderRadius: joined, left: "0px", right: "0px", transform: "none" },
        { borderRadius: "10px", left: "1px", right: "1px", transform: `translateX(${String(spread)}px)`, offset: 0.42 },
        { borderRadius: "10px", left: "1px", right: "1px", transform: "none" }
      ], { duration: 720, delay: partAt, easing: "cubic-bezier(.3,.9,.3,1)", fill: "backwards" });
      await Promise.race([part.finished.catch(() => void 0), new Promise((resolve) => {
        setTimeout(resolve, partAt + 1200);
      })]);
      box.style.borderRadius = "";
      box.style.left = "";
      box.style.right = "";
    }));
  }
  var width = 0;
  function layout() {
    fit();
    drawn.clear();
    ruler2.dataset.key = "";
    refresh();
  }
  new ResizeObserver(() => {
    if (state.busy || landing || Math.abs(strip.clientWidth - width) < 1) return;
    width = strip.clientWidth;
    layout();
  }).observe(strip);
  onPictures(() => {
    drawn.clear();
    refresh();
  });

  // shelf.ts
  var shelf2 = $("shelf");
  var cells = /* @__PURE__ */ new Map();
  var shown = "";
  var focused = "";
  var around = (draw) => {
    draw();
  };
  var onAdopt = (how) => {
    around = how;
  };
  var choose;
  var onChoose = (how) => {
    choose = how;
  };
  var choosing = /* @__PURE__ */ new Set();
  function take(clipId, key) {
    const item = version(key), own = placed(clipId);
    if (item === void 0 || own === void 0 || own.clip.take === key) return;
    if (item.clipId === void 0 || choose === void 0) {
      adopt(clipId, key, (change) => edit(change, around));
      return;
    }
    if (choosing.has(clipId)) return;
    choosing.add(clipId);
    void choose(clipId, item).then((done) => {
      if (done) adopt(clipId, key, (change) => edit(change, around));
    }).finally(() => {
      choosing.delete(clipId);
    });
  }
  function hover(cell, clip, item) {
    let video;
    let wait;
    const leave = () => {
      clearTimeout(wait);
      video?.remove();
      video = void 0;
    };
    cell.node.onpointerenter = (event) => {
      if (event.pointerType === "touch" || still() || noHover() || item.state !== "ready") return;
      wait = setTimeout(() => {
        const now2 = placed(clip.id)?.clip ?? clip;
        const [lo, hi] = takeRange(item, now2);
        const el = make("video");
        video = el;
        el.muted = true;
        el.playsInline = true;
        el.src = urlOf(item.source);
        el.currentTime = (lo + 1) / 1e3;
        el.onseeked = () => {
          el.classList.add("on");
        };
        cell.node.querySelector(".picture").append(el);
        el.play().catch(() => void 0);
        const turn = () => {
          if (video !== el) return;
          if (el.currentTime * 1e3 >= hi - 12 || el.ended) {
            el.currentTime = (lo + 1) / 1e3;
            el.play().catch(() => void 0);
          }
          requestAnimationFrame(turn);
        };
        requestAnimationFrame(turn);
      }, 90);
    };
    cell.node.onpointerleave = leave;
    cell.node.onpointercancel = leave;
  }
  function makeCell(key) {
    const node = make("div", "take");
    node.dataset.key = key;
    node.setAttribute("role", "option");
    node.innerHTML = `<div class="picture"><canvas></canvas></div><span class="n"></span><span class="d"></span><span class="ring"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="17"/><circle class="part" cx="20" cy="20" r="17" pathLength="100"/></svg><b></b></span><span class="why"><b>失败</b><span></span></span><button type="button" class="use" tabindex="-1">${icon("check")}<span>采用</span></button><i class="dot"></i>`;
    return { node, drawn: "", state: "" };
  }
  function drawCell(cell, clip, item, number) {
    const { node } = cell;
    const adopted = clip.take === item.key;
    const viewed = state.view?.key === item.key || state.view === void 0 && adopted;
    if (cell.state !== item.state) {
      if (cell.state === "running" && item.state === "ready") {
        const canvas2 = node.querySelector("canvas");
        if (canvas2 !== null) play(canvas2, [{ filter: "blur(9px)", opacity: 0.55, transform: "scale(1.08)" }, { filter: "blur(0)", opacity: 1, transform: "none" }], { duration: 620, easing: "cubic-bezier(.3,.8,.3,1)" });
        play(node, [{ scale: ".94" }, { scale: "1" }], POP);
      }
      cell.state = item.state;
      node.dataset.state = item.state;
      hover(cell, clip, item);
    }
    node.classList.toggle("adopted", adopted);
    node.classList.toggle("viewed", viewed);
    node.classList.toggle("fresh", item.fresh);
    node.setAttribute("aria-selected", String(viewed));
    node.querySelector(".n").textContent = String(number);
    const [lo, hi] = takeRange(item, clip);
    const length2 = adopted ? clip.outMs - clip.inMs : hi - lo;
    node.querySelector(".d").textContent = item.state === "ready" ? `${seconds(length2)}s` : "";
    node.querySelector(".why span").textContent = item.reason;
    const words = item.state === "failed" ? `失败：${item.reason}` : item.state === "queued" ? "排队" : item.state === "running" ? "生成中" : `${seconds(length2)} 秒${adopted ? "，采用" : ""}`;
    node.setAttribute("aria-label", `第 ${String(number)} 版，${words}`);
    const use = node.querySelector(".use");
    use.setAttribute("aria-label", adopted ? `第 ${String(number)} 版，已采用` : `采用第 ${String(number)} 版`);
    use.disabled = adopted;
    drawProgress(cell, item);
    const key = `${item.source}|${String(lo)}|${item.state}`;
    if (cell.drawn === key) return;
    cell.drawn = key;
    const canvas = node.querySelector("canvas");
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(72 * ratio);
    canvas.height = Math.round(128 * ratio);
    const context = canvas.getContext("2d");
    if (context === null) return;
    const base = item.state === "ready" ? item : versionsOf(clip)[0] ?? item;
    const [from, to] = takeRange(base, clip);
    drawFrame(context, base.source, from + 120, from, to, 0, 0, canvas.width, canvas.height);
  }
  function drawProgress(cell, item) {
    if (item.state !== "queued" && item.state !== "running") return;
    cell.node.querySelector(".ring b").textContent = item.state === "queued" ? "排队" : "生成中";
    cell.node.querySelector(".part").style.strokeDashoffset = item.state === "queued" ? "100" : "72";
  }
  var ordered = (clip) => versionsOf(clip).toReversed();
  onChange(() => {
    const own = chosen();
    if (own === void 0) {
      shelf2.hidden = true;
      return;
    }
    const { clip } = own;
    const list = ordered(clip);
    shelf2.hidden = picked().length !== 1 || !list.some((item) => item.state === "ready" && item.key !== clip.take);
    if (shelf2.hidden) return;
    const other = shown !== clip.id;
    if (other) {
      shown = clip.id;
      cells = /* @__PURE__ */ new Map();
      focused = "";
      shelf2.scrollTop = 0;
    }
    const numbers = new Map(versionsOf(clip).map((item, index) => [item.key, index + 1]));
    const added = [];
    const draw = () => {
      for (const item of list) {
        let cell = cells.get(item.key);
        if (cell === void 0) {
          cell = makeCell(item.key);
          cells.set(item.key, cell);
          added.push(cell.node);
        }
        drawCell(cell, clip, item, numbers.get(item.key) ?? 0);
      }
      for (const key of [...cells.keys()]) if (!list.some((item) => item.key === key)) cells.delete(key);
      arrange(shelf2, list.map((item) => cells.get(item.key).node));
      if (!list.some((item) => item.key === focused)) focused = state.view?.key ?? clip.take;
      for (const [key, cell] of cells) cell.node.tabIndex = key === focused ? 0 : -1;
    };
    if (other) draw();
    else {
      flip(() => [...shelf2.children], draw, LIST);
      for (const node of added) play(node, [{ opacity: 0, transform: "translateY(-14px) scale(.86)" }, { opacity: 1, transform: "none" }], POP);
      if (added.length > 0) shelf2.scrollTo({ top: 0, behavior: still() ? "auto" : "smooth" });
    }
  });
  function open(key) {
    const own = chosen(), item = version(key);
    if (own === void 0 || item?.state !== "ready") return;
    if (own.clip.take === key) {
      closeTake();
      seek(own.start);
      void start("single");
    } else void openTake(own.clip.id, key, state.view?.compare === true);
  }
  shelf2.addEventListener("click", (event) => {
    const node = event.target instanceof Element ? event.target.closest(".take") : null;
    const own = chosen();
    if (node === null || own === void 0 || node.dataset.key === void 0) return;
    focused = node.dataset.key;
    if (event.target instanceof Element && event.target.closest(".use") !== null) take(own.clip.id, node.dataset.key);
    else open(node.dataset.key);
  });
  shelf2.addEventListener("keydown", (event) => {
    const own = chosen();
    if (own === void 0) return;
    const keys2 = ordered(own.clip).map((item) => item.key);
    const at = keys2.indexOf(focused);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const key = keys2[Math.max(0, Math.min(keys2.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))];
      if (key === void 0 || key === focused) return;
      focused = key;
      open(key);
      refresh();
      cells.get(key)?.node.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      take(own.clip.id, focused);
      cells.get(focused)?.node.focus();
    }
  });
  onPictures(() => {
    for (const cell of cells.values()) cell.drawn = "";
    refresh();
  });
  $("adopt").onclick = () => {
    const view2 = state.view;
    if (view2 !== void 0) take(view2.clip, view2.key);
  };

  // ../card/segments.ts
  var MIN_SEGMENT_MS = 4e3;
  function segmentsOf(shots, minMs = MIN_SEGMENT_MS) {
    const groups = [];
    let current = [];
    let sum2 = 0;
    for (const shot of shots) {
      current.push(shot);
      sum2 += shot.ms;
      if (sum2 >= minMs) {
        groups.push({ shots: current, ms: sum2 });
        current = [];
        sum2 = 0;
      }
    }
    if (current.length > 0) {
      const last = groups.at(-1);
      if (last === void 0) groups.push({ shots: current, ms: sum2 });
      else {
        last.shots.push(...current);
        last.ms += sum2;
      }
    }
    let at = 0;
    return groups.map((group) => {
      const segment = { id: `seg:${group.shots[0]?.id ?? String(at)}`, shots: group.shots, fromMs: at, ms: group.ms };
      at += group.ms;
      return segment;
    });
  }

  // episode.ts
  var CLOCK = "E";
  var PICTURE = "E0";
  var waitingKey = (shot) => `wait:${shot}`;
  var shotTakeKey = (video, shot) => `${video}@${shot}`;
  var segmentKey = (segment) => `v:${segment}`;
  var sum = (shots) => shots.reduce((total2, shot) => total2 + shot.ms, 0);
  function statusWords(status) {
    switch (status) {
      case "waiting":
        return "待生成";
      case "queued":
        return "排队";
      case "making":
        return "生成中";
      case "failed":
        return "失败";
      case "unconfirmed":
        return "待确认";
      case "media-unavailable":
        return "待取成片";
      case "ready":
        return "";
    }
  }
  function stateOfStatus(status) {
    if (status === "ready") return "ready";
    if (status === "queued" || status === "waiting") return "queued";
    if (status === "making") return "running";
    return "failed";
  }
  function shotsOf(episode) {
    const minMs = episode.byShot === true ? 0 : MIN_SEGMENT_MS;
    const out = [];
    let at = 0;
    const groups = episode.state === "plan" ? (episode.packages ?? []).map((item) => ({ shots: item.shots, package: item.package })) : [{ shots: episode.shots ?? [], package: void 0 }];
    for (const group of groups) {
      for (const segment of segmentsOf(group.shots, minMs)) {
        for (const shot of segment.shots) {
          const known = group.shots.find((item) => item.id === shot.id);
          const number = group.package ?? known?.package;
          out.push({ id: shot.id, number: out.length + 1, fromMs: at, ms: shot.ms, segment: segment.id, ...number === void 0 ? {} : { package: number } });
          at += shot.ms;
        }
      }
    }
    return out;
  }
  function takesOf(episode, shots) {
    const total2 = sum(shots);
    const takes = [];
    if (episode.state === "done" && typeof episode.video === "string" && total2 > 0) {
      takes.push({ key: PICTURE, video: CLOCK, from: 0, to: total2, source: episode.video, lo: 0, hi: total2, state: "ready", reason: "", base: true, length: total2 });
    }
    if (episode.state === "plan") {
      const spans = new Map(shots.map((shot) => [shot.id, shot]));
      for (const item of episode.packages ?? []) {
        const planned = sum(item.shots);
        if (planned <= 0) continue;
        const ready = item.status === "ready" && typeof item.video === "string";
        const first = item.part?.fromMs ?? 0;
        const length2 = Math.max(1, item.part?.ms ?? item.ms ?? planned);
        let inside = 0;
        for (const shot of item.shots) {
          const span = spans.get(shot.id);
          const ms = shot.ms;
          if (span === void 0 || ms <= 0) continue;
          const from = span.fromMs, to = span.fromMs + span.ms;
          if (ready) {
            const lo = first + Math.round(inside / planned * length2), hi = first + Math.round((inside + ms) / planned * length2);
            takes.push({
              key: shotTakeKey(item.clipId ?? `pkg:${String(item.package)}`, shot.id),
              video: CLOCK,
              from,
              to,
              source: item.video,
              lo,
              hi: Math.max(lo + 1, hi),
              state: "ready",
              reason: "",
              base: true,
              ...item.clipId === void 0 ? {} : { clipId: item.clipId },
              ...item.ms === void 0 ? {} : { length: item.ms }
            });
          } else {
            takes.push({
              key: waitingKey(shot.id),
              video: CLOCK,
              from,
              to,
              source: "",
              lo: from,
              hi: to,
              state: stateOfStatus(item.status),
              reason: item.reason ?? "",
              waiting: item.status,
              base: true
            });
          }
          inside += ms;
        }
        for (const job of item.latest ?? []) {
          const span = spans.get(job.shot);
          if (span === void 0 || job.status === "ready" || job.status === "media-unavailable" || job.status === "waiting") continue;
          takes.push({
            key: shotTakeKey(job.clipId, job.shot),
            video: CLOCK,
            from: span.fromMs,
            to: span.fromMs + span.ms,
            source: "",
            lo: 0,
            hi: span.ms,
            state: stateOfStatus(job.status),
            reason: job.reason ?? (job.status === "unconfirmed" ? statusWords(job.status) : ""),
            clipId: job.clipId
          });
        }
      }
    }
    const segments = /* @__PURE__ */ new Map();
    for (const shot of shots) {
      const had = segments.get(shot.segment);
      segments.set(shot.segment, { from: had?.from ?? shot.fromMs, to: shot.fromMs + shot.ms });
    }
    for (const [segment, version2] of Object.entries(episode.versions ?? {})) {
      const span = segments.get(segment);
      if (span === void 0 || !(version2.ms > 0)) continue;
      takes.push({ key: segmentKey(segment), video: CLOCK, from: span.from, to: span.to, source: version2.src, lo: 0, hi: version2.ms, state: "ready", reason: "", length: version2.ms });
    }
    return takes;
  }
  function baseTakeOf(takes, shot) {
    const span = { video: CLOCK, from: shot.fromMs, to: shot.fromMs + shot.ms };
    return takes.find((take2) => take2.base === true && covers(take2, span));
  }
  function planOf(episode, restoring = true) {
    const shots = shotsOf(episode);
    const takes = takesOf(episode, shots);
    const carried = /* @__PURE__ */ new Map();
    const fresh = shots.flatMap((shot) => {
      const take2 = baseTakeOf(takes, shot);
      return take2 === void 0 ? [] : [{ id: shot.id, span: { video: CLOCK, from: shot.fromMs, to: shot.fromMs + shot.ms }, take: take2, shot: shot.id }];
    });
    const saved2 = restoring ? episode.cut?.segments ?? [] : [];
    const restored = saved2.length === 0 ? void 0 : restore(saved2, shots, takes, carried);
    return { shots, totalMs: sum(shots), takes: restored?.takes ?? takes, clips: restored?.clips ?? fresh, carried };
  }
  function restore(saved2, shots, takes, carried) {
    const all = [...takes];
    const clips = [];
    for (const segment of saved2) {
      const rate = segment.rate !== void 0 && segment.rate > 0 ? segment.rate : 1;
      const from = segment.episodeFromMs;
      const span = { video: CLOCK, from, to: from + segment.ms * rate };
      const shot = shots.find((item) => from >= item.fromMs - 1 && from < item.fromMs + item.ms) ?? shots.find((item) => item.segment === segment.segment);
      let take2;
      if (segment.waiting === true) {
        take2 = all.find((item) => item.waiting !== void 0 && covers(item, span));
        if (take2 === void 0) {
          const inside = all.filter((item) => item.waiting !== void 0 && item.from >= span.from - 1 && item.to <= span.to + 1);
          inside.forEach((item, index) => {
            const own = shots.find((other) => Math.abs(other.fromMs - item.from) <= 1);
            clips.push({
              id: index === 0 ? segment.id : `${segment.id}~w${String(index)}`,
              span: { video: CLOCK, from: item.from, to: item.to },
              take: item,
              ...own === void 0 ? {} : { shot: own.id },
              volume: segment.volume
            });
          });
          continue;
        }
      } else {
        take2 = all.find((item) => item.source === segment.src && covers(item, span));
        if (take2 === void 0) {
          take2 = { key: `file:${segment.src}|${String(from)}`, video: CLOCK, from: span.from, to: span.to, source: segment.src, lo: segment.srcInMs, hi: segment.srcOutMs, state: "ready", reason: "" };
          all.push(take2);
        }
      }
      if (take2 === void 0) continue;
      if (segment.effects !== void 0 || segment.rate !== void 0) carried.set(segment.id, { ...segment.effects === void 0 ? {} : { effects: segment.effects }, ...segment.rate === void 0 ? {} : { rate: segment.rate } });
      clips.push({
        id: segment.id,
        span,
        take: take2,
        ...shot === void 0 ? {} : { shot: shot.id },
        ...segment.waiting === true ? {} : { inMs: segment.srcInMs, outMs: segment.srcOutMs },
        volume: segment.volume
      });
    }
    return { clips, takes: all };
  }
  function shotOfClip(shots, clip) {
    return shots.find((item) => item.id === clip.shot) ?? shots.find((item) => clip.from >= item.fromMs - 1 && clip.from < item.fromMs + item.ms);
  }
  function clipFromMs(clip) {
    const scale2 = (clip.to - clip.from) / Math.max(1, clip.hi - clip.lo);
    return Math.round(clip.from + (clip.inMs - clip.lo) * scale2);
  }
  function laid(clips, carried) {
    let at = 0;
    return clips.map((clip) => {
      const rate = carried.get(clip.id)?.rate ?? 1;
      const ms = Math.max(1, Math.round((clip.outMs - clip.inMs) / rate));
      const item = { clip, startMs: at, ms, fromMs: clipFromMs(clip), rate };
      at += ms;
      return item;
    });
  }
  function placeCues(cues, clips, carried = /* @__PURE__ */ new Map()) {
    const placed2 = [];
    const lay = laid(clips, carried);
    for (const cue of cues) {
      for (const item of lay) {
        const span = (item.clip.to - item.clip.from) / Math.max(1, item.clip.hi - item.clip.lo);
        const end0 = item.fromMs + (item.clip.outMs - item.clip.inMs) * span;
        const start2 = Math.max(cue.startMs, item.fromMs);
        const end = Math.min(cue.endMs, end0);
        if (end - start2 < 1) continue;
        const scale2 = item.ms / Math.max(1, end0 - item.fromMs);
        placed2.push({ cue: cue.id, startMs: item.startMs + Math.round((start2 - item.fromMs) * scale2), endMs: item.startMs + Math.round((end - item.fromMs) * scale2), text: cue.text });
      }
    }
    return placed2.toSorted((left, right) => left.startMs - right.startMs);
  }
  var DEFAULT_WATERMARK = { id: "watermark", kind: "watermark", text: "内容由AI生成", startMs: 0, x: 1025 / 1080, y: 1810 / 1920, size: 44 };
  function cutStateOf(episode, clips, plan2, segmentOf2) {
    const lay = laid(clips, plan2.carried);
    const segments = lay.map(({ clip, startMs, ms, fromMs }) => {
      const keep = plan2.carried.get(clip.id);
      const waiting = clip.source === "";
      return {
        id: clip.id,
        segment: segmentOf2(clip),
        src: waiting ? "" : clip.source,
        srcInMs: clip.inMs,
        srcOutMs: clip.outMs,
        episodeFromMs: fromMs,
        startMs,
        ms,
        volume: clip.volume,
        ...keep?.effects === void 0 || keep.effects.length === 0 ? {} : { effects: keep.effects },
        ...keep?.rate === void 0 || keep.rate === 1 ? {} : { rate: keep.rate },
        ...waiting ? { waiting: true } : {}
      };
    });
    const ids = new Set(clips.map((clip) => clip.id));
    const transitions = (episode.cut?.transitions ?? []).filter((item) => ids.has(item.from) && ids.has(item.to));
    const cues = [...episode.cut?.cues ?? episode.cues ?? []];
    const last = segments.at(-1);
    const texts = episode.cut?.texts ?? (episode.cut?.watermark === false ? [] : [DEFAULT_WATERMARK]);
    return {
      version: 1,
      episode: episode.number,
      fps: 30,
      watermark: texts.some((text) => text["kind"] === "watermark"),
      segments,
      transitions,
      cues,
      texts,
      timelineCues: placeCues(cues, clips, plan2.carried),
      totalMs: last === void 0 ? 0 : last.startMs + last.ms,
      ...episode.cut?.sounds === void 0 || episode.cut.sounds.length === 0 ? {} : { sounds: episode.cut.sounds }
    };
  }
  function selectionOf(episode, layout2, picked2, shots, takes, carried = /* @__PURE__ */ new Map()) {
    const cues = episode.cut?.cues ?? episode.cues ?? [];
    const placed2 = placeCues(cues, layout2.map((item) => item.clip), carried);
    const ranges = layout2.filter((item) => picked2.has(item.clip.id)).map((item) => {
      const shot = shotOfClip(shots, item.clip);
      const clipId = takes.find((take2) => take2.key === item.clip.take)?.clipId;
      const lines = [...new Map(placed2.filter((cue) => cue.endMs > item.start && cue.startMs < item.end).map((cue) => [cue.cue, cue.text])).values()];
      const segmentMs = shot === void 0 ? 0 : shots.filter((other) => other.segment === shot.segment).reduce((total2, other) => total2 + other.ms, 0);
      return {
        index: item.index + 1,
        shots: shot === void 0 ? [] : [shot.id],
        atMs: item.start,
        toMs: item.end,
        src: item.clip.source,
        srcInMs: item.clip.inMs,
        srcOutMs: item.clip.outMs,
        lines,
        ...clipId === void 0 ? {} : { clipId },
        ...shot === void 0 ? {} : { segment: shot.segment, segmentMs }
      };
    });
    const first = ranges[0], last = ranges.at(-1);
    if (first === void 0 || last === void 0) return void 0;
    const ids = [...new Set(ranges.flatMap((range) => range.shots))];
    const segment = shots.find((item) => item.id === ids[0])?.segment ?? "";
    return {
      episode: episode.number,
      ranges,
      shots: ids,
      fromMs: first.atMs,
      toMs: last.toMs,
      ms: ranges.reduce((total2, range) => total2 + range.toMs - range.atMs, 0),
      segment,
      ...episode.place === void 0 ? {} : { place: { ...episode.place, shot_ids: ids } }
    };
  }

  // main.ts
  var host = {};
  var listed = [];
  var shown2;
  var plan;
  var identity = "";
  var pickedEpisode;
  var bases = /* @__PURE__ */ new Map();
  var previews = /* @__PURE__ */ new Set();
  var full = false;
  var messageOf = (error) => error instanceof Error ? error.message : String(error);
  var segmentOf = (clip) => plan === void 0 ? "" : shotOfClip(plan.shots, clip)?.segment ?? "";
  function putTake(take2) {
    if (take2.length !== void 0) setLength(take2.source, take2.length);
    const { key, video, from, to, source, lo, hi } = take2;
    previews.delete(key);
    return putVersion({ key, video, from, to, source, lo, hi }, {
      state: take2.state,
      progress: take2.state === "ready" ? 1 : 0,
      reason: take2.reason,
      ...take2.waiting === void 0 ? {} : { waiting: statusWords(take2.waiting) },
      ...take2.clipId === void 0 ? {} : { clipId: take2.clipId }
    });
  }
  function basesOf(takes, shots) {
    const out = /* @__PURE__ */ new Map();
    for (const shot of shots) {
      const take2 = takes.find((item) => item.base === true && item.from <= shot.fromMs + 1 && item.to >= shot.fromMs + shot.ms - 1);
      if (take2 !== void 0) out.set(shot.id, take2.key);
    }
    return out;
  }
  function show(episodes) {
    listed = episodes;
    const usable = episodes.filter((item) => item.state === "done" || item.state === "plan");
    const next = usable.find((item) => item.number === pickedEpisode) ?? usable.find((item) => item.number === shown2?.number) ?? usable[0];
    drawEpisodes(usable, next);
    if (next === void 0) {
      if (identity !== "" || shown2 !== void 0) open2(void 0);
      return;
    }
    if (`${String(next.number)}|${String(next.epoch ?? 0)}` !== identity) open2(next);
    else merge(next);
  }
  function open2(episode) {
    stop();
    closeTake();
    flush();
    asking?.abort();
    asking = void 0;
    askedFor = "";
    issue = "";
    shown2 = episode;
    identity = episode === void 0 ? "" : `${String(episode.number)}|${String(episode.epoch ?? 0)}`;
    clearVersions();
    previews.clear();
    Object.assign(state, { selected: void 0, also: /* @__PURE__ */ new Set(), selectionCleared: false, playhead: 0, view: void 0, touched: false });
    if (episode === void 0) {
      plan = void 0;
      bases = /* @__PURE__ */ new Map();
      setCut(new Cut([]));
      baseline = cut.toJson();
      layout();
      return;
    }
    plan = planOf(episode);
    for (const take2 of plan.takes) putTake(take2);
    bases = basesOf(plan.takes, plan.shots);
    setCut(new Cut(plan.clips));
    baseline = cut.toJson();
    layout();
    warm();
    for (const shot of readyLatest(episode)) void fetchVersions(shot, true);
  }
  function merge(episode) {
    const before3 = shown2;
    shown2 = episode;
    if (plan === void 0) return;
    const next = planOf(episode, false);
    plan = { ...plan, shots: next.shots, totalMs: next.totalMs };
    for (const take2 of next.takes) putTake(take2);
    const nextBases = basesOf(next.takes, next.shots);
    const arrived2 = [];
    let followed = false;
    for (const [shot, key] of nextBases) {
      const had = bases.get(shot);
      const take2 = version(key);
      if (take2 === void 0 || take2.waiting !== void 0) continue;
      if (had !== void 0 && had !== key) arrived2.push(...cut.retake(had, take2));
      if (cut.retake(key, take2).length > 0) followed = true;
    }
    bases = nextBases;
    const known = new Set(cut.clips().flatMap((clip) => clip.shot === void 0 ? [] : [clip.shot]));
    const added = next.clips.filter((clip) => clip.shot !== void 0 && !known.has(clip.shot) && before3?.shots?.some((shot) => shot.id === clip.shot) !== true);
    if (added.length > 0) cut.arrive(added);
    if ((arrived2.length > 0 || added.length > 0 || followed) && !hasSavedCut()) baseline = cut.toJson();
    refresh();
    const landed = arrived2.filter((id) => placed(id) !== void 0);
    if (landed.length > 0) {
      say(`镜头 ${landed.map((id) => String((placed(id)?.index ?? 0) + 1)).join("、")} 的视频到了`);
      void land(landed);
    }
    refetch(before3, episode);
  }
  function readyLatest(episode) {
    return (episode.packages ?? []).flatMap((item) => (item.latest ?? []).filter((job) => job.status === "ready").map((job) => job.shot));
  }
  function refetch(before3, episode) {
    const was = new Set(before3 === void 0 ? [] : readyLatest(before3).map((shot) => `${shot}|${latestOf(before3, shot)}`));
    for (const shot of readyLatest(episode)) if (!was.has(`${shot}|${latestOf(episode, shot)}`)) void fetchVersions(shot, true);
    const own = picked().length === 1 ? chosen()?.clip.shot : void 0;
    if (own !== void 0 && statusOfLatest(before3, own) !== statusOfLatest(episode, own)) void fetchVersions(own);
  }
  var latestOf = (episode, shot) => (episode.packages ?? []).flatMap((item) => item.latest ?? []).find((job) => job.shot === shot)?.clipId ?? "";
  var statusOfLatest = (episode, shot) => {
    const job = (episode?.packages ?? []).flatMap((item) => item.latest ?? []).find((item) => item.shot === shot);
    return job === void 0 ? "" : `${job.clipId}|${job.status}`;
  };
  var hasSavedCut = () => shown2?.cut !== void 0 || saved;
  var asking;
  var askedFor = "";
  async function fetchVersions(shotId, background = false) {
    const place = shown2?.place, versionHost = host.versionHost, mine = identity;
    const span = plan?.shots.find((shot) => shot.id === shotId);
    if (place === void 0 || versionHost === void 0 || span === void 0) return;
    const controller = new AbortController();
    if (!background) {
      asking?.abort();
      asking = controller;
    }
    let list;
    try {
      list = await versionHost.versions(place.episode_id, shotId, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted && !background && identity === mine) {
        issue = messageOf(error);
        refresh();
      }
      return;
    }
    if (identity !== mine || controller.signal.aborted) return;
    for (const item of list.versions) {
      const key = shotTakeKey(item.id, shotId);
      const had = version(key);
      const stretch = { video: CLOCK, from: span.fromMs, to: span.fromMs + span.ms };
      if (item.state === "done") {
        if (item.window === null || item.window.toMs === null || item.window.toMs <= item.window.fromMs) continue;
        if (had?.state === "ready" && had.source !== "") continue;
        const source = versionHost.versionPreview(place.episode_id, shotId, item.id);
        putVersion(
          { key, ...stretch, source, lo: item.window.fromMs, hi: item.window.toMs },
          { state: "ready", progress: 1, reason: "", clipId: item.id, fresh: had !== void 0 || background }
        );
        setLength(source, item.window.toMs);
        previews.add(key);
      } else if (had?.state !== "ready") {
        putVersion({ key, ...stretch, source: "", lo: 0, hi: span.ms }, {
          state: item.state === "queued" ? "queued" : item.state === "running" ? "running" : "failed",
          progress: 0,
          reason: item.state === "uncertain" ? statusWords("unconfirmed") : had?.reason ?? "",
          clipId: item.id
        });
      }
    }
    refresh();
  }
  onChange(() => {
    const own = picked().length === 1 ? chosen()?.clip.shot : void 0;
    const key = own === void 0 || shown2?.place === void 0 ? "" : `${identity}|${own}`;
    if (key === askedFor) return;
    askedFor = key;
    issue = "";
    asking?.abort();
    asking = void 0;
    if (own !== void 0 && key !== "") void fetchVersions(own);
  });
  onChoose(async (clipId, item) => {
    const at = placed(clipId), place = shown2?.place, versionHost = host.versionHost;
    if (at === void 0 || item.clipId === void 0) return false;
    const shot = at.clip.shot;
    if (place === void 0 || versionHost === void 0 || shot === void 0) return true;
    const expected = version(at.clip.take)?.clipId;
    if (expected === void 0) {
      issue = "这个镜头现在的版本不在视频项目里，不能在这里换";
      refresh();
      return false;
    }
    try {
      await versionHost.chooseVersion(place.episode_id, shot, item.clipId, expected);
      return true;
    } catch (error) {
      issue = messageOf(error);
      refresh();
      return false;
    }
  });
  onAdopt((draw) => {
    flip(() => state.layout.map((item) => tile(item.clip.id)).filter((node) => node !== void 0), draw);
  });
  function step(run2) {
    const before3 = new Map(cut.clips().map((clip) => [clip.id, clip.take]));
    run2();
    const place = shown2?.place, versionHost = host.versionHost;
    if (place === void 0 || versionHost === void 0) return;
    for (const clip of cut.clips()) {
      const was = before3.get(clip.id);
      if (was === void 0 || was === clip.take || clip.shot === void 0) continue;
      const now2 = version(clip.take)?.clipId, then = version(was)?.clipId;
      if (now2 === void 0 || then === void 0 || now2 === then) continue;
      void versionHost.chooseVersion(place.episode_id, clip.shot, now2, then).catch((error) => {
        issue = messageOf(error);
        refresh();
      });
    }
  }
  var issue = "";
  onChange(() => {
    if (issue === "") return;
    const line = $("generationIssue");
    line.hidden = false;
    line.textContent = issue;
  });
  var baseline = "";
  var saved = false;
  var timer;
  function save() {
    timer = void 0;
    if (shown2 === void 0 || plan === void 0 || host.save === void 0) return;
    if (cut.clips().some((clip) => previews.has(clip.take))) return;
    baseline = cut.toJson();
    saved = true;
    host.save(cutStateOf(shown2, cut.clips(), plan, segmentOf));
  }
  function flush() {
    if (timer === void 0) return;
    clearTimeout(timer);
    save();
  }
  onChange(() => {
    if (shown2 === void 0 || state.busy || cut.toJson() === baseline) return;
    clearTimeout(timer);
    timer = setTimeout(save, 600);
  });
  function requestOf(again) {
    if (shown2 === void 0 || plan === void 0) return void 0;
    const ids = new Set(picked().map((item) => item.clip.id));
    const selection = selectionOf(shown2, state.layout, ids, plan.shots, versions, plan.carried);
    const first = selection?.ranges[0], last = selection?.ranges.at(-1);
    if (selection === void 0 || first === void 0 || last === void 0) return void 0;
    const lines = [...new Set(selection.ranges.flatMap((range) => range.lines))];
    return {
      ...selection,
      index: first.index,
      atMs: first.atMs,
      toMs: last.toMs,
      lines,
      ...selection.ranges.length === 1 ? { src: first.src, srcInMs: first.srcInMs, srcOutMs: first.srcOutMs } : {},
      ...again ? { again: true } : {}
    };
  }
  function quote(again) {
    const request = requestOf(again);
    if (request === void 0) return;
    const ids = picked().map((item) => item.clip.id);
    if (again) host.regenerate?.(request);
    else host.cite?.(request);
    fly(ids);
    say(again ? `${String(ids.length)} 个镜头放进了输入框，写上怎么改再发送` : `引用了 ${String(ids.length)} 个镜头`);
  }
  function fly(ids) {
    if (still()) return;
    const bottom = document.documentElement.clientHeight;
    ids.slice(0, 8).forEach((id, index) => {
      const box = tile(id)?.querySelector(".box"), clip = placed(id)?.clip;
      if (!(box instanceof HTMLElement) || clip === void 0) return;
      play(box, [{ scale: ".94" }, { scale: "1" }], POP, { delay: index * 60 });
      const from = box.getBoundingClientRect();
      const height = Math.min(76, from.height), width2 = height * 9 / 16;
      const flying = make("div", "flying");
      flying.append(poster(clip.source, clip.inMs, clip.outMs, width2, height));
      flying.style.width = `${String(width2)}px`;
      flying.style.height = `${String(height)}px`;
      document.body.append(flying);
      const x = from.left + Math.min(from.width, 90) / 2 - width2 / 2, y = from.top;
      const endX = x * 0.6 + (document.documentElement.clientWidth / 2 - width2 / 2) * 0.4, endY = Math.max(y + 40, bottom - height * 0.5);
      const flight = flying.animate([
        { transform: `translate(${String(x)}px,${String(y)}px) scale(1)`, opacity: 1 },
        { transform: `translate(${String((x + endX) / 2)}px,${String(y - 22)}px) scale(.9)`, opacity: 1, offset: 0.35 },
        { transform: `translate(${String(endX)}px,${String(endY)}px) scale(.5)`, opacity: 0 }
      ], { duration: 520, delay: index * 60, easing: "cubic-bezier(.35,.1,.25,1)", fill: "both" });
      const done = () => {
        flying.remove();
      };
      flight.onfinish = done;
      flight.oncancel = done;
    });
  }
  function drawEpisodes(usable, current) {
    const title = $("title"), box = $("episodes");
    const many = usable.length > 1;
    title.hidden = many;
    title.textContent = current === void 0 ? "" : `第 ${String(current.number)} 集`;
    box.hidden = !many;
    if (!many) {
      box.replaceChildren();
      return;
    }
    box.replaceChildren(...usable.map((item) => {
      const button2 = make("button", "ep", `第 ${String(item.number)} 集`);
      button2.type = "button";
      button2.setAttribute("aria-pressed", String(item.number === current?.number));
      button2.onclick = () => {
        pickedEpisode = item.number;
        show(listed);
      };
      return button2;
    }));
  }
  $("undo").onclick = () => {
    step(undo);
  };
  $("redo").onclick = () => {
    step(redo);
  };
  $("split").onclick = splitAtPlayhead;
  $("join").onclick = joinSelected;
  $("remove").onclick = removeSelected;
  $("mute").onclick = toggleMute;
  $("cite").onclick = () => {
    quote(false);
  };
  $("again").onclick = () => {
    quote(true);
  };
  $("multi").onclick = () => {
    setSelectingMany(!isSelectingMany());
    $("multi").setAttribute("aria-pressed", String(isSelectingMany()));
    say(isSelectingMany() ? "多选已开启" : "多选已关闭");
  };
  function keys(event) {
    if (state.busy || typing(event.target) || event.defaultPrevented) return;
    const command = event.metaKey || event.ctrlKey;
    if (command && event.key.toLowerCase() === "z") {
      event.preventDefault();
      step(event.shiftKey ? redo : undo);
      return;
    }
    if (command) return;
    const onButton = event.target instanceof HTMLElement && event.target.closest("button") !== null;
    if (event.altKey) {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        shiftSelected(event.key === "ArrowLeft" ? -1 : 1);
      }
      return;
    }
    if (event.key === " ") {
      if (onButton) return;
      event.preventDefault();
      toggle();
    } else if (event.key === "Escape") {
      if (state.view !== void 0) {
        closeTake();
        showPlayhead();
      } else if (full) host.leaveFull?.();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (!(event.target instanceof HTMLElement && event.target.closest("#shelf") !== null)) removeSelected();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const stepMs = (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 1e3 : 100);
      seek(state.playhead + stepMs);
      drawPlayhead(true);
    } else if (event.key === "@") {
      event.preventDefault();
      if (chosen() !== void 0) quote(false);
    } else if (event.key === "[") trimToPlayhead("l");
    else if (event.key === "]") trimToPlayhead("r");
    else if (event.key.toLowerCase() === "s") splitAtPlayhead();
    else if (event.key.toLowerCase() === "j") joinSelected();
    else if (event.key.toLowerCase() === "m") toggleMute();
    else if (event.key.toLowerCase() === "c" && state.view !== void 0 && chosen() !== void 0) toggleCompare();
  }
  addEventListener("keydown", keys);
  function apply(setting) {
    if (setting === void 0) return;
    full = setting.full === true;
    document.documentElement.classList.toggle("full", full);
  }
  function mount(element, options) {
    const card = root.querySelector(".card");
    if (card !== null && element !== root && !element.contains(card)) element.append(card);
    host = options.host ?? {};
    apply(options.setting);
    show(options.episodes);
    return {
      update: (episodes, setting) => {
        apply(setting);
        show(episodes);
      },
      destroy: () => {
        flush();
        stop();
        closeTake();
        asking?.abort();
        removeEventListener("keydown", keys);
        host = {};
      }
    };
  }
  return __toCommonJS(main_exports);
})();
