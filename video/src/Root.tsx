import { Composition, staticFile } from "remotion";

import { Demo, FPS, planScenes, type DemoProps, type Manifest, type Beat } from "./Demo";

export function Root() {
  return (
    <Composition
      id="Demo"
      component={Demo}
      width={1920}
      height={1080}
      fps={FPS}
      durationInFrames={FPS * 10}
      defaultProps={{ manifest: [], timeline: [], scenes: [] } as DemoProps}
      // Scene lengths follow the narration (Polly) and the recorded beats, so they're read
      // from public/ at render time.
      calculateMetadata={async () => {
        const manifest = (await (
          await fetch(staticFile("narration/manifest.json"))
        ).json()) as Manifest;
        const timeline = (await (await fetch(staticFile("clips/timeline.json"))).json()) as Beat[];
        const scenes = planScenes(manifest, timeline);
        const seconds = scenes.reduce((sum, scene) => sum + scene.seconds, 0);
        return {
          durationInFrames: Math.ceil(seconds * FPS),
          props: { manifest, timeline, scenes },
        };
      }}
    />
  );
}
