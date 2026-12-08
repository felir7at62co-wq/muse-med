---
description: "Read short drama creator center rankings and IP records."
kind: "package-bundle"
---

# muse-shortdramas

English | [中文](README.zh.md)

This candidate plugin reads creator-center work rankings, topic rankings, recommended comic IPs, IP details and the configured account's IP records. It only uses fixed read endpoints. IP selection, applications, collection and publishing are not exposed to the Agent.

The operator configures `cookieFile` as an absolute path to a private file containing the site's Cookie header. The file must belong to the runtime user, have no group or other permissions, and have no symlink in its path. The tool accepts no credentials as arguments. An expired or unauthorized session returns an error. The configured login determines the source account and its accessible records. Account IP records default to disabled; an operator may set `allowAccountRecords: true` in a single-user environment or after user-specific authorization is implemented. A shared server deployment requires user-specific authorization and credential isolation before activation.

For local setup, run `node scripts/setup-cookie.mjs /absolute/private/directory/cookie` and use its one-use loopback form. The file is created with mode 0600 and an existing file is never overwritten.

Configure the plugin in the target profile:

```yaml
- id: muse-shortdramas
  config:
    cookieFile: /absolute/private/path/shortdramas-cookie
    allowAccountRecords: false
```

Work rankings cover the first source response of up to 100 works. Topic and IP lists preserve the source page and total. IP selection, ongoing adaptation and publication are separate source counts. A testing count is unknown when the source does not supply it. Existing account status codes remain source codes.

This is an uninstalled candidate. Fixture tests and a local authenticated read through the registered tool passed on 2026-12-08. Packaged profile loading, user-specific server authorization and production use still need validation.
