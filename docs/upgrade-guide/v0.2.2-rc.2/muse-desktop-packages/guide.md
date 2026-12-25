---
kind: upgrade-guide
description: "Desktop packages omit the retired Bot and card interfaces, and separate cloud Bot builds require an explicit target."
---

# Desktop and cloud Bot package sets

English | [中文](guide.zh.md)

## Change

Desktop previously installed several interfaces that it disabled at startup. Its package set now excludes DS Bot, Deep View, Visualize, the Skill market interface, the optional video workspace and its viewer. Profile upgrades remove the retired built-in selections. Existing plugin files, unrelated plugins, Session logs and saved edits stay in place.

The Desktop Host package also omits the cut editor assets. A standalone Office profile with no assets or explicit editor configuration offers native cut tools only. An explicitly enabled editor or configured directory with missing assets raises `MUSE_CUT_CARD_UNAVAILABLE`.

Muse Desktop creates new Sessions with Muse (`short-drama-v2`) only. The old `short-drama` preset still resolves for saved Sessions. An explicit `MUSE_DEFAULT_PRESET=short-drama` now stops startup. The Desktop Host package set omits the Main Session coordinator, its UI and activity service, the drama asset reconciler, the drama gate and the prompt usage guard. Custom profiles that explicitly mount those plugins must supply their own packages.

## Migration

1. Remove any `MUSE_DEFAULT_PRESET=short-drama` override. Upgrade the complete Desktop release. Start a new Muse conversation and reopen a saved `short-drama` Session. Verify that the native conversation workspace opens, an existing Session can play video, and a saved cut can still be exported. Keep the profile backup and existing Session files.
2. For an independent cloud Bot build, select `--target cloud-bot` in `third_party/plugins/build.mjs` and pass `composition: 'cloud-bot'` to `prepareDevelopmentProject`. The cloud and personal deployment scripts select this composition. Check that its profile includes Deep View, Visualize and DS Bot, with DS Bot last.
3. For an independent Office editor, provide readable, nonempty `shot-card.js` and `shot-card.css` using `cardDirectory` or `MUSE_CUT_CARD_DIR`. Confirm that `muse_cut_card` opens the editor. Set `cardEnabled` to `false` to keep only native cut tools.
