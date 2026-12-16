---
kind: upgrade-guide
description: "MCP generation reads return 401 when their connection ends during the call."
---

# Handle authorization ending during MCP reads

English | [中文](guide.zh.md)

## Change

An in-flight `gen.read` call to `POST /api/muse/mcp` previously could return a result or request output links after its connection ended. The gateway now checks the original credential, account, connection, and scope before `gen_job` requests signed links and before returning a generation read. If access has ended, it returns 401 `unauthorized` without the result. A signing operation already started may finish, but its result is withheld. Links already delivered retain their existing storage rules.

## Migration

1. On HTTP 401 and its `WWW-Authenticate` challenge, renew a still-valid refresh credential under the existing rules. If the connection is revoked or renewal fails, reconnect with the person's approval. Repeat `gen.read` only with a valid credential; do not reuse a result from the refused call.
2. Verify that disconnecting the connection while `gen_job` is reading the job prevents subsequent link signing and returns 401, while an authorized call still returns its result. State-changing tools retain their separate `operation_outcome_unknown` handling.
