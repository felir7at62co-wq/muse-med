- region "Conversation videos":
  - heading "Conversation videos" [level=2]
  - button "Collapse video card"
  - combobox "Choose episode":
    - option "All episodes"
    - option "Episode 31"
    - option "Episode 33"
    - option "Episode 46" [selected]
    - option "Unassigned"
  - button "Video selection": Video package 3
  - text: Episode 46 · Shot 12 · {{clock}}–{{clock}}
  - button "Play"
  - slider "Playback position": "1"
  - group: Visual segment timeline
  - group "Authored shots":
    - button "Shot 10" [disabled]
    - button "Shot 11" [disabled]
    - button "Shot 12" [pressed]
  - text: Disabled shots have no observed timing; cut order does not determine shot numbers.
  - button "Whole video"
  - button "Add selected segment": Add to chat
  - button "Review selected videos"

## Current shot in chat

- text: Previewing Episode 46 · Shot 12 · {{clock}}–{{clock}}

## Returned revision

- strong: New version received
- text: Episode 46 · Shot 12 · V2
- button "Compare with original"
- region "Video director":
  - heading "Video director" [level=2]
  - combobox "Video selection":
    - option "Video package 3 · three-shots.mp4"
    - option "portrait.mp4"
    - option "landscape.mp4"
    - option "production-first.mp4"
    - option "production-second.mp4"
    - option "synthetic-jubian-three-shots.mp4"
    - option "Video package 3 · shot-12-revised.mp4" [selected]
  - button "Play"
  - slider "Playback position": "0"
  - group: Select a segment
  - group "Authored shots":
    - button "Shot 10" [disabled]
    - button "Shot 11" [disabled]
    - button "Shot 12"
  - text: Disabled shots have no observed timing; cut order does not determine shot numbers.
  - button "Add current video to chat": Add to chat
  - button "Review selected videos"

## Same-shot comparison

- region "Shot versions":
  - button "Original V1"
  - button "New V2" [pressed]
  - text: Shot versions
