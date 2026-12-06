import { z } from "zod";

export const VOICE_MAX_SECONDS = 60;
export const VOICE_MAX_BYTES = 2 * 1024 * 1024;
export const VOICE_SAMPLE_RATE = 16_000;
export const transcriptionJobSchema = z
  .object({
    type: z.literal("transcribe"),
    messageId: z.string().min(1).max(64),
  })
  .strict();
export type TranscriptionJob = z.infer<typeof transcriptionJobSchema>;

/** Only canonical mono 16-bit PCM WAV is accepted; no metadata or alternate chunks. */
export function voiceDuration(bytes: Uint8Array): number {
  const invalid = () => new Error("Use a valid recording of at most 60 seconds.");
  if (bytes.length <= 44 || bytes.length > VOICE_MAX_BYTES) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const size = bytes.length - 44;
  if (
    tag(0) !== "RIFF" ||
    tag(8) !== "WAVE" ||
    tag(12) !== "fmt " ||
    tag(36) !== "data" ||
    view.getUint32(4, true) !== bytes.length - 8 ||
    view.getUint32(16, true) !== 16 ||
    view.getUint16(20, true) !== 1 ||
    view.getUint16(22, true) !== 1 ||
    view.getUint32(24, true) !== VOICE_SAMPLE_RATE ||
    view.getUint32(28, true) !== VOICE_SAMPLE_RATE * 2 ||
    view.getUint16(32, true) !== 2 ||
    view.getUint16(34, true) !== 16 ||
    view.getUint32(40, true) !== size ||
    size % 2 !== 0 ||
    size > VOICE_SAMPLE_RATE * 2 * VOICE_MAX_SECONDS
  )
    throw invalid();
  return size / (VOICE_SAMPLE_RATE * 2);
}

export function encodeVoice(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, value: string) =>
    [...value].forEach((char, i) => {
      bytes[offset + i] = char.charCodeAt(0);
    });
  tag(0, "RIFF");
  tag(8, "WAVE");
  tag(12, "fmt ");
  tag(36, "data");
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, VOICE_SAMPLE_RATE, true);
  view.setUint32(28, VOICE_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, i) => {
    const sample = Math.max(-1, Math.min(1, value));
    view.setInt16(44 + i * 2, sample * (sample < 0 ? 32768 : 32767), true);
  });
  voiceDuration(bytes);
  return bytes;
}
