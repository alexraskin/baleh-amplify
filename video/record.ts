// Records the live part of the demo on production: Maryam (Persian) and Alex (English) chatting
// in the seeded room, each in their own phone-sized browser. Writes clips/<person>.mp4 at full
// device resolution plus clips/timeline.json: when each beat happened, in seconds from the
// clip's start, so the edit can zoom and caption on cue.
//
//   CHROMIUM=…/bin/chromium EMOJI_FONTS=…/share/fonts DEJAVU_FONTS=…/share/fonts \
//     node record.ts <roomId>
// (mise run video:record sets these from the Nix store.)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { chromium, type BrowserContext, type Page } from "playwright-core";

import { capture, type Capture } from "./capture.ts";
import { person, SITE, sleep, type Person } from "./lib.ts";

const roomId = process.argv[2];
if (!roomId) throw new Error("usage: node record.ts <roomId>");
const executablePath = process.env.CHROMIUM;
if (!executablePath) throw new Error("Set CHROMIUM to a chromium binary");

const viewport = { width: 430, height: 900 };
const scale = 2;
const size = { width: viewport.width * scale, height: viewport.height * scale };

rmSync("clips", { recursive: true, force: true });
mkdirSync("clips", { recursive: true });

// The Nix Chromium has no emoji font: hand it one through fontconfig.
writeFileSync(
  "clips/fonts.conf",
  readFileSync("fonts.conf", "utf8")
    .replace("EMOJI_DIR", process.env.EMOJI_FONTS ?? "")
    .replace("DEJAVU_DIR", process.env.DEJAVU_FONTS ?? ""),
);
const browser = await chromium.launch({
  executablePath,
  headless: true,
  env: { ...process.env, FONTCONFIG_FILE: `${process.cwd()}/clips/fonts.conf` },
});

/** Signs in through the real login page, unrecorded, and returns the session. */
async function signIn(p: Person) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto(`${SITE}/login`);
  await page.fill('input[name="email"]', p.email);
  await page.fill('input[name="password"]', p.password);
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/rooms/, { timeout: 30_000 });
  const state = await context.storageState();
  await context.close();
  return state;
}

interface Actor {
  person: Person;
  context: BrowserContext;
  page: Page;
  recording: Capture;
}

async function open(id: string): Promise<Actor> {
  const p = person(id);
  const storageState = await signIn(p);
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: scale,
    storageState,
    colorScheme: "light",
  });
  const page = await context.newPage();
  await page.goto(`${SITE}/rooms/${roomId}`);
  await page.waitForSelector("#composer");
  await sleep(1500); // fonts and history settle before the first frame
  const recording = await capture(page, `clips/frames-${id}`, size);
  return { person: p, context, page, recording };
}

const timeline: { actor: string; beat: string; at: number }[] = [];
function mark(actor: Actor, beat: string) {
  timeline.push({ actor: actor.person.id, beat, at: actor.recording.now() });
  console.log(`${actor.person.id.padEnd(7)} ${beat}`);
}

/** Types like a person: a little uneven, never instant. */
async function type(actor: Actor, text: string) {
  const box = actor.page.locator("#composer");
  await box.click();
  for (const char of text) {
    await box.pressSequentially(char);
    await sleep(55 + Math.random() * 70);
  }
}

async function send(actor: Actor, text: string) {
  await type(actor, text);
  await sleep(400);
  mark(actor, `send:${text}`);
  await actor.page.locator('form button[type="submit"]').last().click();
}

/** Waits until this actor's screen shows `text` (a translation or an original). */
async function sees(actor: Actor, text: string, beat: string) {
  await actor.page.getByText(text, { exact: false }).last().waitFor({ timeout: 30_000 });
  mark(actor, beat);
}

const maryam = await open("maryam");
const alex = await open("alex");
await sleep(2500);
mark(maryam, "ready");
mark(alex, "ready");

// Beat 1: Maryam asks in Persian; Alex reads it in English.
await send(maryam, "کسی ساندویچ اضافه داره؟ من فقط میوه میارم 🍎");
await sees(alex, "sandwich", "translated:maryam-1");
await sleep(2500);

// Beat 2: Alex answers in English; Maryam reads it in Persian.
await send(alex, "I'll bring extra sandwiches for everyone! 🥪");
await sees(maryam, "ساندویچ", "translated:alex-1");
await sleep(2500);

// Beat 3: Maryam thanks him.
await send(maryam, "عالیه، ممنون الکس! 🙏");
await sees(alex, "thank", "translated:maryam-2");
await sleep(3000);

mark(maryam, "end");
mark(alex, "end");

for (const actor of [maryam, alex]) {
  await actor.recording.stop(`clips/${actor.person.id}.mp4`);
  await actor.context.close();
  rmSync(`clips/frames-${actor.person.id}`, { recursive: true, force: true });
}
await browser.close();
writeFileSync("clips/timeline.json", JSON.stringify(timeline, null, 2));
console.log("done: clips/maryam.mp4, clips/alex.mp4, clips/timeline.json");
