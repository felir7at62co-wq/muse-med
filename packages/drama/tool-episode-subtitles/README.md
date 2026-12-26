---
description: "Build per-episode subtitles from measured speech, corrected toward the locked script by the bundled subtitle rules, without the model writing any text or time."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-episode-subtitles

English | [中文](README.zh.md)

## Summary

`episode_subtitles` creates an SRT, a version 2 clock receipt and a review list for each selected episode. It uses measured speech times and corrects recognized words toward the script with the bundled `subtitle_cues` rules. The model never writes dialogue, alignment or offsets. The default build reuses local transcripts. Reading original jobs and requesting new transcription are separate choices. Only the user can approve a new upload at the quoted price.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Desktop mounts the plugin inside its Office composition with the bundled runtime directory and the media executables it gives `jianying_draft`. The Desktop package set ships the tool with its subtitle rule assets. The plugin needs the tool registry, the system prompt, the Muse account service and a subprocess provider.

```yaml
- id: tool-episode-subtitles
  name: '@deepseek-ai/dsh-tool-episode-subtitles'
  config:
    pythonPath: /path/to/python-with-pypinyin
```

| Field | Default | Meaning |
|---|---|---|
| `source` | — | Bundled primary runtime directory; Windows uses `media/python/python.exe` beside it |
| `pythonPath` | — | Interpreter with `pypinyin==0.55.0`; overrides `source`. One of the two is required |
| `ffmpegPath` / `ffprobePath` | `ffmpeg` / `ffprobe` | Media executables |
| `packSeconds` | `600` | Target pack limit in seconds including silence. A longer individual shot occupies its own pack |
| `gapSeconds` | `0.8` | Digital silence after each shot in a pack |
| `maxChars` / `spaceWidth` | `14` / `0.5` | Effective characters per cue; a space counts as `spaceWidth` |
| `maxEpisodes` / `reviewPageSize` | `100` / `20` | Episodes per call and review items per page |
| `rulesTimeoutMs` | `300000` | Deadline of the rules process |
| `maxBatchInputs` | `10` | Maximum packs per confirmation |
| `uploadRetryBudgetMs` | `0` | Accepted for existing profiles. No value enables an automatic upload retry |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-episode-subtitles) lists every accepted field, including the transcription limits shared with `audio_transcribe`.

### Methods and files

`source` is `local`. A relative `project` resolves against the Session workspace. For an episode with a locked plan in `episode_packages/NN/package.json`, `build` checks the approved `reviews/epNN-pMM.json` selections and writes the derived `editing/NN-shots.json` for `prepare` and drafts. It refuses missing approvals, changed sources and conflicts with an explicit local selection.

Without a plan or review records for the episode, supply `editing/NN-shots.json` directly. Set `episode` to the number or two-digit code, `total_shots` to 1–500 and `shots` to one row per package. Each row pairs the same one-based `shot` and `package` with `video` and `expected_video_sha256`. A separate `audio` file requires `expected_audio_sha256`. Optional `lines` lists dialogue strings. Keep media inside the project. The tool measures the selected files in package order and preserves the supplied manifest.

`transcription` applies to `build` only. `wait_seconds` limits polling to 0–30 seconds. Zero allows one lookup when inspecting a receipt. It never grants permission to upload.

| `transcription` | Effect |
|---|---|
| `local` (default) | Reuse `transcript/shots/<audio_sha256>.json` without contacting the account. Report `asr_receipt` for an existing job and `asr_missing` for uncovered shots |
| `inspect` | Also read existing jobs and publish completed results. Never start or resume an upload |
| `request` | Also request new recognition for uncovered shots. The Host verifies the login and quotes the subtitle route for the measured packs, including silent gaps. The live Agent asks through `userQuestions` for a one-time decision covering this project, account, shots and estimated cost. Refusal, missing confirmation, changed login, price or pack bytes stop submission |

The `audio_transcribe` runner receives only approved new packs under `transcript/packs/` with purpose `subtitles`. Before each pack and each upload, the tool rechecks the selected audio and pack bytes, login, service and rate. The Host verifies the approved login again when it attaches the account cookie. If a long shot needs several uploads, an uncertain or failed part stops the remaining parts and packs. A staged pack without a unique receipt or a request to resume uploading cannot trigger another upload. Keep the original receipt for inspection. For completed packs the tool assigns each word by its midpoint and flags words in gaps or across boundaries for review.

Correction and layout run once per call through the vendored `subtitle_rules/run.py`. Each shot's result is cached in `subtitles/NN.state.json` under a key of its transcript, lines, names, rules digest and its own decisions. The clock is laid out again on every call: a cue past a trimmed shot is clipped or dropped with a `cut_by_trim` item, and a cue faster than the renderer's reading limit becomes `too_fast`. The SRT and its version 2 receipt are published at `editing/NN.srt` only when every shot is terminal; an episode with recognition pending or blocked keeps its previous files. The receipt also records digests of the episode's script lines, names and decisions, so drafts refuse the SRT after a script edit even when no media changed. An SRT already at that path that no `episode_subtitles` receipt covers, because it was made or edited by hand, is moved to `NN.srt.manual-<stamp>` with its receipt before the new one is published, and the result names it under `manual_srt_kept`.

`review` pages the items in `subtitles/NN.review.json`. With `decisions` it writes `subtitles/NN.decisions.json` and rebuilds the affected episodes without new recognition. Decisions are keyed by item ID, so they survive edits to other shots and stop applying when their own shot changes.

Draft builders use `localEpisodeSelection` from `@deepseek-ai/dsh-tool-episode-subtitles/selection` to check the same selected files, measured clock and subtitle input digests.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin configuration, interpreter resolution and the `episode_subtitles` schema |
| [`src/tool.ts`](src/tool.ts) | Argument checks, the per-root build lock, review paging, decisions and compact results |
| [`src/shots.ts`](src/shots.ts) | Package reviews, selection, durations, lines and names |
| [`src/local-manifest.ts`](src/local-manifest.ts) | Explicit picks, project file ownership and digests |
| [`src/approval.ts`](src/approval.ts) | Login, gateway quote, native confirmation and upload checks |
| [`src/hash-cache.ts`](src/hash-cache.ts) | Stat-keyed digests and digest-keyed probe memo in `<root>/.muse-hash-cache.json` |
| [`src/asr-pack.ts`](src/asr-pack.ts) | Pure pack planning, punctuation attachment and midpoint splitting |
| [`src/asr.ts`](src/asr.ts) | Pack manifests, WAV assembly and the runner calls |
| [`src/rules.ts`](src/rules.ts) | The rules digest and the managed Python process |
| [`src/clock.ts`](src/clock.ts) | Window and speed mapping onto the episode clock |
| [`src/build.ts`](src/build.ts) | Per-shot cache keys, clock layout, review items and publication |
| [`src/types.ts`](src/types.ts) | Type declarations only |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-episode-subtitles) — the exact `episode_subtitles` schema and description.
- [`tool-audio-transcribe`](../tool-audio-transcribe/README.md) — receipts, pacing and recovery of every upload.
- [`tool-episode-render`](../tool-episode-render/README.md) — the picture clock, `prepare` and the clock receipt.
- [Drama package map](../README.md) — adjacent short-drama tools.

-----

<a id="model-experience"></a>
## Model Experience

### The `episode_subtitles` tool schema

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-episode-subtitles) lists the `episode_subtitles` schema. Its prompt section `tool:episode_subtitles` distinguishes local reuse, inspection, approval and review decisions. Builds group episodes as `ready`, `waiting`, `needs_review` or `blocked`. Each blocking reason lists its own shots. `pending_shots` lists outstanding recognition by episode. A `waiting` result suggests only `inspect`. Reviews include recognized and scripted text on the episode clock. A user message ends the wait through `releaseOnUserMessage`. The result adds `wait_ended` and the existing job continues.

#### Token effect

The request gains one schema and a short fixed prompt section. Result length grows with the episodes and affected shots. Review pages contain at most `reviewPageSize` items.

#### KV Cache effect

Append-only. A stable mount keeps the request prefix reusable; changing the description or schema invalidates it. Each call adds its own result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Packed recognition can carry context across shots** — the silence between shots does not reset the recognizer; how often this changes text has not been measured on real episodes.
- **No re-transcription option** — a shot whose pack failed or became uncertain stays blocked; re-transcribing one shot alone is not offered.
- **Segments without word times keep one cue per segment** — such cues are listed as `long_cue` instead of being split by estimate.
- **Rolling back** — an older Muse reads these version 2 receipts and ignores their input digests. The rules need `pypinyin==0.55.0` in the bundled runtime.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The rule modules `subtitle_align.py`, `subtitle_cues.py` and `run.py` ship in `@deepseek-ai/dsh-drama-skills` under `skills/tweet-drama-draft-build/scripts/subtitle_rules`; `rules.ts` computes the same digest as `run.py`, and the span vectors in `packages/drama/skills/tests/fixtures/subtitle_rules_vectors.json` pin the window mapping in `clock.ts`.

</details>
