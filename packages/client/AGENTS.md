# AGENTS.md — Web client stack

Rules for `packages/client/*` and the browser build entry `apps/web`, supplementing [root conventions](../../AGENTS.md#conventions) and [package rules](../AGENTS.md). Packages use `@deepseek-ai/dsh-client-<name>`. Read the [Web Client architecture](../../docs/subsystems/web-client.md), [Slots](../../docs/subsystems/slots.md), or [Conversation](../../docs/subsystems/conversation.md) reference before changing that layer. Read only the matching detail sections below; they remain requirements.

## Slot and props discipline

The [Slots reference](../../docs/subsystems/slots.md) owns the current design; these are the rules you must not violate when writing or reviewing client code:

1. **Two declaration forms**: use `ctx.slots.register({ name, children?, store?, inject? }, Component)` for a parent-owned extension position. Designers may use `ctx.slots.registerFactory()` for a component or assembly they consider reusable, without requiring multiple existing callers or unrelated parents ([applicability](ui-slots/README.md#reusable-component-factories)). The shell alone renders `'root'`.
2. **children = declaration + authorization**: the slots your component renders are exactly the keys of its registration's `children` object (spec values: `kind`/`scope`). Factory children obey the same `SlotMap` checks and global ownership rule. Rendering an undeclared slot, or declaring one someone else declared, fails at load. Slot names mirror the composition path: `<domain>.<entry>.<hole>` (for example, `'tool.call.toolview'`).
3. **Component props are the five shares, all derived**: `PropsRuntime<K>` (owner data plus scope/global seats), `PropsRenderSlots<S>` (children), `PropsRenderFactories` (`renderFactorySlot`), `PropsStore<H>` (store), and the inject face. Never hand-write or locally re-type a derived member. Factory props follow the corresponding `Factory*PropsOf` aliases.
4. **Hooks are framework-made only**: standing seats include `useSession`, `useSessions`, `useWorkspaces`, `useStore`, `renderSlot`, and `renderFactorySlot`; Factory definitions additionally receive `useFactorySlot`. The renderer also binds `use<Name>` hooks from provide contributions and inject `hooks` compartments. Business code never creates a hook or selector as a prop value — pass plain data and callbacks. (Component-internal behavioral hooks that subscribe to nothing external are fine.)
5. **Live data has exactly three channels**: parent knows it → owner props at the renderSlot site; only the component knows it → local state; shared across entries or survives remounts → a store declared at register. Derived data is a pure function over framework-hook data (`useMemo`), never its own subscription.
6. **Stores: read `props.useStore`, write `props.actions.*`** — the declared actions are the complete mutation API. Write the store as an exported `createXXXStore()` factory (module-level handles are forbidden — de-facto singletons); share by passing one handle to registrations inside `apply`. A Factory may instead receive the factory itself to create one handle per committed render position. Production code never calls the factory or `.create()` outside registration; tests do (that is the sanctioned zero-machinery path).
7. **inject returns plain data and callbacks** from the apply closure's own ctx — no hand-made hooks, no ReactNode producers, no whole-service objects. A registrant-private reactive fact uses the reserved `hooks` compartment (bare observables the renderer binds to `use<Name>`; components never see the sources). The plugin may use only the dependencies named by its `inject` declaration; there is no wider ctx to reach for.
8. **Factory local Components keep stable identities**: pass module-level function Components through `renderFactorySlot(..., { slots })`. Creating a Component function during render intentionally remounts that local subtree and resets its local state; the caller owns that behavior.
9. **A `key` states identity**: pass one when it names which entity or instance the element represents. A key that only silences a warning, or that encodes render order, misstates identity and makes a later remount or reuse decision wrong.

## Reactive read and contract-currency discipline

Render reads of external mutable data use framework hooks; handlers may read live snapshots. No component-owned subscriptions, useSyncExternalStore, or external-state mirroring. Resolve access through hooks, then declared stores, then inject callbacks; new framework extensions need main-thread arbitration. UI domains share JSON-compatible data/callbacks, with the declared lazy-argument and read-only buffer exceptions; ReactNode crosses slots. Keep observable source/snapshot identities stable and republish through the same source with registration notification. Resources use useResource; effects do not push render-derived state, and measurements need an injected hook plus a CSS/timing justification. Before changing reactive bindings, published values, cross-domain props, resources or effects, read [Reactive read and contract-currency discipline](../../.agents/instructions/client-reference.md#reactive-read-and-contract-currency-discipline).

## Export discipline (client plugin packages)

The /client entry is a public browser API: export only Cordis protocol values (apply/inject/Config), shared types and store factories consumed type-only. Keep implementation components/helpers/constants/handles private; every new value export needs user sign-off. Feature plugins must not runtime-import/re-export other feature values or use dsh.client.external to obtain them: shared types use import type, behavior uses injected services, UI uses slots. Stop and escalate if neither fits. Shared runtime code needs a narrow static owner. Tests import internals without widening the API. Before changing exports or cross-package imports, read [Export discipline](../../.agents/instructions/client-reference.md#export-discipline-client-plugin-packages).

## ctx discipline (components never see ctx)

`ctx` belongs to the apply world only: the plugin body and the inject factories closed over it. Components — every `.tsx` under a feature domain — receive all data and callbacks through the derived props shares; they never call a hook that reaches ctx, never import a service class to poke it, never read a React context (business components see zero contexts — `BindingContext` and its kin are renderer-internal). If a component needs something new, the answer is a prop threaded from its share's source (owner site, store declaration, or inject face), not a hook.

## Layering red lines

The stack separates React-free business data, renderer-owned bindings, and pure-props presentation. Business data stays out of interaction stores; drawing-only state stays out of Session logs. Before changing layer ownership, Connection/rpcId, notifier publication or tool cards, read [Layering red lines](../../.agents/instructions/client-reference.md#layering-red-lines).

## Dependency declaration

Before changing a client manifest, import, build face, asset or published payload, read [Dependency declaration](../../.agents/instructions/client-reference.md#dependency-declaration). Browser/type dependencies are dev-only; Host value exports need classification, Cordis peer/dev versions must match, and React type packages remain root-only. Use the existing dependency and client-package verifiers.

## Build-time browser environment

Before changing `DSH_CLIENT_*` reads or build/profile handling, read [Build-time browser environment](../../.agents/instructions/client-reference.md#build-time-browser-environment). These values are public fixed artifact content, not secrets or dynamic runtime configuration; complete-build record checks remain required.

## Shared modules and the module graph

Before changing external imports, module suppliers, preloads or chunks, read [Shared modules and the module graph](../../.agents/instructions/client-reference.md#shared-modules-and-the-module-graph). Module identity/materialization is distinct from Cordis service activation; feature plugins cannot use external requests to share feature values.

### The module graph sits below cordis DI

Module factories must be satisfiable before Cordis orders activation. Service inject, module external, and informational `dsh.client.inject` are different edges; the [comparison](../../.agents/instructions/client-reference.md#the-module-graph-sits-below-cordis-di) owns timing, cycles and suppliers.

## Conversation Node discipline

- A Chat business feature registers one `ConversationNodeDefinition` and its keyed `conversation.chat.node` renderer; do not add its event switch or fold to `Session`, `SessionManager`, or a central built-in dispatcher. Follow the [Conversation reference](../../docs/subsystems/conversation.md).
- `match(event)` reads only the current `SessionEventLike`. Every scalar event or packed Assistant run in a multi-input Context carries or independently derives the same stable business id; `update` folds one Match into State and remains deterministically replayable by logical log `seq`. Packed rows are update-only, and a Definition that consumes Assistant deltas implements both scalar and `chunkrow/*` branches without expanding members.
- The append hot path and renderers never scan the full event window, Contexts, or Chat Nodes. Accumulate in State, publish same-Turn/Step facts through `buildLocationData()`, and consume final Node data or constrained Location hooks.

## Directory regime (plugin packages)

One UI feature = one plugin package (`src/client/` browser half). A multi-domain package splits where its code could later become separate packages — ui-conversation is the example: `contract/` (the only shared API), domain directories that never import a sibling domain, and `apply.ts` as the single cross-domain assembly point; `scripts/verify-client-domain-graph.ts` enforces the levels. Registration goes through `slots.register` or `slots.registerFactory` in `apply` — never module-level side effects.

## Styling and localization

For visible UI, read [dsh-client-ui-ux](../../.agents/skills/dsh-client-ui-ux/SKILL.md) and [Styling and localization](../../.agents/instructions/client-reference.md#styling-and-localization); responsive changes also use [dsh-responsive-ui](../../.agents/skills/dsh-responsive-ui/SKILL.md). Preserve semantic tokens/CSS Modules, shared menus, typed locale dictionaries and complete localized primitive props. Keep user/model/wire data verbatim; match stable ids rather than translated copy. No fallback product text in primitives.

## Testing and coverage

The GUI test structure (three tiers, lane map) is settled in the [GUI testing system reference](../../docs/testing.md); repo-wide policy in [docs/testing.md](../../docs/testing.md).

- Client source packages are inside the per-file 100% coverage gate (`pnpm run test:coverage`). Genuinely unreachable defensive arms take a `/* v8 ignore -- <reason> */` comment with a real reason, never a bare ignore.
- Component specs render with realistic props or a driven fixture runtime and assert user-visible behavior, not class names, hook internals, or render counts.
- The jsdom environment comes from a per-file `// @vitest-environment jsdom` pragma on the spec's first line; the shared config stays node-env.
- Each tier asserts its own layer. Data-layer semantics belong to the runtime and host suites; component specs cover presentation behavior.

## Before you push: the local check ladder

Run the narrowest rung that covers the change. Reuse current results, including a successful build already performed by `test:web`. Inspect the running UI for visible changes. Report simulated data, unavailable live checks and unverified interactions separately.

1. **Every GUI code change** — `pnpm run test:gui` covers client and host tests.
2. **Any change that can alter the assembled browser or visible conversation/UI output** (client components or copy, `apps/web`, Vite, `dsh-host-webserver`, connection/handler/SSE) — additionally `DSH_SNAPSHOT=replay pnpm run test:web`: rebuilds the frontend dist, then runs the browser smoke pair (the real-host case self-skips without `DEEPSEEK_API_KEY`) plus the keyless replayed e2e scenarios. Isolate replay from credentials unless the real-host request is authorized. Linux PR CI uses the same read-only replay mode. Use `DSH_SNAPSHOT=refresh` only after confirming an intentional output change, or `DSH_SNAPSHOT=record` with a key to re-record fixtures.
3. **Before a PR** — use [dsh-pre-push-checks](../../.agents/skills/dsh-pre-push-checks/SKILL.md) to select the narrow checks for the outgoing diff; there is no repo-wide pre-push aggregate.

If `test:gui` is red on code you did not touch, neither silently fix nor ignore it: note it in your handoff so it lands in the next PR window's sweep.

## New plugin package checklist

Before adding a plugin package or cross-package slot contribution, follow the [New plugin package checklist](../../.agents/instructions/client-reference.md#new-plugin-package-checklist): manifest/build files, all three registration surfaces, actual slot-declaration waiting, and rebuilt browser output. `dsh.client.inject` is informational, never an activation barrier.

## New component checklist

Before adding or promoting a control, follow the [New component checklist](../../.agents/instructions/client-reference.md#new-component-checklist) and inspect the existing [primitives catalog](ui-primitives/README.md#component-catalog). Keep derived props, registration-owned stores, direct behavior tests, localization and the GUI/Web test ladder. Agent Notes follow the [root scope](../../AGENTS.md#conventions), not a blanket requirement for every non-trivial edit.
