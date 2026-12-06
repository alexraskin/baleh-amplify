// Turns script.json into narration with Amazon Polly (generative voice): one MP3 per line,
// so every caption knows exactly when it starts and ends. Writes public/narration/*.mp3 and
// public/narration/manifest.json (durations), which the Remotion composition reads.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";

const script = JSON.parse(readFileSync("script.json", "utf8")) as {
  voice: string;
  /** Spoken respellings: captions show the word, Polly hears the respelling. */
  pronounce: Record<string, string>;
  scenes: { id: string; lines: string[] }[];
};
const spoken = (text: string) =>
  Object.entries(script.pronounce).reduce(
    (out, [word, sayAs]) => out.replaceAll(new RegExp(`\\b${word}\\b`, "g"), sayAs),
    text,
  );
const polly = new PollyClient({ region: "us-east-1", credentials: fromNodeProviderChain() });
mkdirSync("public/narration", { recursive: true });

const manifest: { id: string; lines: { text: string; file: string; seconds: number }[] }[] = [];
for (const scene of script.scenes) {
  const lines = [];
  for (const [i, text] of scene.lines.entries()) {
    const file = `narration/${scene.id}-${i}.mp3`;
    const { AudioStream } = await polly.send(
      new SynthesizeSpeechCommand({
        Engine: "generative",
        VoiceId: script.voice,
        OutputFormat: "mp3",
        SampleRate: "24000",
        Text: spoken(text),
      }),
    );
    writeFileSync(`public/${file}`, await AudioStream!.transformToByteArray());
    const seconds = Number(
      execFileSync("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "csv=p=0",
        `public/${file}`,
      ])
        .toString()
        .trim(),
    );
    lines.push({ text, file, seconds });
    console.log(`${seconds.toFixed(2)}s  ${text}`);
  }
  manifest.push({ id: scene.id, lines });
}
writeFileSync("public/narration/manifest.json", JSON.stringify(manifest, null, 2));
const total = manifest.flatMap((s) => s.lines).reduce((sum, l) => sum + l.seconds, 0);
console.log(`total speech: ${total.toFixed(1)}s`);
