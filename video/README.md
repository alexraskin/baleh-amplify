# Demo video

The product video, built as code: Playwright records the app, Amazon Polly narrates,
Remotion edits.

```sh
cd video && npm ci && cd ..
mise run video:seed                 # demo room on production; prints its id
mise run video:record <roomId>      # clips/romina.mp4, clips/alex.mp4, clips/timeline.json
mise run video:narrate              # public/narration/*.mp3 from script.json
mise run video:render               # out/baleh-demo.mp4
mise run video:readme               # .github/assets/demo.mp4 + demo.jpg (README)
```

- **Cast:** demo accounts on production (`.secrets/cast.json`, gitignored). Create them with
  `aws amplifygen3 backend user create --app baleh --env production …`.
- **Script:** edit `script.json`; scene lengths follow the narration automatically.
- **Preview while editing:** `npx remotion studio src/index.ts` (with `CHROMIUM` set).
