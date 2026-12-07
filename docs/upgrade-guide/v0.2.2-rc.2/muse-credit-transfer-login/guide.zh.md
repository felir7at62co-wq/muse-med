---
kind: upgrade-guide
description: Muse Host 转账需要确认前取得的登录标识。
---

# Muse Host 转账需要原登录标识

[English](guide.md) | 中文

## 变更

`MuseAccountService.creditTransfer` 要求 `MuseCreditTransferRequest.expectedLogin`。登录标识缺失或保存的登录已更换时，转账会在请求发往网关前停止。普通的 `creditTransfers(wallet, signal)` 查询仍可使用两个参数。浏览器和手机继续使用现有的账号与聊天接口。

## 迁移

1. 在 Host 插件里发起任何转账确认前调用 `await museAccount.loginIdentity()`。保留原有的权限与确认检查，并将返回值作为 `expectedLogin` 传入 `museAccount.creditTransfer` 的请求对象。
2. 回执丢失时，使用同一个值调用 `creditTransfers(wallet, signal, expectedLogin)`。在本地夹具中等待确认时更换已保存的登录，验证转账和回执查询都没有到达网关。参见 [Muse 账号参考](../../../../packages/host/muse-account/README.zh.md)。
