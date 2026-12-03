---
kind: upgrade-guide
description: Muse Host transfers require the login identifier captured before confirmation.
---

# Muse Host transfers require the original login

English | [中文](guide.zh.md)

## Change

`MuseAccountService.creditTransfer` requires `MuseCreditTransferRequest.expectedLogin`. A missing or replaced login stops the transfer before it reaches the gateway. Ordinary calls to `creditTransfers(wallet, signal)` keep their two-argument form. The browser and phone continue to use their existing account and chat APIs.

## Migration

1. In the Host plugin, call `await museAccount.loginIdentity()` before requesting any transfer confirmation. Keep the existing authorization and confirmation checks, and pass the returned value as `expectedLogin` in the request to `museAccount.creditTransfer`.
2. Recover a missing receipt with `creditTransfers(wallet, signal, expectedLogin)`, using the same value. In a local fixture, replace the saved login while confirmation is pending and verify that neither the transfer nor its receipt lookup reaches the gateway. See the [Muse account reference](../../../../packages/host/muse-account/README.md).
