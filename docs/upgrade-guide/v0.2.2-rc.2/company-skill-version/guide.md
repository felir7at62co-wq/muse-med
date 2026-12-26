---
kind: upgrade-guide
description: Desktop enables company skill discovery by default and requires a verified knowledge route for versioned reads.
---

# Company skill source versions

English | [中文](guide.zh.md)

## Change

Previously, operators enabled company skills explicitly on Desktop. Members can now discover company methods after signing in to Muse. Personal and project skills keep precedence over company methods, which now outrank bundled defaults. An unset environment variable allows catalog requests.

Desktop previously allowed an unversioned console read when the MCP route was missing. The native desktop provider now requires the route marker, a consistent `docsSha256`, and integrity fields on every body and attachment part. An incompatible endpoint leaves company methods unavailable. The first successful load binds the task to one release. A fork retains it. A new Session needs an authorized source to resume it.

An attachment only carries forward while an active, authorized method still references that page and digest. Old history remains visible. If the link cannot be verified, the Agent leaves the attachment out of its next request.

## Migration

1. Upgrade the [console](../../../../services/muse-console/README.md) and the gateway before Desktop. Reload the gateway's knowledge contribution and desktop dispatcher together. Keep `MUSE_CONSOLE_SKILL_RELEASES`, the private knowledge socket and `MUSE_MCP_DOOR=on` configured. Retain releases in use. Check the desktop route marker, the private `/v1/member` reply, and `bodyChars`, `bodySha256` and `segmentSha256` on reads.
2. Sign in as a member. In a new Session load a method with `skill` and read a reference with `muse_kb`. Verify the body against `bodySha256`. Fork after loading and check that the same release serves the reference. Revoke access in a test account and check that a warm catalog no longer lists the method.
3. After reopening a task, if an older attachment lacks a verified link, read the active method again before requesting the attachment. Verify that ending the last method that uses the attachment removes it from later requests.
4. To disable automatic discovery, set `MUSE_COMPANY_KNOWLEDGE_SKILLS=0` before launch. Existing Session history remains intact. Other profiles can continue using `knowledgeSkills: {}` for the native console reader.
