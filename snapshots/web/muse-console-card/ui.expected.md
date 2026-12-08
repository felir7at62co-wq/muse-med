## Projects in the same turn

- region "Projects":
  - heading "Projects" [level=2]
  - link "Open in Console":
    - /url: {{consoleOrigin}}/console/projects
  - button "Refresh"
  - list:
    - listitem: Night-light project

## Editing as a team lead

- region "Task board":
  - heading "Task board" [level=2]
  - link "Open task board":
    - /url: {{consoleOrigin}}/console/tasks
  - button "Refresh"
  - list:
    - listitem: Internal production notes 剧本 Due 2026-12-14
    - listitem:
      - text: Night-light pickup 出片 Due 2026-12-12 Note
      - textbox "Note": Review the approved render
      - text: Due date
      - textbox "Due date": 2026-12-15
      - button "Save"
      - button "Cancel"

## Saved in the console

- region "Task board":
  - heading "Task board" [level=2]
  - link "Open task board":
    - /url: {{consoleOrigin}}/console/tasks
  - button "Refresh"
  - list:
    - listitem: Internal production notes 剧本 Due 2026-12-14
    - listitem:
      - text: Night-light pickup
      - button "Edit"
      - text: 出片 Due 2026-12-15
      - paragraph: Review the approved render
  - status: Saved to Muse Console.

## A concurrent edit

- region "Task board":
  - heading "Task board" [level=2]
  - link "Open task board":
    - /url: {{consoleOrigin}}/console/tasks
  - button "Refresh"
  - list:
    - listitem: Internal production notes 剧本 Due 2026-12-14
    - listitem:
      - text: Night-light pickup
      - button "Edit"
      - text: 出片 Due 2026-12-15
      - paragraph: The console changed this note
  - status: This task changed. Review the latest version before editing again.

## Signed out from another client

- region "Task board":
  - heading "Task board" [level=2]
  - button "Refresh"
  - status: Confirm your sign-in in Muse Settings, then refresh the card.

## A member reopening the same conversation

- region "Task board":
  - heading "Task board" [level=2]
  - link "Open task board":
    - /url: {{consoleOrigin}}/console/tasks
  - button "Refresh"
  - list:
    - listitem:
      - text: Night-light pickup 出片 Due 2026-12-15
      - paragraph: The console changed this note
