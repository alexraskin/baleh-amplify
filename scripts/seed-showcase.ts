// Seeds the sample conversation the showcase account reads and every visitor demo copies
// (server/demo.ts). Voice lines are recorded with Amazon Polly (your AWS credentials), then
// everything is posted to POST /api/internal/demo/seed with the environment's sweep secret.
//
//   mise run demo:seed                     production (URL and secret from Terraform outputs)
//   mise run demo:seed -- local            the local stack; SWEEP_SECRET from .env.local
//   mise run demo:seed -- preview --url https://<preview host>
//   … --reset      replace an existing sample      … --no-voice   skip Polly, voice lines as text
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

import {
  PollyClient,
  SynthesizeSpeechCommand,
  type LanguageCode as PollyLanguage,
  type VoiceId,
} from "@aws-sdk/client-polly";

import { demoConversation, demoPersonas } from "../shared/demo.ts";
import type { LanguageCode } from "../shared/languages.ts";
import { VOICE_SAMPLE_RATE } from "../shared/voice.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string" },
    reset: { type: "boolean", default: false },
    "no-voice": { type: "boolean", default: false },
  },
});
const target = positionals[0] ?? "production";
if (!["production", "preview", "local"].includes(target)) {
  throw new Error(`Unknown environment "${target}": use production, preview or local.`);
}

function terraformOutput(name: string): unknown {
  const raw = execFileSync(
    "terraform",
    ["-chdir=infrastructure/terraform", "output", "-json", name],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  return JSON.parse(raw);
}

let url = values.url;
let secret = process.env.SWEEP_SECRET;
if (target === "local") {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  secret = process.env.SWEEP_SECRET;
  url ??= "http://localhost:8787";
  if (!secret) throw new Error("Set SWEEP_SECRET in .env.local (and restart mise run dev).");
} else {
  secret ??= (terraformOutput("sweep_secrets") as Record<string, string>)[target];
  if (target === "production") url ??= terraformOutput("app_url") as string;
  if (!url) throw new Error(`Pass --url for ${target}.`);
}

/** Polly voices per language; Persian has none, so its lines stay text. */
const pollyVoices: Partial<Record<LanguageCode, { voice: VoiceId; language?: PollyLanguage }>> = {
  en: { voice: "Joanna" },
  es: { voice: "Lucia" },
  de: { voice: "Vicki" },
  ar: { voice: "Hala", language: "ar-AE" },
  tr: { voice: "Burcu" },
};

/** Wraps Polly's raw PCM (16 kHz, mono, signed 16-bit little-endian) as the WAV the API takes. */
function wav(pcm: Uint8Array) {
  const bytes = Buffer.alloc(44 + pcm.length);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(VOICE_SAMPLE_RATE, 24);
  bytes.writeUInt32LE(VOICE_SAMPLE_RATE * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(pcm.length, 40);
  bytes.set(pcm, 44);
  return bytes;
}

const voices: Record<string, string> = {};
if (!values["no-voice"]) {
  const polly = new PollyClient({ region: process.env.AWS_REGION ?? "us-east-1" });
  for (const [index, line] of demoConversation.entries()) {
    if (!line.voice) continue;
    const language =
      line.from === "you" ? "en" : demoPersonas.find((p) => p.slug === line.from)!.language;
    const voice = pollyVoices[language];
    if (!voice) continue;
    const { AudioStream } = await polly.send(
      new SynthesizeSpeechCommand({
        Engine: "neural",
        OutputFormat: "pcm",
        SampleRate: String(VOICE_SAMPLE_RATE),
        Text: line.text,
        VoiceId: voice.voice,
        LanguageCode: voice.language,
      }),
    );
    const pcm = await AudioStream!.transformToByteArray();
    // An odd byte count isn't whole samples; drop the stray byte.
    voices[index] = wav(pcm.subarray(0, pcm.length - (pcm.length % 2))).toString("base64");
    console.log(`Recorded line ${index} (${language}, ${voice.voice})`);
  }
}

const response = await fetch(new URL("/api/internal/demo/seed", url), {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Sweep-Secret": secret ?? "" },
  body: JSON.stringify({ voices, reset: values.reset }),
});
const body = await response.text();
if (!response.ok) {
  console.error(`Seed failed: ${response.status} ${body}`);
  process.exit(1);
}
console.log(`Seeded ${target}: ${body}`);
