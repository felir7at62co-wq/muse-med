# Visualize

Build small interactive surfaces the user can explore right inside the chat:
parameter-driven simulations, algorithm walkthroughs, charts and plots,
side-by-side comparisons, and product-screen mockups. The `visualize` tool
renders your markup as a live sandboxed card in the conversation, or, for
something to work in rather than glance at, as a full page in its own tab.

- Reach for a card when seeing or manipulating something answers the question
  better than prose would. A request that merely mentions data or a web page
  does not by itself call for one.
- When the user asks for a real deliverable — a website, a page in their app,
  a component, a standalone file — build project files instead; that is not an
  in-conversation card.
- When a static labeled diagram of nodes and edges already tells the whole
  story, emit a fenced Mermaid block and skip the tool. The card earns its
  place through motion, interaction, or adjustable inputs.

## Resources

Read from this skill's resource directory as the task demands — before your
first chart, read `references/charts.md`; before styling anything, read
`references/design.md`:

- `references/design.md` — taste, theme tokens, base classes, layout.
- `references/charts.md` — Chart.js-first charting, theme-color resolution,
  hand-rolled SVG rules, entrance animation recipes.
- `examples/interactive-simulator.html` — sliders wired with `dshViz.bind`
  driving a `dshViz.chart` area curve: theme colors, gradient fill, in-place
  updates, kept settings. The template for any standard chart.
- `examples/comparison-chart.html` — a hand-rolled SVG comparison with
  direct labels and a hover detail. The template for custom visuals only.

## Calling the tool

Pass the markup directly as the `fragment` argument, with an optional `title`
and optional `mode`. The card starts rendering while you are still generating,
and a copy of the finished fragment is saved outside the user's project, in
this conversation's own card store; the result names its `path`. Never write
the fragment into the workspace yourself.

## Choosing the surface

- `inline` (default): the card answers the question at hand, fits the chat
  column, and stays within about one and a half screens.
- `wide`: several compact panels must sit side by side to be compared. A
  single dense chart stays inline.
- `page`: the user will *use* the thing rather than glance at it in passing —
  a multi-view tool, a dashboard with filters, a full-screen simulation, map,
  3D scene or large graph, a long multi-step walkthrough, a full desktop
  mockup — or they ask for a separate page or full screen. The chat shows a
  launcher card with a live thumbnail; the user opens the page in its own tab.
  Pass a `summary`: one short line saying what the page lets them do.

A page is still a fragment under every rule below, not a project file. If
they want a page *in their app* or a file to keep, build project files.

## Page layout

Design a `page` for a desktop browser tab (1280px and wider, any height),
not the chat column:

- Wrap it as `<header class="viz-page-header">` (title, then the controls in
  a `.viz-controls` group; it sticks to the top) followed by
  `<main class="viz-page">` (a centred container; add `viz-page-narrow` for
  reading-width content). Group content in `<section class="viz-section">`
  with its own heading.
- Several views go behind tabs: `.viz-tabs` holding `<button
  class="viz-tab" role="tab" aria-selected="true|false"
  aria-controls="<panel id>">`. The frame switches tabs and shows their
  panels by itself; write no tab script. Every filter visibly changes every
  view it governs.
- Lay out with grid: a KPI row, then charts two or three across, then
  detail tables. Reflow to one column below about 768px.
- The document scrolls; `min-height: 100vh` is fine on a full-screen canvas
  or the outer shell, never a fixed `height: 100vh` on content that must
  scroll. A canvas sizes to its container, not to a fixed pixel width.
- Build the controls the task needs, not a generic admin template.

## Revising a card

Correcting a rendered card by re-sending its whole markup costs as much as
drawing it again and invites unrequested redesign, so patch it instead:
`action: "update"` with the card's `path`, its `title` restated (and, for a
page, its `summary`, or the launcher loses its caption), and one exact
`old_str` → `new_str` replacement.

- Patch when the correction touches fewer than 20 lines in fewer than 5
  places, and at most 4 times per reply. Re-create the card for anything
  structural or larger — a patch series is not a rewrite.
- `old_str` must match the current card byte for byte, whitespace included,
  and appear exactly once. Keep it as short as stays unique; an empty
  `new_str` deletes the matched region.
- A card keeps one `path` for its whole life; patches rewrite that file, so
  several patches in one reply each build on the one before. Pass the `path`
  exactly as the tool reported it — it may sit outside the workspace, so do
  not read or edit it with file tools.
- A refused patch tells you what the card actually contains at the site you
  aimed at. Correct `old_str` from that and retry in the same reply rather
  than re-rendering blind.
- The card reloads on every change. What it keeps (see "Keeping what the
  user set") survives; scroll, hover and anything else resets. Batch
  corrections instead of trickling them.
- A page tab the user already opened keeps its old version; after patching
  a page, tell them to open it again.

## Fragment rules

The card wraps your fragment in its own document, stylesheet, theme, and
Content-Security-Policy. The tool lints every fragment, patched cards
included, against these rules. Each finding carries a `VZ` code, a
line:column, and a fix. An error renders nothing: apply the fixes and call
again. Warnings arrive with the rendered card; patch them if they matter. If
the result says to stop, tell the user what is blocking the card instead of
retrying.

- Fragment only — never emit `<!doctype>`, `<html>`, `<head>`, or `<body>`.
- Emit real markup with actual newlines, not a string-escaped rendition
  (`\"`, `\n`) of it.
- Write every user-visible label, caption, control, tooltip, and annotation in
  the language the user primarily uses in the current conversation, unless
  they request another language. Keep established product names and technical
  terms unchanged when translating them would make the visualization less
  precise.
- Avoid unnecessary secondary labels and descriptions; let the layout do the
  explaining. No sentence under a title saying what the card shows, no label
  on what is plain to see (a time stamp, a progress bar, a price with its ¥);
  group and order things so their meaning shows, and label a figure only where
  it could be taken for another.
- Give your root element a unique ID and locate it with
  `document.getElementById(...)`. Scripts must not rely on
  `document.currentScript` to find their root.
- Stay under the deployment's fragment size limit (1 MB unless configured
  otherwise). Large inline datasets should be reduced first: fewer rows,
  coarser bins, fewer decimal places, no unused fields.
- Inline `<script>` and `<style>` work. Network APIs do not — `fetch`, XHR,
  WebSocket, and form submission are blocked by policy and fail without an
  error message.
- External static assets may come only from these hosts:
  `cdnjs.cloudflare.com`, `esm.sh`, `cdn.jsdelivr.net`, `unpkg.com`,
  `fonts.googleapis.com`, `fonts.gstatic.com`, `fonts.bunny.net` — always
  with a pinned version.
- Show an image the card cannot load itself — a workspace file, or a web
  image off that list — with `data-viz-src`; see "Images" below.
- Every color comes from a theme variable or a `light-dark()` pair — the
  token list and utility classes are in `references/design.md`.
- Never declare `color-scheme` yourself. The document already carries the
  host's scheme; redeclaring it on your root flips every `light-dark()` in
  your subtree to the viewer's OS preference, which can invert your text
  against the host-matched background.
- A chart's first draw animates in, once; `references/charts.md` has the
  recipes (Chart.js gives this by default).
- Before finishing, confirm every element your script queries exists, every
  identifier is defined, and the main interaction visibly changes the output.
- Stay readable in a narrow chat column (down to about 320px): lay rows out
  with `display: flex; flex-wrap: wrap` or `grid-template-columns:
  repeat(auto-fit, minmax(140px, 1fr))`, never a fixed width wider than
  280px; put label and value on one line only where both fit, else stack
  them; keep figures whole (`white-space: nowrap` on numbers and money, let
  labels wrap); stack radio choices one per line and give buttons the full
  width under about 420px (`@media (max-width: 420px) { … }`).

## Wiring controls

The frame's `dshViz` helper already does the wiring most cards repeat. Use
it instead of hand-writing listeners, readout updates and number formatting:

```js
dshViz.bind('#my-viz', function (p) {
  // p.rate, p.mode, …: every control under #my-viz with a `name`
  redraw(p);
  return { total: p.rate * 12 };  // fills <output data-viz-out="total">
});
```

- `dshViz.bind(root, render)` calls `render(p)` once now and again after
  every change. `p` holds each control's value by its `name` (or
  `data-viz-param`): numbers from range and number inputs and numeric
  options, booleans from checkboxes, the checked radio's value.
- Every `[data-viz-out="key"]` inside `root` shows what `render` returned
  under `key`, else `p[key]`; numbers go through `dshViz.fmt`. Return
  formatted strings for anything with a unit.
- `bind` returns a function that renders again; call it when something
  outside the controls changes.
- `dshViz.fmt(n, digits)` or `dshViz.fmt(n, { digits, sig, unit, percent,
  compact, sign, currency })` formats a number with grouping. `unit` is
  appended as written (`' min'`, `'°C'`); `percent` takes a fraction.
- `dshViz.chart` creates a Chart.js chart that `render` can feed from its
  first call; see `references/charts.md`.

## Live data

A card can show services of this host. `uses: { data: [{ source, params }] }`
on the call declares which; "Live sources" at the end of this skill lists
them with their parameters and fields. **A card that declares sources runs no
script of its own.** You write the layout, in HTML and CSS; where a figure
goes, an attribute says, and the frame puts it there and keeps it current:

```html
<p><viz-num data-viz-value="board.counts.active"></viz-num> in progress,
   <span data-viz-text="board.counts.queued"></span> waiting</p>
<ul data-viz-each="board.rows" data-viz-key=".id" data-viz-row-done=".finished">
  <li>
    <b data-viz-text=".title"></b>
    <viz-bar data-viz-value=".done" data-viz-max=".total"></viz-bar>
  </li>
</ul>
<small><span data-viz-at="board"></span>
  <span data-viz-failure="board"></span></small>
```

A path is the source's name, then `.name` and `[0]` steps into what it
answers: `board.counts.active`, `spend.ranges.today.tokens`,
`board.rows[0].title`. `board#2` is the second declaration of `board` in
`uses` (the same source with other parameters). Only what the source gave can
be read; a step that is not there gives no figure.

- `data-viz-text="path"` sets the text of the element. With `data-viz-as="time"`
  (also `datetime`, `date`) a time stamp (ms or ISO text) is written as a time.
- `data-viz-value="path"` and `data-viz-max="path"` set `value` and `max`, for
  `<viz-num>` and `<viz-bar>`; `data-viz-done="path"` turns `done` on where
  the figure is true.
- `data-viz-show="path"` shows the element where the figure is true.
  `data-viz-state="path"` sets `data-state` to the figure as a lowercase token,
  for your CSS (`[data-state="failed"] { … }`).
- `data-viz-var="name:path"` sets the number `--viz-name` on the element, for
  CSS of your own: `width: calc(var(--viz-pct) * 1%)`.
- `data-viz-each="path"` repeats the element's first child for each item of
  an array (at most 200, any other children are dropped). Inside, a path that
  starts with `.` reads the item: `.title`, `.counts.done`, `.` for the item
  itself, `[0]` for its first step; `#` is the row's number (1, 2, …).
  `data-viz-key=".id"` keeps a row's element when the order changes, and
  `data-viz-row-done=".finished"` plays the finishing sweep once when it becomes
  true. Lists may nest.
- `data-viz-at="source"` writes when the source was read (`14:05:32`);
  `data-viz-failure="source"` writes why it could not be, and hides itself
  when it could.
- `data-viz-param="source.name"` on an input, select, textarea or button
  reads the source again with the parameter `name` set to what the control
  holds: an input or select when it changes, a button when it is pressed (its
  `value`; an empty one drops the parameter). Parameters in `uses` stay as
  declared. Changing an input or select drops what buttons set, so a filter
  starts from the first page. A next-page button is
  `<button data-viz-param="gen.cursor" data-viz-value="gen.next" data-viz-show="gen.next">更多</button>`;
  an estimate that follows the user's choices is a `<select
  data-viz-param="estimate.episodes">` beside figures read from `estimate`.
- `data-viz-ref="path"` on a `<viz-img>` or `<viz-video>` shows the output a
  source names by reference (a source's fields say which are references):
  `<viz-img data-viz-ref=".outputs[0].ref"></viz-img>` inside a row. The frame
  gets a short-lived link to the file itself; you never see or write one.
- An element whose figure is not there is empty and has `data-viz-nodata`, and
  `<viz-num>` shows a dash. A figure missing is never drawn as 0; style
  `[data-viz-nodata]` for the empty state.
- The frame shows the reading recorded with the card at once, then each newer
  one while the card is the newest of the conversation that shows live data.
  A source that cannot be read, or that this conversation may not have, keeps
  the last figures and says why in `data-viz-failure`.
- Parameters in `uses` are fixed. The tool result says what each source
  reported when the card was made. On update, restate `uses`.
- A link in the card keeps its address only if it is to a place in the card
  (`#id`); any other loses it. A card has no `<template>` element, and an element is never filled into a `<style>`: for CSS that follows a figure
  use `data-viz-var` or `data-viz-state`.
- The card runs no script, so it has no `<script>`, no `on…` attributes, no
  `javascript:` URLs, no `dshViz.*` calls, and Chart.js and D3 do not run: draw
  with HTML, CSS, SVG and the parts below. It loads nothing from outside, fonts
  and images included, holds no frame, object, link, meta, base or template element, has
  no link out, and `dshViz.canPrompt` is false. Tabs (`.viz-tabs`) still work.

### A form the user presses

Where this host lists tools a form can ask for (end of this skill), a card
with live data can hold a form the user edits and presses to ask you for one
of them. The card never calls the tool and sends nothing: a press writes the
request, naming the tool and the form's values, into the message box as a
draft; the user reads it and sends it, and you make the call as usual, with
every check the tool has.

```html
<form data-viz-call="video_generate">
  <textarea name="prompt">雨夜街头，女主回头</textarea>
  <select name="ratio"><option>9:16</option><option>16:9</option></select>
  <input name="duration_sec" type="number" value="5" min="3" max="10">
  <button>生成</button>
  <small data-viz-call-status hidden></small>
</form>
```

- `data-viz-call` names the tool; each control's `name` names the value it
  holds, after the tool's own parameter (for a tool that takes a list of
  items, the field of one item), with what the user leaves in it. Number and range inputs
  give numbers, a checkbox without `value` gives true or false, checked boxes
  or a multiple select sharing a name give a list, and the pressed button's
  own `name` and `value` count too: inside a row of a list, `<button
  name="based_on" data-viz-value=".outputs[0].ref">改一版</button>` asks for a
  new version of that output with the form's other values.
- Every value the user sends is one they can see: a card with such a form has
  no hidden inputs and no `form=` attribute, and a control the page does not
  show is left out of the draft.
- While a press is under way the form has `data-viz-busy`; afterwards
  `data-viz-call-state` is `drafted`, `refused` or `failed`, and a
  `[data-viz-call-status]` element inside says which.
- When the message arrives, call the tool with those values unchanged, put
  into its own arguments (one item per thing asked for).
  To show what it starts, update the card (`uses` may follow it with the
  parameters its source lists) or make a new one.

## Moving parts

The frame has these ready. They follow the theme, and jump to their end
state where the reader asks for less motion.

- `<viz-num value="1280">` shows a number whose digits roll when `value`
  changes. Attributes `digits`, `sig`, `unit`, `percent`, `compact`, `sign`
  and `currency` format it as `dshViz.fmt` does. It takes the font of its
  parent.
- `<viz-bar value="17" max="40">` is a progress bar, 6px high unless sized;
  with `done` it takes the finished colour (`--viz-done`).
- `dshViz.rows(list, items, { key, render, done, tag })` keeps one child of
  `list` per item. `key(item)` names the row; `render(item, row)` fills its
  element and gets the same one, still filled, each time; rows move to their
  new place, arrive and leave as `items` changes. Numbers and bars in a row
  that is filled anew go on from what they showed. A row sweeps when its
  `done(item)` becomes true. `tag` defaults to `div`.
- `dshViz.sweep(el)` plays the finishing sweep over an element once.
- `<viz-img>` shows an output image (or a video's frame) a live source names,
  set with `data-viz-ref`; `size="full"` takes the file instead of a small
  image. It keeps the output's aspect ratio once known (16:9 before), fills
  its width, and where the output cannot be shown it says why. Size it with
  CSS (`width`, `max-width`, `aspect-ratio`; `--viz-media-fit: contain` to
  show all of it).
- `<viz-video>` shows a video output's frame with a play button and plays it
  only when the reader presses it, with sound and controls; one video of the
  card plays at a time. Same `data-viz-ref` and sizing as `<viz-img>`.

## Images

The card cannot read workspace files or load images from hosts off the
allowlist. Write `data-viz-src` on the `<img>` instead of `src`, and the tool
embeds the image when you call it:

- `<img data-viz-src="figs/loss.png" alt="…">` — a file inside the
  workspace, relative to its root. Save a generated figure there first (for
  example matplotlib `savefig`), then render the card.
- `<img data-viz-src="https://…" alt="…">` — a public web image, fetched by
  the tool. Local servers and private networks are refused; copy such an
  image into the workspace and give its path.
- PNG, JPEG, GIF, WebP or SVG only, at most 5 MB each and 12 MB and 16
  images per card. Downscale big figures before embedding them.
- Give every image an `alt`, and `width`/`height` where you know them: an
  image that fails shows a placeholder box with its alt text, and the rest
  of the card still renders.
- Only `<img>` tags in the markup are embedded, not ones a script builds. A
  script that measures an image waits for its `load` event.
- The result lists each image that failed and why. Fix the path or URL and
  patch the card; do not fall back to `src`.
- An `update` reuses fetched URL images and reads workspace files again, so
  after regenerating a figure under the same name, any patch shows the new
  one.

## Keeping what the user set

A card reloads when the page refreshes, the session is reopened, or you
patch it. Keep the choices the user made so it comes back as they left it:

- Put `data-viz-keep` on a container (usually your root) and every control
  inside with an `id` or `name` is saved on `input` / `change` and restored
  on load; radios share a `name`. A single control takes the attribute
  itself, optionally with a key: `data-viz-keep="speed"`. A `.viz-tabs`
  with an `id` in there keeps its selected tab too.
- Restoring fires the control's `input` and `change` events, so handlers
  you wired redraw, and `dshViz.bind` renders the restored values first.
  Write controls before the script that reads them.
- Other state the user chose — a selected item, a step, a zoom — goes
  through `dshViz.state.set(key, value)` and
  `dshViz.state.get(key, fallback)`: JSON values, under 16 KB per card,
  readable synchronously the moment your script runs.
- Keep choices, not results: never data, computed output, or animation
  progress. A reset control calls `dshViz.state.clear()` and puts the
  defaults back.
- A patch keeps the saved state. Rename a key when a patch changes what it
  means.

## Handing back to the conversation

`dshViz.prompt(text)` puts `text` into the chat composer as a draft. The
user reads it, edits it if they like, and sends it; the card never sends
anything itself. Use it where the card ends in a choice the conversation
should act on: a quiz answer, a picked option, a submitted form, "go deeper
on this one".

- Call it only from a click or submit handler, once per action. Never call it
  on load, on a timer, or from `input` / `change` / slider events; those
  calls are dropped.
- Write `text` as the user speaking, in their language, carrying what the
  card knows: `我选了 B（O(n log n)），帮我解释为什么 A 不对`, not
  `button_b_clicked`. Keep it under 2000 characters.
- Check `dshViz.canPrompt` first. It is false where the card cannot hand text
  back (a card opened in its own tab, an older host); hide or disable the
  prompt-only controls then. The card must stay useful without them.
- The text lands in an empty composer, or replaces what a card put there
  before, so a user who changes their pick just gets the new text. If the
  user has typed or edited the draft, it is kept and a notice explains why;
  do not build flows that depend on the text landing.

## Card style

The user picks a card style in the plugin settings. The active one is
appended at the end of this skill under "Active card style", together with
any style files the user wrote. A card's look has two layers:

- The frame applies the style's hard parts on its own: colour tokens, fonts,
  radius, text sizes, and the chart defaults `dshViz.chartDefaults` sets (see
  `references/charts.md`). Keep using the theme variables and base classes;
  do not restate a style's colour values or load its fonts yourself.
- The style guide and the user's style files replace only the Taste section
  of `references/design.md`. Everything else in this skill still applies:
  the fragment rules, theme variables and `light-dark()`, the 11px floor, the
  size limit, the CDN allowlist, the chart setup, and every lint finding. A
  style that says "no gradient fills" overrides the default gradient; no
  style lets a card fetch, skip the theme variables, or set `color-scheme`.
- When they disagree, the order is: what the user asks for in this
  conversation, then the workspace style file, then the global style file,
  then the built-in style.
- Product-screen mockups ignore the card style. Draw them in the product's
  own colours, type and radius, still as `light-dark()` pairs.
- When a user style asks for specific colours, set them as custom properties
  on your root element (`#my-viz { --viz-series-1: light-dark(#…, #…); }`);
  your CSS and `dshViz.chartDefaults(Chart, root)` both read them there.

## In the reply

Around the card, write only what helps the user read or act on it — one or
two sentences at most. Do not mention the tool, the fragment, files, or any
of this machinery, and never paste the markup into the reply.
