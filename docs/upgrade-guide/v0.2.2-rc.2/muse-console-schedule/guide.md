---
kind: upgrade-guide
description: "Muse console upgrades the production schedule SQLite file to version 2 to store script versions, project links and delivery status."
---

# Muse production schedule database

English | [中文](guide.zh.md)

## Change

The Muse console upgrades its production schedule SQLite file from version 1 to version 2. Existing tasks keep their IDs and revisions. They start without a linked script version, a linked project or a delivery mark. A console that requires version 1 refuses a version 2 file.

## Migration

1. Stop the console and back up the SQLite file configured by `MUSE_CONSOLE_TASKS_DB`. Leave the original file in place for the upgraded console.
2. Start the upgraded console and open `/console/tasks`. Confirm that existing tasks are present. In a test schedule, create a task from a published script version, link it to an accessible Jingliu project, and mark delivery in the project's detail. Confirm that the task table displays the delivery mark.
3. To run a version 1 console again, point `MUSE_CONSOLE_TASKS_DB` at a copy of the pre-upgrade backup. Keep the version 2 file for later use.
