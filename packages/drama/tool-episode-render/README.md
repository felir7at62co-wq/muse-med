---
description: "Prepare and render short-drama episodes, measure subtitle timing from each shot's own audio, check delivered files, and manage reversible user bans for exact video versions with labels and reasons."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-episode-render

English | [中文](README.zh.md)

## Summary

Turn selected shot videos into a delivered episode without hand-written FFmpeg commands. `drama_render` measures each line's times from the shot that speaks it, prepares inputs, renders the medium-specific delivery style, and checks measurable output properties. `drama_video` records reversible user bans for exact video versions and exposes their labels and reasons. A ban needs no review evidence; neither an unbanned version nor a successful technical check means content approval.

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

Mount the plugin as one row of a short-drama preset; basic methods need the tool registry, and `ffmpeg` plus `ffprobe` on `PATH`. Strict source review also needs the current Host filesystem, sandbox policy, and Session projections. Missing review services stop strict rendering with `SOURCE_QA_HOST_UNAVAILABLE`; they do not disable basic methods.

A replacement worker can reuse native offline word timing, pronunciation and local-edit receipts for the same project. Source adoption reads the original review Session and checks the current source, report and OCR. A replacement soundtrack invalidates the affected clip and its dependent final output.

During a Host-classified unattended production task, candidate rendering scans selected shots that will receive dialogue subtitles with the local OCR tool before encoding. Dialogue found in the source at matching subtitle times returns the affected shot or package, timestamps and the OCR artifact for review and repair. Staging also checks the current prepared selection when an older candidate lacks its source receipt or mandatory observations. Completed ranges are reusable for the exact source bytes. Incomplete scans remain review findings. Formal source acceptance continues to require its own coverage and observation evidence.

On unattended projects with a script ID, `prepare` still probes every shot. A single background decoder samples the head, middle and tail of selected prepared videos without delaying the next episode. First speakers, speaker changes and changed audio references take priority when the package and script match. `signal_shots` also includes same-source speech comparisons and verified alignment discrepancies from `subtitles`, before or after preparation in the same renderer. Multiple observations on one shot share a check. `unverified` alone never raises its priority or implies silence. This routing neither runs recognition again nor counts frame checks as listening. `sourceSamplePercent` selects a stable share of other shots by script, episode and shot (integer 0–100, default 15). Setting it to zero keeps priority checks. The renderer reuses completed checks for the same prepared bytes and duration.

`source_sampling` reports this preparation and later matching calls. `speaker_map: false` means the speaker evidence is missing or inconsistent. `selected` counts ordinary shots chosen, `sampled` counts those actually checked, and `unchecked` includes pending, unavailable and unselected shots. `findings` lists prepared shot numbers with a missing frame. These checks do not verify voices, approve content or change a requested preview or final review.

```yaml
- id: tool-episode-render
  name: '@deepseek-ai/dsh-tool-episode-render'
  config:
    ffmpegPath: ffmpeg          # default
    ffprobePath: ffprobe        # default
    masterVolume: 1.45          # episode master gain, default
    bgmVolume: 0.24             # BGM gain, default
    preferNvenc: true           # probe h264_nvenc before each render, default
    fontsDir: 'C:/Windows/Fonts' # where libass finds SimHei, default
```

| Field | Default | Meaning |
|---|---|---|
| `ffmpegPath` | `ffmpeg` | The ffmpeg executable to start |
| `ffprobePath` | `ffprobe` | The ffprobe executable to start |
| `masterVolume` | `1.45` | Gain applied to the episode's own master audio; 0–8 |
| `bgmVolume` | `0.24` | Gain applied to the BGM bed; 0–8 |
| `maxBgmVolume` | `8` | Effective BGM gain ceiling after project/profile overrides; Muse creative presets use 1 |
| `preferNvenc` | `true` | Whether the GPU encoder is probed at all |
| `fontsDir` | `C:/Windows/Fonts` | Directory libass resolves the subtitle font from |
| `subtitleFontFamily` | `SimHei` | ASS subtitle font family |
| `watermarkFontFamily` | `Microsoft YaHei` | ASS watermark font family |

Font families above are deployment defaults, not model tool parameters. Both must be nonblank strings without commas or line breaks; invalid values fail Config validation. A project can override the body subtitle family as described below, but not the watermark family. Deployments providing Noto Sans CJK SC can set both defaults to `Noto Sans CJK SC`. Selecting a family does not change `fontsDir` or install fonts. Legacy rendering may fall back if libass cannot find it; active `subtitle_visual` delivery requires the measured font selection to match the requested family. When the medium requires a mark and ending, the single ASS burn follows their concatenation and uses the same watermark family throughout.

Host source-review consumers import `preparedSubtitleClockInputs`, `captureEpisodeSourceReview`, `createSourceQaStagedAccess` and their types from `@deepseek-ai/dsh-tool-episode-render/source-qa`. Project lookup and delivery checks use `findShortDramaProject`, `isShortDramaProject`, `createContentReviewVerifier`, `verifyEpisodeContentReview`, `verifyDraftSubtitleFont` and `parseSrtDocument` from `@deepseek-ai/dsh-tool-episode-render/delivery`. These built helper entries share runtime chunks with the plugin entry, retaining the existing error and source-evidence identities.

The host delivery entry exports `ENDING_AUDIO_ASSET` and `ENDING_EFFECT_ASSET` for checking bundled ending paths and hashes without copying asset identifiers. For working candidates, `normalizeSubtitleDisplay` and `formatSrtDocument` reproduce the renderer's display bytes from the bound original SRT. The original, displayed file and retained draft subtitle must each match their own recorded digest. This check does not cover overlay plans.

Host callers can provide `SourceQaStagedAccess` to render from a private captured copy while retaining original project paths as evidence identities. Missing captured mappings are rejected before file access. Each read verifies the mapped file's bytes; the mapping itself grants no approval. Strict callers must supply the real Session verifier and keep its owner guards through final publication. The [Desktop guardian](../../../apps/desktop-host/README.md#episode-execution-supervision) owns this cross-process composition.

Library consumers can import `ProcessChannel`, `MediaCommandOutcome` and `RenderSettings` from the package root to supply an owned media channel to `runDramaRender`. The staged audio and ending helpers reuse the same timeline and delivery policy for privately captured inputs; the caller owns input verification, cancellation and publication.

### Reversible video bans

Call `drama_video` with `project` and `method: "ban"`, an existing local `video`, and a nonempty string list `labels`, for example `["人物对调","字幕错误"]`; `reason` is optional. No image evidence is required. The tool hashes the file itself: byte-identical copies share a decision, while regenerated bytes at the same path remain independent. `inspect` reads one decision, `list` returns all decisions including released ones, and `unban` releases a mistaken or withdrawn ban without changing source-review records. `inspect` and `unban` accept either `video` or the exact `sha256` returned by the list when the old file no longer exists. Do not release a ban merely to make an export pass.

The project owns one `video-bans.json`: `{version:1,videos:[{sha256,labels,reason,banned,updated_at,video}]}`. SHA256 is lowercase, `video` is the absolute path recorded at ban time, `updated_at` is ISO time, and an absent reason is `""`. Unban retains labels and reason with `banned:false`; it never means approved. Writers reuse the atomic-write library's `<file>.lock` and same-filesystem atomic replacement. Invalid JSON, unsupported versions, duplicate hashes and malformed rows fail closed; write failures preserve the previous manifest. A leftover lock needs operator recovery, not automatic deletion.

`prepare` checks selected source bytes before probing, again before copying, and after copying. `render` checks current prepared sources before media work, checks actual encoded-cache bytes before use, and rechecks the source hashes consumed by this render before publishing its staged output under the manifest writer lock. A late ban leaves the previous delivery untouched. `verify` never deletes files: `video_bans` reports a directly banned output, or “当前选片含禁用素材，已有输出需复核” for currently selected sources. Without an immutable output source record, `output_source_mapping` remains in `not_checked` rather than certifying which versions an older output contains.

### Render and audio audition methods

`prepare` warns when two shots use byte-identical video files, even under different names. The warning names both shot numbers and leaves the timeline ready for intentional reuse. Compare the shots with the script before rendering.

| Method | Reads | Writes | Use it for |
|---|---|---|---|
| `subtitles` | The shot-sources manifest and the per-shot line plan | `editing/<集>.srt` | Giving already-written lines their times from each shot's own audio, without speech recognition |
| `prepare` | The shot-sources manifest and the subtitle | `video/<集>/shot_00N.mp4`, `audio/<集>.wav`, `editing/<集>-timeline.json`, `editing/<集>.srt` | Building every input a render reads, without encoding picture |
| `render` | The timeline, prepared shots, master, subtitle, BGM, and medium-required ending assets | The delivered MP4 and `exports/.render_cache/<集>/render.log` | Producing the delivery and returning its measured parameters |
| `verify` | The delivered file, its timeline, and its subtitle | Separate layout evidence when a visual target is active; video and SRT unchanged | Checking a delivery after the fact, or re-checking one from an earlier session |
| `stage_delivery` | A full resumable render, its timeline and burned subtitle, and a saved draft with a matching episode receipt | The episode's MP4-only upload folder and a sibling receipt | Collecting a technically verified candidate for content review |
| `audio_preview` | Project-owned original sound, timeline, explicit mix profile and optional music metadata | New aligned WAV auditions, music stem and analysis JSON under `audio/previews/` | Comparing added music against retained original sound before rendering picture |
| `subtitle_overlay` | Prepared sources, timeline, original SRT and explicit retained-text decisions | New overlay SRT and source-bound decision report | Avoiding duplicate overlays without changing burned-in text |
| `subtitle_layout` | Timeline and final SRT with an explicit shared visual style | New layout report, natural-width probes and delivery-sized PNGs | Measuring actual libass typography without changing cues |
| `speech_coverage` | Sources, timeline, complete displayed SRT and existing same-source word transcripts | Nothing | Reviewing speech-to-subtitle coverage in both directions |

| Parameter | Required | Meaning |
|---|---|---|
| `method` | always | One of the methods above |
| `project` | always | Project root holding `video/`, `audio/`, `editing/`, and `exports/` |
| `episode` | always | Episode number; padded to two digits on every path |
| `shots` | `subtitles`, `prepare`, `speech_coverage` | Shot-sources manifest: `{"shots":[{"shot":1,"video":"media/02/p1-clean.mp4","audio":"optional"}]}` |
| `lines` | `subtitles` | Per-shot line plan: `{"shots":[{"shot":1,"lines":["第一句","第二句"]}]}`; each entry is one cue, already split to delivery length |
| `alignment` | `subtitles` | Recognition timings: `{"shots":[{"shot":1,"strategy":"asr_aligned","cues":[{"text":"recognized","start":0.0,"end":0.8}]}]}`, clip-relative. Only the times are used; the text must match the script's lines |
| `timeline` | `render`, `verify`, `audio_preview`, `subtitle_overlay`, `subtitle_layout`, `speech_coverage`, `stage_delivery` | Timeline JSON, normally the one `prepare` wrote |
| `subtitle_srt` | `prepare`, `render`, `verify`, `subtitle_overlay`, `subtitle_layout`, `speech_coverage`, `stage_delivery` (`subtitles` optional) | The SRT to write, install, burn, or check; coverage needs the complete displayed SRT, and staging needs the exact burned SRT. `subtitles` defaults to `editing/<集>.srt` |
| `draft` | `stage_delivery` | Saved draft directly under the project's episode-local `02_剪映草稿/` |
| `speech_transcripts` | `speech_coverage`, strict `stage_delivery` | Project-owned existing `{shots:[{shot,receipt}]}` mapping to source-bound word-level transcript receipts |
| `speech_decisions` | optional, `speech_coverage`, strict `stage_delivery` | Project-owned listening declarations bound to this review's complete evidence hash; not a Host-issued listening certificate |
| `last_shot` | `render` | Last body shot this delivery covers; the timeline must hold exactly that many clips up to it |
| `bgm` | music-enabled `render`, `audio_preview` | The BGM bed, looped to the body end; ignored and unopened by an explicit `no_bgm` profile |
| `bgm_plan` | strict `render`; optional, other `render` and `audio_preview` | Existing episode plan; strict staging reads the explicit music decision and reason. Reports declared track sources, times, reasons, bed hash and same-sequence episodes without claiming listening approval |
| `mix_profile` | `audio_preview`; optional, `render` | Project-owned versioned audio profile; omission preserves legacy rendering |
| `audio` | optional, `audio_preview` | Project-owned original audio; defaults to `audio/<集>.wav` |
| `start_seconds`, `duration_seconds` | `audio_preview` | Nonnegative body offset and positive audition duration of at most 60 seconds, without crossing body end |
| `bgm_generation` | strict `render` with music; optional, `audio_preview` | Project-owned composer receipt. Its media SHA-256 must match the actual BGM bed |
| `intended_use` | optional, `audio_preview` | `commercial`, `non_commercial`, or `unknown`; overrides the plan's declared use for advisory license-risk reporting |
| `ending_audio` | marked `render` | The ending sound; only the shipped `tweet-drama-background-render/assets/ending_audio.mp3` is accepted. The ending plays its first 2 seconds, delayed to the body end |
| `ending_effect` | marked `render` | The shipped `tweet-drama-background-render/assets/ending_effect.mp4`; default `source_once` plays it at original speed, while explicit timeline `stretch_to_window` fits the complete source across the 2-second ending |
| `output` | `verify`, `stage_delivery` (`render` and `subtitle_overlay` optional) | The delivered file, or a new project-local overlay SRT; explicit overlay exports use `<output>.decision-report.json` and never replace either file |
| `force` | optional | `render` ignores its per-shot cache and re-encodes every clip |
| `resume` | optional, full-episode `render` | Reuse a verified delivery for the exact current inputs, or publish a new candidate under the project |

With `resume: true`, render binds the selected videos, master audio, timeline, source SRT, supplied mix and subtitle plans, active music and ending files, and effective settings to a request SHA-256. Reuse requires a matching source record for the same episode and path and an independent `verify` pass. Current-file checks also cover derived display subtitles and glyph reports before reuse or publication. An occupied path without matching evidence is preserved and a new candidate is allocated. Repeat the call with the same requested `output`, and use the returned `output` for downstream work. An explicit subtitle overlay is resolved again for the draft handoff.

With an active subtitle visual profile, each render retry measures the current display text. Candidate verification reads the subtitles again and shares that call's glyph measurements only when the cues, delivery, settings, media toolkit and measurement directory match. A separate `verify` or `stage_delivery` measures again. A verified episode can return both `summary.encoded` and `summary.reused` as zero: those fields count individual shots, not complete episodes.

When explicitly resuming a full episode, the renderer also binds the existing prepared source manifest when it includes the selected shots, master audio hash and timeline clips. This lets the Host compare the working pair with the original selection. It does not certify source review or speech coverage.

With `require_music_decision` and a verified picture clock, a resumable render fills a short mono or stereo signed PCM WAV music bed with silence up to the body cut. A deficit above 500 ms or 2% of the body stops the render. The master and source files stay intact.

Stage the exact returned render and saved draft together. The upload folder contains only `第<集>集.mp4`, with its receipt beside the folder. Staging preserves existing files if the episode, input bytes or an existing package conflict. The returned candidate is ready for content and editor review.

Staging rechecks source and draft receipts before publication and removes temporary copies after failure. If interruption leaves a matching receipt and an empty upload folder, the same request resumes without replacing the receipt.

Staging rejects symbolic links and junctions in a file or directory path, including its ancestors. A Windows short-name alias of a regular entry remains acceptable.

Every relative project input and output path resolves from `project`, including manifests, subtitle plans, alignment, subtitles, BGM, ending files, and explicit output. Absolute paths remain unchanged. Pass an absolute `project` across tools; a relative project root is resolved once from the process working directory. Ending assets outside the project use their installed absolute paths. Binary and font deployment configuration is unchanged.

Tool calls use the snake_case parameter names above; the registered executor maps them to the renderer's internal camelCase arguments. Common required arguments are checked before opening files; ending arguments are required only after the asynchronous medium resolution selects a marked delivery. Missing inputs, failed required encoding commands, an ending file whose bytes are not the shipped asset's, a `source_once` effect longer than the ending window, or an unverified tail frame throw with a Chinese repair instruction. The delivered file's own properties remain check results, so an encoded delivery reports its measured defects together. Active visual failures return checks before body encoding and publish no new MP4.

Project-root aliases are accepted for audio paths; inputs and existing output parents must still resolve inside the real project. Explicit audio-profile gains in auditions and renders override project gains, which override deployment defaults; the render preview reports these same effective gains.

`maxBgmVolume` caps the effective project, deployment or explicit-profile music gain in both previews and renders. It does not reduce original-audio gain. Muse creative presets use 1 with composer source gain at most −10 dB, so later mixing cannot boost a newly composed bed back above the source attenuation. This ceiling alone does not verify older beds or direct source imports; use a hash-matched composer receipt and the actual music gain for source-relative accounting.

### Explicit audio profiles and auditions

Deployments that provision local pronunciation checks can enable `enableLocalDialoguePatch` to expose `drama_patch_dialogue`. The tool uses two native pronunciation results issued by the current ordinary Session for the same phrase, with a suspected wrong reading in the target and a matching reading in the donor. Supply matching 80–600 ms windows. The tool keeps the target picture packets and sound outside the edited interval, then verifies the written MOV before returning its path and digests. The output remains a working candidate with speaker, listening, and source approval pending. Recheck the new audio and its timing before making subtitles or seeking formal adoption.

Deployments can enable `enableContentListeningReview` to expose `drama_review_audio`. `prepare` retains the complete playback mix of the current MP4. `preflight` checks the bound master against the rendered mix locally and reports weak, missing, or shifted signal windows. With the actual subtitles, it can flag retained signal after the last cue. `review` uses exactly one configured dedicated audio route and checks the mix, display subtitle, and bound authored dialogue against the same render. Blind review collects audible speech before comparing it with the script locally. Speaker review uses approved references from the current production package and retains uncertainty where they are missing. `review_status` reads an original attempt against the exact render and reports any recorded provider response ID and token usage, even if the candidate report failed. Currency reconciliation and formal listening acceptance remain separate steps.

For formal adoption, the same ordinary Session must verify two distinct original Jubian results and fresh downloads from the current episode package's storyboard. Keep the repair tool's original MOV path and use it for both picture and sound. The selected package review's `local_dialogue_patch` names both original source receipts and the pronunciation recheck issued on that exact MOV. Rebuild subtitles from word timing bound to the MOV's bytes. The usual OCR, visual review, and full speech and content checks still apply. Use foreground `drama_render` in the repair Session for the formal output and staging.

Pass `mix_profile` explicitly to select a project-owned JSON file. `schema_version` is `1`; `mode` is `legacy`, `no_bgm`, or `ducking`; `analysis_window_ms` is 10–1000. Optional `original_gain` and `music_gain` accept 0–8 and otherwise capture the existing deployment gains. `ducking` requires explicit `threshold_db` (−60–0), `ratio` (1–20), `attack_ms` (0.01–2000), `release_ms` (0.01–9000), and `knee` (1–8) under its `ducking` object. No profile means the existing fixed-gain render, without new report fields.

`no_bgm` does not require or open a music bed or a composition receipt. Strict staging still needs its explicit `bgm_plan` decision. It preserves the source's own sound, including any existing music or effects; it does not separate speech or remove embedded music. `ducking` uses original-audio RMS energy as its sidechain, not semantic voice activity detection. Attack and release smooth the added-music gain, and the original signal enters the mix once. Explicit-profile renders require new project-owned output paths and publish a separate, already-gained music-only `<output-name>.music-stem.wav` when music is enabled; existing outputs are not replaced.

`audio_preview` requires the profile, timeline and explicit audition interval. It processes from body zero with the final render's filter builder, then trims the outputs, so the sidechain history at the audition offset is retained. Trimming uses rounded 48 kHz sample bounds and rebuilt output timestamps, preventing overlapping AAC join timestamps from stretching an A/B window. The new preview directory contains `selected_mix.wav`, `without_added_music.wav`, an optional `music_stem.wav`, and `analysis.json`; repeated calls create different directories. Profile and audition paths must remain project-owned after resolving links. The music stem never includes the original audio.

The analysis separates frame RMS/sample peaks in dBFS from EBU R128 momentary (400 ms) and short-term (3 s) loudness in LUFS. Loudness observations occur every 100 ms relative to the audition start; incomplete windows return null with explicit warmup flags. These measurements do not establish listening approval. The report retains track names, intervals, declared licenses and use risks from an optional `bgm_plan`; absent metadata stays unknown. A hash-matched `bgm_generation` additionally supplies each source's measured mean and applied composition gain, distinct from the final `music_gain`.

### Medium and delivery snapshot

`project_config.json.project_bible.visual_medium` explicitly selects `animation_3d` or `photorealistic`; free-text `style` and aspect ratio never select a policy. `prepare` writes project-bible geometry and any explicit subtitle/audio sections into `timeline.delivery`, defaulting omitted geometry fields to 1440x2560 at 60 fps. Width and height must be positive even integers; fps must be a positive integer no greater than 240. Present invalid values, including null, fail before media work.

`render` and `verify` preserve snapshot geometry. An explicit snapshot medium wins when the project omits it; an explicit project medium supplies a missing snapshot medium. If both explicitly disagree, the operation requires a new `prepare` rather than silently changing the timeline. Old timelines without delivery metadata retain legacy geometry. When neither source declares a medium, reports warn and retain the legacy marked output. An explicit `canvas` conflicting with snapshot dimensions is rejected; animation also rejects a declared `body_end` differing from the clip end, requiring a body-only timeline to be prepared again.

`animation_3d` outputs only the body duration, adds no watermark style or event, mixes only master and BGM, and never opens ending assets, extracts a tail frame or concatenates a stale ending. Body subtitles remain enabled. `photorealistic` and unclassified legacy projects keep the following marked delivery behavior. Every method's `expected_duration_seconds` includes only its selected ending length.

### Project subtitle and audio settings

Keep approved settings under `project_bible.delivery` in `project_config.json`, not a root-level `delivery`. This is a partial example, not a replacement project file. Read and narrowly edit the existing file, preserving its schema version, revision, history, budget and remote bindings; `drama_project.changes.delivery` accepts geometry and the separate draft-style section below, not these formal-render subtitle/audio fields:

```json
{"project_bible":{"visual_medium":"animation_3d","delivery":{"width":480,"height":854,"fps":24,"subtitle":{"font_size_px":30,"margin_bottom_px":18},"audio":{"master_gain":1,"bgm_gain":0.1}}}}
```

`subtitle.font_family` optionally selects an already available, nonblank ASS-safe family without commas or line breaks. `font_size_px` is a positive finite nominal output-pixel size, not a measured glyph height; `margin_bottom_px` is finite from zero through output height. The renderer converts these into ASS design coordinates and rounds the bottom margin to an integer design unit. Alignment, spacing, outline and watermark remain unchanged. `audio.master_gain` and `audio.bgm_gain` are finite linear gains from 0 through 8; zero mutes that input. Source selection, mixing, normalization, limiter and ending gain are unchanged.

Outside the product's forced subtitle policy, each subtitle/audio section resolves as a whole: an explicit timeline section, including `{}`, wins over the current project section. A field absent from that selected section uses deployment or legacy defaults, not a field from the other section. A missing timeline section may inherit the current project section. Muse desktop presets supply a default subtitle style. An explicit project or timeline style keeps its normal priority. Deployments that explicitly enable `enforceSubtitleVisual` apply their configured portrait body style. This selects the output style without changing the project file or an existing approved video. Review actual output; an SRT alone does not record approved appearance.

Editable drafts read the same explicit audio sections with the same section priority. Without explicit gains their SDK defaults remain 1/1, independently of the formal renderer's deployment defaults; set both gains when matching the two paths. Draft typography uses separate editor units and is not changed by these formal-render subtitle fields. No font is installed or copied by these settings.

<a id="project-draft-style"></a>
### Project draft style

Set editable Jianying typography through `drama_project.changes.delivery.draft_style`, for example `{"watermark":{"font_size_ui":7},"subtitle":{"font_family":"山海经","font_size_ui":11,"border_width_ui":20,"transform_y":-0.465625}}`. Font sizes use editor UI units greater than zero through 100; the black border uses UI units from 0 through 100, and vertical position is from -1 through 1. A font name must contain 1–128 characters after trimming and no control characters. A stored request does not establish editor resource availability or usage rights; it does not install or download fonts.

`prepare` preserves this optional section in `timeline.delivery.draft_style`. A nonempty saved section that omits `watermark` inherits the project's watermark section; subtitle selection remains snapshot-first without filling its missing fields from the project. An explicit whole-section `{}` resets all draft typography, while `watermark: {}` resets only the watermark; the AI watermark defaults to UI size 7. Explicit custom sizes remain supported. Run `prepare` again to adopt project changes. This section does not change formal-render ASS or mix settings, and animation still omits the watermark and ending. The draft exporter owns font resolution and reports any fallback; inspect the candidate and its review rather than treating the requested family as verified appearance.

<a id="subtitle-visual"></a>
### Shared subtitle visual intent and real-width previews

An explicit `delivery.subtitle_visual` selects a complete versioned reference-canvas style: `schema_version: 1`, positive `reference_width/reference_height/font_size_px`, nonnegative `outline_px`, top-origin `center_y_ratio` from 0 through 1, and `max_width_ratio` greater than 0 through 1; `font_family` is optional. Without the product's forced subtitle policy, prepare captures the whole section; a saved `{}` restores legacy styling, while a missing section may inherit the project. Formal rendering scales nominal typography by reference height, centres white text with a black outline, and disables automatic line wrapping. Non-product callers retain their previous defaults.

Set `project_bible.delivery.subtitle.require_no_punctuation` to `true` to make `stage_delivery` reject Unicode punctuation in the exact burned SRT identified by the render receipt. Prepare snapshots the `subtitle` section. Omitting the flag or setting it to `false` keeps the existing advisory behavior, including for projects with `subtitle_visual`. Rendering and preview preserve the supplied text.

By default, an explicit project or timeline style, including a `{}` reset, takes precedence over `defaultSubtitleVisual`. A deployment can enable `enforceSubtitleVisual` to apply its configured portrait style. Landscape and square layouts retain the existing priority. The stored project and previously rendered media are not rewritten. Other deployments leave the flag disabled and retain explicit-style priority. The deployment selects the font independently; these values do not establish actual font resolution or pixel-identical editor output.

For portrait output in the packaged product, editable drafts use the calibrated editor subtitle defaults instead of legacy `draft_style.subtitle` overrides; editor units are mapped independently of the formal renderer. Other integrations retain their existing configuration behavior. The shared section supplies single-line policy and intended width, not a pixel-to-UI typography coefficient. Requested font names do not establish the fonts actually selected by either engine, and the stored width does not prevent clipping when editor wrapping is disabled. Verify the result in the editor.

Call `subtitle_layout` with `timeline` and the final `subtitle_srt` to measure distinct texts through the actual libass burn chain. Reports separate three-times-wide natural-ink probes from real delivery-sized previews; returned `subtitle_layout.preview_paths` name the latter. Black-outline allowance is an estimate, not a measured stroke. Standalone layout remains diagnostic. With an active `subtitle_visual`, `render` checks the final display before episode encoding: forced line breaks, ordinary punctuation, overwidth, unavailable measurements or an unconfirmed selected font return failure checks with `ok: false` and an empty `output`, preserving existing deliveries and measurement evidence. `verify` applies the same checks to the exact claimed burned-display SRT without normalizing it or rewriting the MP4. No visual profile retains legacy behavior. Split long lines only at actual word-time boundaries and compare short and long cues in both MP4 and the reopened editable draft; nominal values and successful saves do not certify visual acceptance.

Long-line fitting accepts only word edges that round to the cue's exact SRT millisecond, with at most half a millisecond plus floating-point error. Word order and overlap checks remain exact, and splitting retains the authored cue edges and measured internal word starts.

Long-line fitting accepts only word edges that round to the cue's exact SRT millisecond, with at most half a millisecond plus floating-point error. Word order and overlap checks remain exact, and splitting retains the authored cue edges and measured internal word starts.

### Actual words and final subtitle coverage

Call `speech_coverage` with `shots`, `timeline`, final displayed `subtitle_srt`, and `speech_transcripts` to compare every existing same-source timed word, including one- or two-character and script-extraneous speech. The read-only report distinguishes recognized words without subtitles, subtitles without corresponding recognition, and time mismatches. Complete cues matched to whole words tolerate up to one delivery frame at each edge plus SRT millisecond rounding. Source bytes, transcript receipts and raw results must match. The operation uses existing ASR evidence and makes no provider calls.

The mapping may cite an `audio_transcribe offline` receipt issued by this Host for the project. `align_subtitles.py --speech-transcripts` can use its exact recognized-word file to build a subtitle candidate, and strict coverage independently verifies the native issuance and current source and transcript digests. A local result with no reliable words leaves the clip pending, even if the script declares no dialogue.

When a cue partially overlaps an exact phrase in the same clip, a nearby edge word outside the cue can produce one timing mismatch with the measured word IDs. The overlap matches stay unchanged. A word already matched to another cue, an ambiguous claim, or a gap over 300 ms next to the missed word keeps the findings separate.

If text still disagrees within a cue, two or more complete words attributed only to that cue can expose a separate timing mismatch when a measured word extends beyond the display by more than the frame tolerance. The report retains the text disagreement and the original subtitle.

Optional `speech_decisions` binds caller-declared listening decisions to the complete evidence hash. A changed source, transcript, timeline, subtitle or mapping invalidates that binding. Listen before adding, adjusting or explicitly retaining an omission, and use the same final displayed SRT for MP4 and draft checks. Retained source-embedded text belongs in this full SRT even when the overlay-only SRT omits it. Findings remain advice; `listening_verified: false` never becomes a Host-issued human acceptance claim.

### Marked delivery prerequisites: the two ending files

Marked `render` requires both shipped ending assets and validates their bytes before media commands. Missing or substituted files block only that delivery mode; the diagnostic identifies an incomplete installation when the correctly hashed sibling proves the asset directory arrived.

| Asset | Path inside the skill package (`packages/drama/skills/skills/`) | Bytes | SHA-256 |
|---|---|---|---|
| Ending effect | `tweet-drama-background-render/assets/ending_effect.mp4` | 904,502 | `49308bce84b964c5ec6768655e84920731dcaabe14509a0d84b4c92aea590010` |
| Ending sound | `tweet-drama-background-render/assets/ending_audio.mp3` | 83,432 | `d1649e9c9231283a93ee3d28816c741ac3d389528654fca5ac69d75139943c0f` |

The marked ending lasts exactly two seconds (`ENDING_SECONDS = 2`). Its sound contributes only its first two seconds, delayed to body end. An omitted timeline `ending_effect_fit` retains `source_once`: the effect plays once at its own speed and an effect longer than the window fails. Explicit `stretch_to_window` fits the complete source into the two-second window without looping or black padding. With the shipped 1.020-second effect, the measured speed is 0.51; explicit fits return `ending_effect` source duration, target coverage and speed. Neither strategy changes the body boundary, ending audio or shipped-byte checks. Both ending arguments remain required.

### What subtitles does

`subtitles` reads the complete line plan and clip-relative recognition alignment, preserves the supplied text, and places valid measured spans on the episode clock. It does not recognize speech, infer words from audio energy, invent missing timing, or redistribute invalid spans.

`subtitles` and `prepare` treat single-line, punctuation-free cues of at most 14 effective characters as readability suggestions. Rendering without an active visual target keeps those suggestions advisory. When `normalizeSubtitleText` is off, input text is preserved. With an active `subtitle_visual`, `render` and `verify` require canonical single-line display text and measured width even if normalization is disabled; the 14-character suggestion remains advisory. With `normalizeSubtitleText` enabled, ordinary dialogue punctuation, physical line breaks and literal ASS `\N`/`\n` sequences become spaces in a separate display candidate; decimal and numeric grouping separators remain intact and the source SRT stays unchanged. Without an overlay plan, `render_preview.subtitle.path` identifies a candidate shared by rendering and editable drafts. With existing source-bound `speech_transcripts`, prepare measures the actual font width and may split an overwide matching cue at complete non-overlapping word starts; incomplete evidence or unavailable measurement leaves the cue unchanged for review. With an overlay plan, render resolves the original SRT and plan, while the draft uses the hash-bound resolved SRT and report; both use the same display text rule, and long cues need separate review. Long cues are not split by fabricated character-based times; listen and check both outputs. Invalid SRT timestamps still fail parsing because they cannot identify a renderable interval. The screenplay source remains unchanged.

Width-based splitting accepts an outer word endpoint beyond a cue only within 0.5 ms plus floating-point rounding error and only when it rounds to the cue's exact SRT millisecond. Interior split points still use measured word starts. Each piece must have a positive duration after rounding to SRT milliseconds; otherwise the original cue is kept. Measured word timestamps remain unchanged.

Alignment text is compared with the supplied line plan and never replaces authored dialogue. Missing evidence, text mismatches, undeclared speech and fast reading rates are advisory findings for Muse; they do not require approval or a warning-free report.

When available, `speech_observations` locates unmatched words, possible omissions and substitutions by shot and episode seconds. `word` uses measured boundaries; `line_window` and `shot_window` are review windows, not measured omissions. Check the selected original there. `unverified` is not silence. These findings do not identify speakers, trigger recognition or authorize regeneration. The aligner's `observation_source_sha256` binds a finding only; it cannot replace `source_sha256` for timing or repair.

An alignment row's supplied `source_sha256` must match the shot's selected sound file, including a separate audio source when selected. A mismatch leaves that shot's cues out of the new candidate. Existing alignment rows without a source digest remain compatible with ordinary subtitle builds. Source-bound automatic repair still requires every shot's digest. The alignment script requires measured word boundaries before certifying cue times, including when one recognition segment contains multiple lines.

A build with alignment or readability findings writes `<subtitle_srt>.draft.srt` only when usable cues exist, leaving the existing SRT untouched. With no usable cues, it writes only the latest attempt's `<subtitle_srt>.review.txt`, explicitly reports that no candidate was generated, and preserves any existing candidate and its review note. Otherwise, the candidate receives its own review note; the attempt note also records pending work after interruption. `prepare` and `render` return those notes and legacy `.blocked` markers as warnings while continuing with the explicitly selected readable SRT. A successful complete alignment writes the requested SRT and clears its observations. Saving, rendering and `ok: true` do not establish creative acceptance.

Each generated SRT or candidate has an adjacent `.clock.json` receipt for its exact bytes, episode, selected video and audio bytes, and ordered clip durations. Keep the two files together. `prepare` checks the receipt before replacing prepared assets and copies it alongside the installed SRT. `render` checks the selected receipt against the prepared pictures, selected audio and requested timeline before encoding or reusing an export. If the selected clips or timing change, run `subtitles` again with the current manifest and source-aligned timing. An intentionally hand-edited SRT can be selected as a separate manual file. SRTs without receipts remain supported and their alignment is unverified.

`subtitles` does not need the editor's `draft_style.subtitle` settings to time cues. `prepare` still checks applicable styles. If the subtitle clock is current, supplying just one of the two repair inputs does not trigger a repair or require the other input.

Pass `lines` and `alignment` together to `prepare` to allow one repair of a generated SRT whose bytes still match its receipt but whose source clock changed. Every alignment row must record `source_sha256` for the exact current audio file. The repair keeps the original text and order, saves the original SRT and receipt beside the rebuilt candidate, and checks the rebuilt clock before installing it. Incomplete alignment, changed dialogue, or an edited SRT requires review.

### What prepare writes

`prepare` copies each source video to `video/<集>/shot_00N.mp4`, lays the timeline out from the ffprobe-measured durations rather than declared ones, assembles the episode master by placing each shot's own sound at its own start (no gain, no per-shot resampling, one 48 kHz lossless write), and installs the subtitle at `editing/<集>.srt`. It encodes no picture. A cue that ends after the assembled picture is reported as a warning.

`subtitles` and `prepare` use the whole-frame picture duration when a single constant-rate video stream starts at zero, its measured frame count and duration agree at its own rate, and the container runs longer by at most 0.1 seconds. This also applies when the source rate differs from the delivery rate, such as 24 fps provider shots in a 60 fps episode: timing those shots by their 20–40 ms longer sound would move every later picture cut ahead of its voice and subtitles. The short sound tail is trimmed. Otherwise they keep the measured container duration. They round each absolute cut once so small audio tails and repeated rounding cannot shift successive picture cuts, the master audio and newly aligned subtitles. The draft uses the prepared timeline. After changing the selected footage or delivery frame rate, rebuild clip-relative subtitles from their alignment before preparing the episode again. Externally supplied SRT timestamps are preserved.

`render` rejects a cut that needs more frames than a verified source at the same frame rate provides. Rebuild the timeline, master audio and generated subtitles together before rendering again. This keeps a stale container-duration timeline from repeating a shot's final frame at the next cut.

`prepare` and `render` return `render_preview`: effective delivery geometry, the subtitle file and font, ASS design values and nominal output-pixel equivalents, and the explicit master/BGM/plan paths and gains. `render` writes the same facts into its log. Other methods return null rather than claiming to reconstruct a prior render's inputs. Missing prepare music inputs and an omitted optional plan produce advice, not a new approval requirement. An empty `bgm_plan` means no declared plan was checked, not that no music was mixed. SRT carries cue text and timing, not the approved review video's font style; compare the preview with the approved version before rendering. Nominal pixel values are scaled design values, not measured glyph bounds or a visual verdict. The tool does not identify pure music or verify that a bed contains its declared tracks by listening.

After successful preparation, `editing/<集>-sources.json` records `{shots:[{shot,package?,video,audio,sha256}]}` with absolute source paths and the prepared video's SHA-256. `package` is an optional explicit 1-based position in `episode_packages/<集>/package.json`'s `video_tasks`; it is never inferred from `shot`. Multiple clips may map to one package. The previous selection record is removed before inputs are changed, so failed preparation cannot leave it claiming completion. Source selection is evidence of copied bytes, not content approval. Explicitly mapped rows also record `package_sha256` when the episode package file exists: its full-byte SHA-256, including the referenced shot content. Review records must carry the same measured hash to count as current; any package-file change, including formatting, conservatively invalidates that episode's evidence. Missing package files leave this field absent rather than blocking legacy preparation.

When the episode has approved package reviews, `prepare` checks the current package revision, explicit package IDs, and the selected video paths and SHA-256 values before probing or writing the timeline. When a review names an audio source, its `audio_path` and `audio_sha256` must match the selection. A subtitle-cleaned picture may retain independently approved original audio. For local erasure, new reviews record `subtitle_erasure.route_version: 2` and a terminal status and reason for each route (`yudian`, `jubian_volcengine`, `gateway`, `free`). Earlier unversioned reviews retain their original checks. The prepared manifest binds the approved audio and review hashes to the assembled master and its exact clip cuts. Working previews remain possible without audio approval.

`stage_delivery` requires the prepared selection manifest and rechecks its approved sources and master cut times. Existing pending or rejected reviews and distinct unapproved or banned audio prevent candidate publication. An approved separate audio selection requires the draft to use the same independent master as the render. A positive `jubian_script_id` or `project_bible.schema_version: 1` requires current source review, speech coverage, measured audio/video boundaries and independently checked draft tracks before staging. Missing or false project/timeline flags cannot disable these checks, including when the tool uses an episode directory below the marked project. Unmarked projects without reviews may still stage candidates after re-preparing from embedded video audio. `verify` continues to check the media technically. Picture, dialogue, and native editor playback require content review.

For unattended renders of recognized short-drama projects, for formal staging of these projects, or when `delivery.require_source_review` is enabled, formal rendering and staging require current `source_qa` evidence for every package. `source_qa.version: 1` contains `selected` and, for a cleaned picture, `original` plus `affected_intervals`. Each source binds `media_path`, `media_sha256`, `ocr: {path, sha256}` (or a nonempty ordered array of those references for a multi-call scan) and `inspection: {path, sha256, session_id, review_id}`. The Host verifies the actual successful OCR execution and complete durable video observations. Missing execution evidence requires a fresh inspection. Complete OCR coverage and observed frames must match the current source. Artifact records must be JSON objects, and every shot needs evidence before an episode summary can be issued. The Host proof scope is released with its service providers and reacquired when they return. Every remaining OCR segment needs an exact `text_decisions` entry with `segment_index` (and zero-based `ocr_index` when using an array), `text`, source `start_seconds` and `end_seconds`, `kind` (`non_dialogue_text` or `disclosure_watermark`), `reason` and `observation_frame_ids`. Text classification remains a model judgment. Cleaned media requires observed before-and-after frames inside each affected interval and retained original audio. Prefer `video_source_review`, or `video_inspect` when complete-review mode is enabled, to add observations at the missing timestamps. The render fingerprint and staged receipt bind the source QA summary and files, so changed media, observations or decisions require revalidation. Non-strict working previews keep their existing behavior.

For strict projects, `prepare.clips[]` records the actual source path, SHA-256, and package number when known. Inspect this path and use complete review `status` with `review_id` and `include_source_records: true` to retrieve issued OCR and inspection references for that source. Select artifacts by coverage and record the decisions for visible text.

To repair missing evidence, run `video_ocr` on the complete selected source with `frame_interval_seconds: 0.25` for new short-drama checks, continuing from `next_start_seconds` if necessary. For longer sources, retain each issued artifact in order under `ocr`; consecutive ranges must cover the same source without gaps, and each is verified against its own successful Session tool result. Text decisions use its zero-based `ocr_index`. Old OCR files without `evidence_algorithm: decoded-pts-spatial-v2` must be rescanned; source files and Session data remain unchanged. Read the raw lines and intervals, then prefer the complete companion `video_source_review`; use `video_inspect` only when its complete-review mode is enabled. Run `scan` and add the relevant OCR or cleanup interval midpoints through `timestamps_seconds`. Use `next` to present each image and `observe` to record its actual content. Take `ocr.path` and `ocr.sha256` from `raw_json_path` and `raw_json_sha256`. Take the inspection path, digest, Session identity and review identity from `observation_report`, `observation_report_sha256`, `observation_session_id` and `review_id`. Preserve the exact tool paths, including Session cache paths outside a nested project. Copy these values into `reviews/ep<episode>-p<package>.json` as `source_qa`; repeat for the original when cleanup was performed. Use precise decisions for text actually inspected. In a cleanup whose selected file is clean, the original scan may declare `burned_dialogue` only for recognized frames and an actual observation inside the declared `affected_intervals`. The selected clip still accepts only reviewed non-dialogue text and disclosure watermarks. Existing compatible scans with spacing at most 0.5 seconds remain readable. Re-run `prepare`, formal `render` with `resume: true`, and `stage_delivery`. These evidence operations use the existing authorization and require no new user confirmation.

Completed native and PTC evidence survives a restart of the same actual Session. `SOURCE_QA_TOOL_PENDING` means the successful subtool result still needs to commit. Finish the current `run_code` and retry `render` or `stage_delivery` in a subsequent independent tool call, retaining the completed OCR and observations. Pending or unknown evidence cannot be marked complete. A new Session adopting sources again requires its own free scan and observations; unchanged previously archived delivery can use the Host's read-only receipt checks.

Strict uniform-subtitle delivery rejects `retain_embedded` dialogue decisions. Non-strict working previews can retain their existing embedded-subtitle plan.

Source QA matches evidence intervals against each observed frame's actual `decoded_time` using the half-open interval `[start_seconds, end_seconds)`. A requested seek time inside the interval cannot establish that the decoded picture lies inside it. Source paths are matched by their resolved file identity, so Windows case or junction aliases can refer to the same file while an identical-byte copy remains a distinct source.

A resumable render with measured subtitle layout records `delivery_inputs.subtitle_visual_verification`. It binds the final SRT digest, actual layout report path and digest, successful text/width/selected-face checks, requested font, delivery `width`/`height`/`fps`, and the complete effective `visual` configuration. The report remains in `input_files`. An earlier candidate missing the full visual configuration remains preserved and cannot certify reuse of the current measured render.

Set `project_bible.delivery.audio.require_music_decision` to `true`, rerun `prepare`, and use a full `render` with `resume=true` to require a music decision before staging. Pass the current `bgm_plan`, with an episode `music_decision` and nonblank `decision_reason`. For `none`, use `mix_profile` mode `no_bgm` and an empty `segments` array. For `music`, pass the exact composer WAV as `bgm` and its receipt as `bgm_generation`. Each segment records the `source_sha256` and its catalog `track_id` from the library. For an approved reused track, instead set `selection_origin: "approved_reuse"` and explain its reuse in the segment `reason`. Staging compares the episode, plan, timeline, source order and intervals, the rendered bed SHA-256 and a nonzero effective mix gain. A rendered music stem or a transcoded copy with different bytes cannot substitute for the composer WAV. The candidate receipt records the decision, reason, effective gain and input digests. Playback and licensing remain separate review items. Omitting the flag preserves legacy staging.

For a full resumable candidate in a Host-assigned unattended production task, the renderer checks this decision and the selected composer receipt before media processing. Manual previews, partial renders and explicit opt-outs keep their existing behavior. For an unbound subtitle, retry `stage_delivery` with the original SRT whose path in `input_files` and SHA-256 match the working MP4 receipt. Missing music evidence must be supplied to `render`, not added during staging.

Set `project_bible.delivery.subtitle.require_speech_coverage` to `true`, rerun `prepare`, and render with `resume=true` to produce the evidence required by strict staging. Supply `speech_transcripts` for the actual selected audio, and include `display: {embedded: false, subtitle_sha256, video_sha256: [...]}` in the mapping. This declaration identifies the complete external display SRT and all selected picture SHA-256 values in shot order. Known subtitle overlays and renders lacking a subtitle-source receipt are refused. A displayed cue may meet a picture cut declared by the prepared timeline at SRT millisecond precision. A cue spanning that cut blocks staging. The check uses current source-bound word evidence and stops on incomplete evidence or outstanding findings. Only `keep` or `asr_error` listening declarations bound to this comparison can clear an existing speech finding. The candidate receipt records the comparison evidence SHA-256. Review playback for cuts inside a source clip and for picture and dialogue quality. Unmarked projects retain opt-in speech checks.

Strict staging also requires measured stream boundaries and a newly verified independent-audio draft. Its saved receipt binds the checked master audio placement, muted body clips and editable subtitle text and times.

For short-drama projects and explicit source-review workflows, staging also reads `_probe/delivery-config/film-reviews.json`. The selected entry in `films` must bind the current output path and SHA-256, set `reviewed: true`, retain `picture`, `audio`, `subtitle` and `spec` as `ok`, and have no unresolved `issues`. Technical `verify` results do not supply this review.

`content_review.version: 1` contains ordered `sources`, the final `output`, and `audio`. Each visual target records its current `source` and `sha256`, its source `shot` where applicable, and `inspection: {path, sha256, session_id, review_id}` from the actual complete video-observation tool. Its `checks` cover the full target duration for `physical_logic` and `continuity`, with `start_seconds`, `end_seconds`, `status: "ok"`, script-grounded `expected`, observed `reason`, and at least two distinct `frame_ids`. Address every detected observation frame in both dimensions. For each final package join, one continuity check must cite a decoded frame on each side within 0.5 seconds of the cut. The check can overlap the surrounding checks. Compare the visible changes in wardrobe, props or action against the script, including planned changes. Physical logic is assessed against the selected story and medium, including deliberate effects, rather than a universal realism rule. The Host verifies current Session issuance, exposed images, current bytes and unresolved observation uncertainty; these records support a judgment without proving perfect semantic detection.

`audio` records `status: "ok"`, `session_id`, `question_call_id`, and full-duration `pronunciation` ranges with `status: "ok"` and a nonblank reason. Its answer must come from the actual `ask_user_question` call using the output-specific question returned by `contentListeningQuestion`; only the explicit completed-listening option passes. ASR matches, a model-written pass, pending answers and unresolved custom notes cannot substitute. Validation reads existing answers and never opens a question or starts paid transcription. Only questions and answers issued by this Session after its inherited prefix count; restoring the same Session retains its answers. Host initialization awaits and retains the observation and listening readers before publishing this validation. Generic unbound editing retains its prior behavior. Existing `speech_coverage` still flags ASR/text differences; calling one an `asr_error` does not replace actual listening. Current short-drama sound acceptance still requires real listening evidence; this check is not an autonomous acoustic reviewer and does not certify unattended pronunciation repair.

An explicit short-drama subtitle-font proof also binds `muse-review.json`, the retained font and licence bytes, and every non-watermark native text span to the requested managed family. Staging verifies the nonempty font and licence against the installed product media manifest, checks the saved `font.path` references, and requires the top-level `delivery_ready` flag. The manifest may list unrelated empty files. The candidate receipt retains `draft_font: {snapshot_path, snapshot_sha256}` for `muse-original-draft-content.json`, an exact copy of the initially verified native JSON. The snapshot is created without overwriting another version, and its hash must match the initial `draft_content.json` source record. This original evidence remains usable after a user edits or saves the live draft in Jianying; those edits need their own review and do not rewrite the reviewed MP4. Source/output video, review, snapshot and font hashes are rechecked before publication. Generic unbound work retains its existing font behavior.

The staged receipt retains the review and observation file hashes, and the final file-presentation and attachment paths recheck them. Replacing a source or repairing a segment invalidates its old review and the rebuilt output review. Keep unreviewed work as a working candidate and continue independent tasks; do not move it into `01_可交付视频` or report it as delivered.

Per-shot encoding caches require a matching source-byte hash, executable and exact encoding arguments, including duration. Cache identities are published only after a successful nonempty encode; missing identities and changed sources/settings re-encode automatically. `force` still bypasses reuse.

A supplied BGM plan contains `episodes:[{episode:"02",body_duration_seconds:12,segments:[{track:"name",source:"music.mp3",start_seconds:0,end_seconds:12,reason:"scene mood"}]}]`. Duration must match the current body; segments must have valid, ordered, in-bounds times. `prepare` preserves its prepared files and reports optional plan reading or validation failures as warnings, leaving the plan unchecked; `render` still rejects those failures before encoding. Gaps, overlaps, one track and recurring motifs remain creative choices. Repeat advice compares resolved source paths in order within this plan, without case folding or audio fingerprinting. The reported bed hash binds the declaration to this render input; it does not establish that the bed contains those tracks or fits the scene.

`bgm_plan` also preserves the episode's optional `intended_use`, segment `track_id`, and `license_info`, and returns normalized per-track `license_records`. The [license metadata library](../bgm-license-info/README.md) defines unknown facts and use-risk warnings. Warnings remain advisory and are included in the render report; declarations do not certify rights or replace model-license requirements. A declared `source_sha256` is retained without rehashing each source track. Methods that do not read a plan, including `verify`, return unknown intended use and empty license records, with `bgm_license_info` in `not_checked`.

### Existing picture text and overlay exports

Subtitle exports accept aliases above or at the project root, including macOS system directory aliases. Links within the project output path remain rejected, and existing output files are never replaced.

Inspect source text with the existing offline [video inspection tools](../../perception/tool-video-inspect/README.md) before authoring `subtitle_plan`. Its JSON uses `schema_version: 1` and `decisions` containing `shot`, actual `source_sha256`, shot-local `start_seconds` and `end_seconds`, `text`, `action: "retain_embedded"`, `reason`, and optional `evidence_paths`. These references remain caller declarations, not Host-issued OCR or acceptance receipts. Missing or ambiguous OCR needs preview, not a paid erase or regeneration request.

`subtitle_overlay` requires prepared `video/<集>/shot_00N.mp4` inputs and hashes every selected timeline source. It omits an external cue only when the decision covers the complete cue and its punctuation-normalized text matches. Partial overlap, unmatched text and empty observations leave the complete cue in place with review advice; the resolver does not split or invent timing. A source-hash mismatch or invalid shot-local interval fails as stale input. The original SRT remains unchanged. `prepare` and `render` accept the same optional plan; rendering burns only the resolved external cues.

The result's `subtitle_overlay` binds the plan, original SRT, new `resolved_srt` and all selected videos by SHA-256, and names the full `decision_report`. Without explicit `output`, files use a new `editing/subtitle-overlays/epNN-<unique>/` directory. A draft consumer must reuse that resolved SRT and report rather than filtering again. `retained_embedded` entries describe text already in video pixels: they are not editable subtitle clips and cannot inherit external font size or position. The authored transcript remains separately available. Technical success does not certify that every source frame is free of other text.

Before publication, the resolver rechecks the original SRT, plan and selected video hashes. If report publication fails, rollback removes only its newly written, unchanged regular SRT; changed bytes, links and concurrent report files remain. A failed rollback reports both errors.

### Delivery style

| Element | Value |
|---|---|
| Picture | Snapshot width, height and fps; legacy 1440x2560 at 60 fps; H.264 high@5.1, `yuv420p` |
| Rate control | 24M target, 30M peak, 48M buffer, two-second GOP |
| Overall bitrate floor | 4.6 Mbps over the delivered file |
| Endings | None for 3D animation. Marked delivery: 2.000 seconds frozen from the last body shot's real tail frame. Default `source_once` screen-blends the effect at 0.90 over the opening 1.020 seconds; explicit timeline `stretch_to_window` fits its complete motion across both seconds |
| Subtitles | Legacy styling uses the configured family, size 40 on a 1080px-wide ASS canvas, a 140/1920-height bottom margin, spacing -2 and width-scaled black outline; `subtitle` overrides its body family, size and margin. Explicit `subtitle_visual` instead selects reference-height-scaled size and outline, zero spacing, centred positioning and no wrapping. Both retain the single marked-delivery `内容由AI生成` watermark and `ScaledBorderAndShadow: yes`; the burn chain ends on `fps` at the snapshot rate and preserves concatenated timestamps |
| Audio | Effective project or deployment gains (defaults: episode master 1.45, BGM 0.24) to the body end; marked delivery retains the ending sound's first 2 seconds delayed to the body end, `amix` normalised off and `alimiter=0.95` |
| Container | AAC 192k at 48 kHz, `+faststart` |

### The three known traps

- **The tail frame.** `-sseof -0.05` returns exit code 0 without writing a file on some sources, so the frame was silently wrong. This package always seeks with `-sseof -0.1`, and it does not trust the result: the extracted frame's `framemd5` must equal the last frame of a full sequential decode. When it does not, the frame is re-extracted by index; when that still does not match, the render stops instead of freezing an unproved frame. The evidence is returned in `tail_frame`.
- **The GPU encoder.** A driver too old for NVENC, a missing build, or a busy GPU session all fail the probe the same way. The probe encodes one frame of a 256x256 source — some NVIDIA generations reject smaller frames — and a failure falls back to `libx264` by design, with the probe's own output recorded in `encoder_fallback_reason` and in the render log.
- **The frame rate after the burn.** The burn runs on the source's own time base, so an `fps` filter placed before `ass`/`subtitles` does not survive into the encode: the container still reports the delivery rate while a fraction of the frames decode. The burn chain therefore ends on `fps=F`, where `F` is the snapshot frame rate (60 for legacy timelines), preserving the concatenated timestamps. Body and ending color properties can differ and trigger a filter rebuild; rewriting timestamps from filter-local frame counts would restart them at zero and cause the encoder to drop the ending. Body encoding holds the last converted frame for one frame at the delivery rate, so a lower-rate source can reach the prepared cut. Effect rate conversion and subtitle burning also extend the tail. Outputs are capped to the declared clip or delivery duration, with no additional ending in 3D. Truncated picture still fails verification, and nothing trusts metadata alone — `decode_probe` decodes a frame at the head, the middle, and just inside the tail.

### Check codes

`render` runs the five delivery checks plus the three visual checks when a `subtitle_visual` is active. `verify` runs all applicable checks in the table; `subtitles` runs its own two. `ok` means only that the executed failure-severity checks passed. `not_checked` explicitly lists unmeasured QA, including speech alignment, unwanted source-embedded subtitles, content review and BGM listening. Removing unwanted provider captions is separate from the intended final SRT burn-in; neither operation disables the delivery subtitle style.

Active visual rendering measures the final display cues before body encoding. A failed text, width or requested-font check preserves the existing MP4 and its source record; no replacement output is published. `subtitle_layout` remains a standalone diagnostic report. With an active visual target, `verify` writes separate layout evidence for the exact claimed SRT without normalization, splitting or input edits. It cannot establish whether that SRT matches the video's burned-in text.

`verify` checks the output source record against the requested episode, normalized absolute output path, and actual file SHA-256. A record bound to another episode or path fails even when the MP4 bytes match. If the record or its binding is missing, technical checks can still pass and `output_source_record` stays a failed warning. Reuse during automated recovery requires a passing `output_source_record` and independently matched current inputs.

| Code | Severity | Passes when |
|---|---|---|
| `duration` | failure | The measured duration is within 0.15 s of body end plus the ending |
| `video_stream` | failure | Snapshot geometry and H.264 |
| `frame_rate` | failure | Snapshot fps within 0.01 |
| `audio_stream` | failure | An AAC 48 kHz audio stream is present |
| `bitrate_floor` | failure | The overall bitrate reaches 4.6 Mbps |
| `decode_probe` | failure | A frame decodes at the head, the middle, and 0.1 s inside the tail, and both streams decode in full without errors |
| `av_stream_clock` | failure | `verify` compares the measured video and audio start and end. One video or AAC frame of boundary rounding is allowed, along with audio ending at the declared body cut for a silent tail. Missing stream timestamps are reported as unchecked. |
| `black_frames` | failure | No black stretch reaches 1.0 s |
| `fade_to_black` | warning | No black stretch reaches 0.3 s |
| `silence` | failure | No silent stretch reaches 3.0 s |
| `long_pauses` | warning | No silent stretch reaches 1.0 s |
| `subtitle_bounds` | failure | Every cue lies inside `0`–`body_end` and inside the file |
| `subtitle_display_text` | failure | Active visual delivery: each display entry follows normalization rules, with no physical or literal ASS line breaks |
| `subtitle_display_width` | failure | Active visual delivery: the layout report is measured and every entry fits its available width |
| `subtitle_display_font` | failure | Active visual delivery: each display entry has measured font-selection traces matching the requested family |
| `subtitle_present` | warning | The subtitle carries at least one cue |
| `subtitle_line_coverage` | failure | Every declared line has an alignment entry in its own shot, and every shot with recognized speech declared a line |
| `subtitle_timing` | failure | `subtitles` only: every cue is non-empty, ordered, inside `body_end`, and below 20 spoken characters per second |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how one call is executed and where the code lives; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The package is built on four commitments:

- **Enforce the delivery where it is produced.** The picture geometry, the rate control, the subtitle style, the ending, and the audio mix are the operator-approved specification. Validated project and timeline metadata select geometry and medium treatment, and the operation that writes the file is the operation that checks it.
- **Report the artifact, throw on the obstacle.** A delivered file that misses the bitrate floor is a domain outcome: the operator still needs the file, so it comes back with `ok: false` and one repair line per failed check. A missing input or a failed command is an environment problem: it throws, because there is nothing to hand back.
- **Prove the tail frame.** The ending is the one frame nobody can inspect afterwards, so its source record is a returned value rather than a comment. The `-sseof` result is compared against a sequential decode every time, and a mismatch is either repaired by index or refused.
- **One injected process edge.** Every module takes a `MediaToolkit`; only one function starts a process. The whole pipeline therefore runs in tests against a stub channel, and the real channel is exercised by its own three-process spec.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config`, argument resolution, the method dispatch, and the `drama_render` schema and description |
| [`src/delivery-policy.ts`](src/delivery-policy.ts) | Validates project/timeline metadata, rejects medium conflicts, and resolves legacy warnings and medium treatment |
| [`src/delivery.ts`](src/delivery.ts) | Delivery defaults and style: geometry, encoder arguments, the ASS header and timestamps, the shipped ending assets, the ending filter, and the audio mix graph |
| [`src/ffmpeg.ts`](src/ffmpeg.ts) | Process channel, ffmpeg and ffprobe wrappers, and shared media measurement |
| [`src/audio.ts`](src/audio.ts) | Explicit audio profiles, project-owned auditions, composition receipts and short-window energy/loudness measurements |
| [`src/paths.ts`](src/paths.ts) | Where one episode's render inputs and outputs live, and the existence check that distinguishes a cache miss from a broken path |
| [`src/timeline.ts`](src/timeline.ts) | Reading, validating, selecting, laying out, and serializing the episode timeline |
| [`src/subtitles.ts`](src/subtitles.ts) | SRT parsing and writing, and the ASS document the delivery burns |
| [`src/subtitle-plan.ts`](src/subtitle-plan.ts) | Source-bound existing-text decisions and separate overlay exports |
| [`src/speech.ts`](src/speech.ts) | Alignment parsing and line placement on the episode clock, with no recognition |
| [`src/cues.ts`](src/cues.ts) | `subtitles`: the line plan, the per-shot detection, and the written SRT |
| [`src/subtitle-visual.ts`](src/subtitle-visual.ts) | Shared visual-target validation, selection and ASS mapping |
| [`src/subtitle-layout.ts`](src/subtitle-layout.ts) | Real libass glyph probes and delivery-sized previews |
| [`src/speech-coverage.ts`](src/speech-coverage.ts) | Same-source word-level coverage and evidence-bound listening declarations |
| [`src/encoder.ts`](src/encoder.ts) | The NVENC probe and the CPU fallback with its recorded reason |
| [`src/ending.ts`](src/ending.ts) | Tail-frame extraction with its framemd5 proof, the shipped ending assets, and the ending clip |
| [`src/prepare.ts`](src/prepare.ts) | `prepare`: the shot-sources manifest, the probes, the copied layout, and the master audio graph |
| [`src/render.ts`](src/render.ts) | `render`: the encode pipeline, the concat, the burn-in, the mix, and the render log |
| [`src/verify.ts`](src/verify.ts) | The delivery verdict `render` shares, plus `verify`'s decode probes, black, silence, and subtitle-bound checks |
| [`src/report.ts`](src/report.ts) | Shared base results, empty where no measurement ran, plus optional explicit-profile audio evidence |
| [`src/types.ts`](src/types.ts) | Types only: the timeline, the shot source, the measured facts, and the model-facing result |
| — | No runtime invariant companion is published: the package holds no state between calls and every answer is a function of the files it reads and the processes it starts. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough.

- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-episode-render) — the exact `drama_render` schema and description the model receives.
- [Tools subsystem reference](../../../docs/subsystems/tools.md) — the parameter DSL, the canonical output value, and the pipeline every call enters.
- [drama group map](../README.md) — the sibling packages of the short-drama pipeline.

-----

<a id="model-experience"></a>
## Model Experience

### The render and video-decision tool schemas

#### What the model sees

The request includes `drama_render` and `drama_video`, with parameter and result schemas reproduced in the generated [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-episode-render). For `render` and `verify`, the formatted JSON shows `ok`, `output`, `log_path`, `summary`, `failures` and `not_checked` before detailed measurements. An existing `output` can fail verification, and `summary.failed_checks` includes warnings; use `ok` and `failures` to identify blocking checks. Video-decision results expose labels, reason, current ban state and `review_status: "not_assessed"`; for `list`, top-level `banned` means at least one listed version is banned. Both tools render their result as formatted JSON and register no additional prompt text. The tool description states operation choices, evidence requirements and result limits. Parameter descriptions own their input formats; `project` states the shared path rule once. Fixed FFmpeg recipes and delivery details live in this reference rather than repeating in every model request.

#### Token effect

The render result contains one `clips` row per shot and the checks actually run, including active visual and optional ban checks. `drama_video` adds a fixed schema; its `list` result grows by one row per recorded version, while other methods return only the selected decision. A render of a nine-shot episode returns nine clip rows whatever the encode cost, and a passing delivery leaves `failures` empty and every `fix` an empty string. Explicit audio profiles add `audio_mix`; frame measurements stay in its analysis file instead of expanding the tool result.

#### KV Cache effect

Append-only. The tool registration carries a stable name, description, and schema, so a mounted row keeps the request prefix reusable; only a change to this package's description or schema invalidates it. A call's result is appended as that call's own tool result and rewrites no earlier message.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what this package is and what it is not. They are current constraints, not a task backlog.

- **ffmpeg and ffprobe are external** — the package starts whatever `ffmpegPath` and `ffprobePath` name. Missing `libass`, `minterpolate`, or the `screen` blend mode can fail measurement or encoding; the operation evidence retains the relevant command stderr.
- **Delivery metadata does not expose arbitrary filters** — project-bible geometry, explicit medium and shared subtitle targets are validated and snapshotted; rate control, legacy subtitle outline, watermark, shipped ending hashes and limiter remain fixed. Only binaries, gains, encoder preference and fonts are plugin `Config` fields.
- **Cache and log writes are not transactional** — failed renders can leave intermediate files for the next run to overwrite. Legacy final MP4 publication uses a staged sibling and rename after ban checks; explicit audio profiles publish MP4/music stems without replacement. Failures before publication retain the old delivery.
- **Bans are not a global media filter** — generic FFmpeg tools and arbitrary external transcodes are not intercepted. Prepared copies are checked by their actual SHA256; official rendering associates encoded caches with the currently hashed source. Missing or stale mappings never establish an arbitrary transcode's original version.
- **A required ending is rebuilt on every marked render** — the tail frame is re-extracted and re-proved, and the ending clip is re-encoded, even when the cache holds both. The proof is the point, and a cached ending could predate a re-cut.
- **`prepare` copies, it does not link** — every source video is copied into the project, so a nine-shot episode needs room for the reviewed cuts twice. Hard links would break as soon as the source is rewritten.
- **One episode per call** — `last_shot` bounds a render to the body shots it delivers, but a call never renders several episodes, and no method reads `pipeline_state.json`.
- **Auditions are not automatic mastering or speech separation** — short-window dBFS and LUFS measurements require `audio_preview`; legacy rendering and `verify` do not add them. Source-driven ducking can react to effects and embedded music, and no measurement certifies musical suitability or removes source-internal music.
- **Subtitle bounds are checked, not corrected** — `verify` reports a cue that runs past `body_end`; nothing clamps it, because where a line should end is the subtitle author's decision.
- **Embedded text remains picture content** — explicit overlay decisions do not erase text, make it editable, unify its style or establish continuous OCR coverage. Uncertain decisions produce review advice without blocking the episode.
- **`subtitles` trusts the recognizer's times** — the alignment settles when each line is spoken, and this package checks that it covers every declared line and that its text is the script's, but it cannot judge how accurate the recognizer was. `speech_alignment` stays in `not_checked` for exactly that reason, and producing the alignment is the caller's step.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked documents.

This package is a port of the pipeline's Python renderer (`tweet-drama-background-render/scripts/render_episode.py`). The Python script remains the production path until sessions move over, so both exist during the transition.

The ported behavior differs from the Python in five recorded places: the tail-frame seek is `-0.1` instead of `-0.05` and every extraction is proved against a sequential decode; the encoder probe failure is recorded as a reason instead of being a silent fallback; the ASS line endings are normalized to `\n` instead of following the host platform; the ending frame and clip are rebuilt on every render instead of reused from the cache; and the render log is a new file, while the Python's `exports/render_tasks.json` state file is deliberately not written.

</details>
