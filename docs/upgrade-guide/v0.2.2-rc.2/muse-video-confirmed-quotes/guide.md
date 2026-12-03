---
kind: upgrade-guide
description: "Hosts sending confirmed video quotes require a gateway that accepts expected_quote_fen; older gateways reject those submissions."
---

# Update the gateway before Hosts that send confirmed video quotes

English | [中文](guide.zh.md)

## Change

Video submissions to `/api/muse/gen/video` now carry `expected_quote_fen`, including zero and an unpriced `null`. Older gateways reject this unknown field. Matching gateways refuse a changed price before creating a job or holding funds, while an already accepted request returns its original receipt before pricing is checked.

Saved requests missing the field gain their original `estimate_fen` before read-back; their request ID and generation inputs stay the same. A missing or invalid original estimate leaves the saved file for inspection without submitting. Image fallback pricing is unaffected.

## Migration

1. Update the gateway first. Confirm that it accepts `expected_quote_fen`, excludes it from current and legacy request identities, and looks up an accepted request before checking its price.
2. Validate with a supplier stub: change a quote after confirmation and submit the original amount. Expect `409 quote_changed`, no new job and no held funds. Retry an already accepted request after changing the price and verify the original job ID with no second submission.
3. Update the Muse Host or desktop client. Verify that new submissions and old-request read-back preserve the confirmed number, zero or null. Quote requests must omit the field.
4. Inspect saved files with missing or invalid `estimate_fen` and check the original gateway request before starting another attempt. Do not remove the price field to bypass an older gateway's rejection; the Host has no silent downgrade for this incompatibility.
