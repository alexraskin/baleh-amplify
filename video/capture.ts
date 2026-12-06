// Frame-accurate, full-resolution page recording through Chrome's screencast, which (unlike
// Playwright's recorder) keeps the device pixel ratio. Frames arrive only when the page
// changes; each is held until the next, then ffmpeg turns them into constant-rate H.264.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

import type { Page } from "playwright-core";

export interface Capture {
  /** Seconds since the first frame, on the same clock as Date.now(). */
  now(): number;
  stop(output: string): Promise<void>;
}

export async function capture(page: Page, dir: string, size: { width: number; height: number }) {
  mkdirSync(dir, { recursive: true });
  const session = await page.context().newCDPSession(page);
  const frames: { file: string; at: number }[] = [];
  let first: number | undefined;

  session.on("Page.screencastFrame", (frame) => {
    const at = frame.metadata.timestamp ?? Date.now() / 1000;
    first ??= at;
    const file = `${dir}/${String(frames.length).padStart(6, "0")}.jpg`;
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    frames.push({ file, at });
    void session.send("Page.screencastFrameAck", { sessionId: frame.sessionId });
  });
  await session.send("Page.startScreencast", {
    format: "jpeg",
    quality: 95,
    maxWidth: size.width,
    maxHeight: size.height,
    everyNthFrame: 1,
  });

  return {
    now: () => Date.now() / 1000 - (first ?? Date.now() / 1000),
    async stop(output: string) {
      await session.send("Page.stopScreencast");
      // Hold the last frame a moment so the clip doesn't end on a cut.
      const end = Date.now() / 1000;
      const lines = ["ffconcat version 1.0"];
      frames.forEach((frame, i) => {
        const next = frames[i + 1]?.at ?? end;
        lines.push(
          `file '${frame.file.split("/").pop()}'`,
          `duration ${Math.max(0.001, next - frame.at).toFixed(4)}`,
        );
      });
      lines.push(`file '${frames.at(-1)!.file.split("/").pop()}'`);
      writeFileSync(`${dir}/frames.ffconcat`, lines.join("\n"));
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        `${dir}/frames.ffconcat`,
        "-vf",
        `fps=30,scale=${size.width}:${size.height}:force_original_aspect_ratio=decrease,pad=${size.width}:${size.height}:(ow-iw)/2:(oh-ih)/2:white`,
        "-c:v",
        "libx264",
        "-preset",
        "slow",
        "-crf",
        "16",
        "-pix_fmt",
        "yuv420p",
        output,
      ]);
    },
  } satisfies Capture;
}
