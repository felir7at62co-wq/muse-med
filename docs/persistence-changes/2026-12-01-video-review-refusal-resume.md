---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-01-video-review-refusal-resume

English | [中文](2026-12-01-video-review-refusal-resume.zh.md)

## Summary

Record the exact source frame image occurrences omitted after a provider refuses a review request, and optionally retain the refusal request sequence with the frame.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-video-review-refusal-resume
baseline: false
changes:
  - root: "event:video-review/refused-images"
    previous: null
    after: "f6a966a09f645e4dbe255597ffe4131abb46a80ee6853181cfeb19ebc292aa24"
    decision: same-version
  - root: "event:video/review"
    previous: "2026-11-22-video-character-observations"
    after: "118ded7e4483464445b0ba68aee96fe9f1091e8c13b8c18d480d95e90bd1f763"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing review records omit the optional sequence and reconstruct unchanged. A current reader uses the registered refused-image message projection to replay the exact omission. Earlier readers safely refuse a Session that contains this unknown required projection rather than presenting withheld images again. The header version remains unchanged.

<a id="verification"></a>
## Verification

The registered video-review tool and native AgentLoop were exercised with an injected provider refusal, including the terminal stop and thrown adapter paths, with and without optional generic image offload. An unrelated image or absent retained occurrence cannot authorize a continuation; unrelated samples continue when the complete refused input is accounted for.

<a id="dev-note"></a>
## Dev Note

None.
