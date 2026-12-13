---
kind: upgrade-guide
description: Native company skills require a versioned directory and the selected source version on every body page.
---

# Company skill source versions

English | [中文](guide.zh.md)

## Change

The optional native company skill provider binds every body page, including the first, to the SHA-256 advertised by its selected directory entry. If the method changes after discovery, loading refuses and invalidates the catalog instead of silently substituting another version. Missing, restricted or unavailable sources still supply no body; ordinary personal skills retain their precedence.

The native provider also requires the console to return the same `docsSha256` on every directory page, including single-page and empty results. A changed or missing version discards that entire discovery; no earlier summaries from that round are advertised. Older consoles must be upgraded before enabling this provider.

## Migration

1. Configure approved company Markdown roots and `skillDirectories` on the console. Confirm that `knowledge.list` returns `audience: company`, `skillCatalog: true` and a consistent `docsSha256` for a company skill request.
2. Start the approved Desktop Host with `MUSE_COMPANY_KNOWLEDGE_SKILLS=1`. Other profiles can opt in with `knowledgeSkills: {}` alongside `knowledgeTool` and native skill services.
3. Verify the latest summary in a new Bot Session, then load the method with `skill` and compare its SHA-256 with the selected directory entry. If the console reverts, remove the setting at the next start. Existing Session history remains intact.
