import { Mic, SendHorizontal, Square, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { encodeVoice, VOICE_MAX_SECONDS, VOICE_SAMPLE_RATE } from "@shared/voice.ts";
import { AudioPlayer } from "@/components/ui/audio-player";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/cn";
import { useI18n } from "@/lib/i18n";

type Recording = {
  stream: MediaStream;
  recorder: MediaRecorder;
  context: AudioContext;
  timer: ReturnType<typeof setInterval> | undefined;
};

/** A recording is a temporary input for a text message, never a permanent attachment. */
export function VoiceRecorder({
  hidden,
  onBusy,
  onSend,
}: {
  /** Hides the idle mic button (e.g. while there's text to send). */
  hidden: boolean;
  onBusy: (busy: boolean) => void;
  onSend: (file: File) => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<"idle" | "opening" | "recording" | "converting" | "ready">(
    "idle",
  );
  const [seconds, setSeconds] = useState(0);
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  const active = useRef<Recording | null>(null);
  const audioContext = useRef<AudioContext | null>(null);
  const generation = useRef(0);
  const previewUrl = useRef<string | null>(null);

  const release = useCallback(() => {
    const context = audioContext.current;
    audioContext.current = null;
    if (context && context.state !== "closed") void context.close();
    const recording = active.current;
    active.current = null;
    if (!recording) return;
    clearInterval(recording.timer);
    recording.stream.getTracks().forEach((track) => track.stop());
    if (recording.recorder.state !== "inactive") recording.recorder.stop();
  }, []);

  useEffect(
    () => () => {
      generation.current++;
      release();
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    },
    [release],
  );

  function reset() {
    generation.current++;
    release();
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
    setPreview(null);
    setState("idle");
    onBusy(false);
  }

  function stop() {
    const recording = active.current;
    if (!recording || recording.recorder.state === "inactive") return;
    clearInterval(recording.timer);
    recording.recorder.stop();
    recording.stream.getTracks().forEach((track) => track.stop());
    setState("converting");
  }

  async function start() {
    const id = ++generation.current;
    setFailed(false);
    setState("opening");
    onBusy(true);
    let context: AudioContext | undefined;
    let stream: MediaStream | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw new Error("Unavailable");
      context = new AudioContext();
      audioContext.current = context;
      await context.resume();
      if (id !== generation.current) return;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true },
        video: false,
      });
      if (id !== generation.current) {
        stream.getTracks().forEach((track) => track.stop());
        if (context.state !== "closed") await context.close();
        return;
      }
      const recorder = new MediaRecorder(stream);
      const recording: Recording = { stream, recorder, context, timer: undefined };
      active.current = recording;
      const chunks: Blob[] = [];
      let size = 0;
      recorder.ondataavailable = (event) => {
        if (id !== generation.current) return;
        size += event.data.size;
        if (size > 4 * 1024 * 1024) {
          reset();
          setFailed(true);
          return;
        }
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (id === generation.current) {
          reset();
          setFailed(true);
        }
      };
      recorder.onstop = async () => {
        if (id !== generation.current) return;
        clearInterval(recording.timer);
        recording.stream.getTracks().forEach((track) => track.stop());
        setState("converting");
        try {
          const decoded = await recording.context.decodeAudioData(
            await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer(),
          );
          const frames = Math.min(
            Math.floor(decoded.duration * VOICE_SAMPLE_RATE),
            VOICE_MAX_SECONDS * VOICE_SAMPLE_RATE,
          );
          const offline = new OfflineAudioContext(1, frames, VOICE_SAMPLE_RATE);
          const source = offline.createBufferSource();
          source.buffer = decoded;
          source.connect(offline.destination);
          source.start();
          const rendered = await offline.startRendering();
          const file = new File([encodeVoice(rendered.getChannelData(0))], "recording.wav", {
            type: "audio/wav",
          });
          if (id !== generation.current) return;
          release();
          const url = URL.createObjectURL(file);
          previewUrl.current = url;
          setPreview({ file, url });
          setState("ready");
        } catch {
          if (id === generation.current) {
            reset();
            setFailed(true);
          }
        }
      };
      recorder.start(250);
      const started = performance.now();
      setSeconds(0);
      setState("recording");
      recording.timer = setInterval(() => {
        const elapsed = (performance.now() - started) / 1000;
        setSeconds(Math.min(VOICE_MAX_SECONDS, Math.floor(elapsed)));
        if (elapsed >= VOICE_MAX_SECONDS) stop();
      }, 100);
    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      if (context?.state !== "closed") void context?.close();
      if (id === generation.current) {
        reset();
        setFailed(true);
      }
    }
  }

  return (
    <div
      className={cn(
        state === "idle" ? "contents" : "flex min-w-0 flex-1 flex-wrap items-center gap-2",
      )}
    >
      {state === "idle" ? (
        !hidden && (
          <IconButton
            label={t("chat.recordVoice")}
            onClick={() => void start()}
            className="size-12 rounded-2xl"
          >
            <Mic className="size-5" />
          </IconButton>
        )
      ) : (
        <>
          {!preview && (
            <output className="min-w-0 flex-1 text-sm text-text-muted">
              {state === "recording"
                ? t("chat.recordingTime", { seconds })
                : state === "ready"
                  ? t("chat.voiceReady")
                  : t("common.working")}
            </output>
          )}
          {state === "recording" && (
            <IconButton label={t("chat.stopRecording")} onClick={stop}>
              <Square className="size-5 text-danger" />
            </IconButton>
          )}
        </>
      )}
      {state !== "idle" && (
        <IconButton label={t("chat.discardRecording")} onClick={reset}>
          <X className="size-5" />
        </IconButton>
      )}
      {preview && (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <AudioPlayer
            src={preview.url}
            label={t("chat.previewRecording")}
            className="min-w-0 flex-1"
          />
          <IconButton
            label={t("chat.send")}
            onClick={() => {
              onSend(preview.file);
              reset();
            }}
            className="bg-accent text-on-accent hover:bg-accent-hover hover:text-on-accent"
          >
            <SendHorizontal className="size-5 rtl:-scale-x-100" />
          </IconButton>
        </div>
      )}
      {failed && (
        <p role="alert" className="order-last w-full text-xs text-danger">
          {t("chat.recordingFailed")}
        </p>
      )}
    </div>
  );
}
