# Music Video Studio

A collaborative studio for making music videos. Generate or import a score and footage, cut scenes together, review the edit, and render it with Editframe.

[Presenter walkthrough](docs/WALKTHROUGH.md) · [Technical integration](docs/INTEGRATION.md)

## Watch the walkthrough

[![Four moving shots from The Last Greenhouse showing the approach, interior, bloom, and sunrise](docs/media/walkthrough-poster.jpg)](docs/media/last-greenhouse-walkthrough.mp4?raw=true)

[Watch or download the narrated walkthrough](docs/media/last-greenhouse-walkthrough.mp4?raw=true) · [English captions](docs/media/walkthrough.vtt) · [Narration script](docs/WALKTHROUGH.md#narration) · [Download the 26-second music video](docs/media/last-greenhouse.mp4?raw=true)

Dana starts **The Last Greenhouse** with an original score and a moving opening shot. Lee joins in another browser. They generate the greenhouse interior, a close-up of a bloom, and a wide sunrise reveal while they work on the same timeline. They trim two cuts and choose where the bloom clip begins. After using chat to adjust the opening title, they review the cut in **Watch Together**, and Dana renders the 26-second portrait MP4.

The recording uses live score and video generation, a live editing room, and Editframe rendering in the browser. Generating the media takes longer than shown in the recording. Hosted rendering is available with an Editframe API key.

## Architecture

[![Architecture diagram showing generated and imported footage, the shared filmstrip timeline and review, and Editframe rendering in the browser or cloud](docs/media/studio-architecture.png)](docs/media/studio-architecture.svg)

The editing room saves scene boundaries, source trims, and titles, and coordinates playback during a review. Editframe builds the preview and each export from the same project data. A hosted render receives the selected revision and the media it references.

## Run the demo

Use Node.js 22.12+ and a current desktop browser with WebCodecs support.

```sh
npm ci
npm start
```

Open <http://127.0.0.1:4340>. Choose **Library → The Last Greenhouse** to edit the complete four-clip project with its original score. The sample works without generation credentials. **Create → Use a track** starts from bundled original media and works without keys. Choose **Create → From scratch** for live generation. Use **Share → Create editing room** to open the same cut in a second browser session, **Watch Together** to review it, and **Export → This browser** to render and download an MP4.

For live generation and hosted rendering, copy [`.env.example`](.env.example) to a local `.env`, fill in the credentials for the features you want to enable, and restart. `CREATIVE_API_KEY` enables score, video, and image generation plus chat editing. To enable hosted rendering, copy the key from the demo organization’s **API Keys** page in Editframe into `EDITFRAME_API_KEY`.

The studio binds to loopback by default and uses the ignored `.data/` directory. An editing link grants room access. Keep the demo on a trusted host or private tunnel and use one server per data directory.

## Check the code

```sh
npm test
```

The suite covers timeline and caption timing, media import, concurrent editing and persistence, review state, and hosted queue recovery. Tests for external calls use local fixtures. The [technical integration guide](docs/INTEGRATION.md) maps the main entry points.
