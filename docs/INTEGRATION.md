# Editframe integration

An export can start from a saved sequence or an excerpt selected in Studio. The client supplies the saved revision and approved source media. Editframe renders the requested outputs and returns job status and playable downloads. The client decides when to publish the files.

## Revision and media handoff

Generated scores and clips enter the same asset store as uploaded media. The project records the mix in/out points, each scene’s timeline bounds and source offset, timed text, and styling. The browser samples video frames for the timeline filmstrip. **Source in** selects the starting frame from the source footage. The scene bounds determine when the clip appears in the cut and for how long.

`buildComposition` maps the selected range and each clip’s source trim to export time. Preview and export use the same composition logic and resolve the media referenced by the selected revision. In The Last Greenhouse, the composition combines a 2–28 second score excerpt, four moving clips, and timed opening text into a 26-second portrait MP4.

## Editing and review

Editors can request clips while someone else cuts the shared timeline. A clip becomes part of the cut when an editor assigns it to a scene. Browsers send updates by POST and receive changes and presence over server-sent events (SSE). Concurrent edits to different fields merge into one revision. The server persists accepted changes, and each editor can undo their own changes. The assistant proposes edits for an editor to review and checks that the proposal still applies when they confirm it.

Editors can seek and play independently while working. When the host starts **Watch Together**, the room distributes temporary playback state over the same room connection. Participants follow the host’s play, pause, and seek controls. The export uses the cut and its media. Playback state expires with the review session.

## Hosted render path

1. Choose **Editframe Cloud** and select portrait, square, or landscape. Each requested output gets a saved job before submission.
2. The worker stages referenced media through the Editframe Files API, then submits the resulting composition to the Renders API. The durable queue uses a stable submission identity during recovery.
3. The queue shows the Editframe render ID and state. Play or download a completed rendition. Waiting jobs can be canceled and confirmed failures can be retried.

The recording uses **This browser**, which renders the composition through Editframe. Tests exercise the hosted queue with local fixtures. A live hosted rehearsal needs an organization key with Files and Renders access. A production deployment also needs authenticated project access, media authorization, tenant-specific credentials and quotas, monitored workers, and a publishing callback or API integration.

## Source map

| Entry point                                                                                       | Role                                                                  |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [`src/router.mjs`](../src/router.mjs) and [`server/editframe-auth.mjs`](../server/editframe-auth.mjs) | Project/workspace URL routing, UI deep links, and sign-in return paths |
| [`src/scratch-view.mjs`](../src/scratch-view.mjs) and [`src/advanced-view.mjs`](../src/advanced-view.mjs) | Score and opening video generation, clip generation in Studio         |
| [`src/video-media.mjs`](../src/video-media.mjs) and [`src/view.mjs`](../src/view.mjs)             | Video duration, filmstrip thumbnails, and scene trim controls         |
| [`src/assistant-edits.mjs`](../src/assistant-edits.mjs)                                           | Validates and applies assistant edit proposals                        |
| [`src/collaboration.mjs`](../src/collaboration.mjs) and [`server/rooms.mjs`](../server/rooms.mjs) | Shared edit and review transport, presence, and revision persistence  |
| [`src/room-document.mjs`](../src/room-document.mjs)                                               | Maps editable project fields into the shared document                 |
| [`src/composition.mjs`](../src/composition.mjs) and [`src/preview.mjs`](../src/preview.mjs)       | Shared composition, preview, and browser rendering                    |
| [`server/api.mjs`](../server/api.mjs) and [`server/cloud.mjs`](../server/cloud.mjs)               | Media routes, durable rendering jobs, and Editframe Files and Renders |
