// Auditions spellings of a word with the narration voice, to pick one for script.json's
// `pronounce` map. Each candidate is read in a real line, saved to out/say/, and all of them are
// joined (with a pause between) into out/say/all.mp3 so they can be compared in one listen.
//
//   node say.ts                          # the default candidates below
//   node say.ts "Ba-LEH" "ipa:bæˈle"     # your own; "ipa:" tries an SSML <phoneme> tag
//   SAY_LINE="{}. Chat with anyone." node say.ts "balé" "Ba-LEH"
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";

const WORD = "Baleh";
// The line each candidate is read in; {} is the candidate. Override with SAY_LINE.
const LINE = process.env.SAY_LINE ?? "{}. Chat with anyone, in any language.";
const DEFAULTS = [
  "Baleh",
  "Bah-leh",
  "Ba-LEH",
  "Buh-LEH",
  "bah-LEH",
  "Balé",
  "Bah lay",
  "Buh-lay",
  "ipa:bæˈle",
  "ipa:bɒˈle",
];

const { voice } = JSON.parse(readFileSync("script.json", "utf8")) as { voice: string };
const candidates = process.argv.length > 2 ? process.argv.slice(2) : DEFAULTS;
const polly = new PollyClient({ region: "us-east-1", credentials: fromNodeProviderChain() });

rmSync("out/say", { recursive: true, force: true });
mkdirSync("out/say", { recursive: true });

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const made: string[] = [];
for (const [i, candidate] of candidates.entries()) {
  const ipa = candidate.startsWith("ipa:") ? candidate.slice(4) : undefined;
  const [before, after] = LINE.split("{}") as [string, string];
  const request = ipa
    ? {
        TextType: "ssml" as const,
        Text: `<speak>${escapeXml(before)}<phoneme alphabet="ipa" ph="${escapeXml(ipa)}">${WORD}</phoneme>${escapeXml(after)}</speak>`,
      }
    : { Text: LINE.replace("{}", candidate) };
  const file = `out/say/${String(i + 1).padStart(2, "0")}.mp3`;
  try {
    const { AudioStream } = await polly.send(
      new SynthesizeSpeechCommand({
        Engine: "generative",
        VoiceId: voice,
        OutputFormat: "mp3",
        SampleRate: "24000",
        ...request,
      }),
    );
    writeFileSync(file, await AudioStream!.transformToByteArray());
    made.push(file);
    console.log(`${String(i + 1).padStart(2)}  ${candidate}`);
  } catch (error) {
    console.log(
      `${String(i + 1).padStart(2)}  ${candidate}  (skipped: ${(error as Error).message})`,
    );
  }
}

// One file to listen to: each take, then a second of silence.
const inputs = made.flatMap((f) => ["-i", f]);
const chain = made.map((_, i) => `[${i}:a]apad=pad_dur=1[a${i}]`).join(";");
const joined = made.map((_, i) => `[a${i}]`).join("");
execFileSync("ffmpeg", [
  "-v",
  "error",
  "-y",
  ...inputs,
  "-filter_complex",
  `${chain};${joined}concat=n=${made.length}:v=0:a=1[out]`,
  "-map",
  "[out]",
  "out/say/all.mp3",
]);
console.log(`\nout/say/all.mp3 plays them in order; out/say/NN.mp3 one at a time.`);
