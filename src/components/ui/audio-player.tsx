import { Pause, Play } from "lucide-react";
import { useRef, useState } from "react";

import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/cn";
import { useI18n } from "@/lib/i18n";

function clock(seconds: number) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Play/pause, seek and time around a hidden `<audio>`, so it matches the app instead of the browser. */
export function AudioPlayer({
  src,
  label,
  autoPlay,
  className,
}: {
  src: string;
  label?: string;
  autoPlay?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  return (
    <fieldset aria-label={label} className={cn("flex items-center gap-1", className)}>
      {/* Voice messages show their transcript as text. */}
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
      <audio
        ref={audio}
        src={src}
        autoPlay={autoPlay}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onDurationChange={(e) => {
          const d = e.currentTarget.duration;
          setDuration(Number.isFinite(d) ? d : 0);
        }}
      />
      <IconButton
        label={playing ? t("audio.pause") : t("audio.play")}
        onClick={() => {
          const el = audio.current;
          if (!el) return;
          if (el.paused) void el.play().catch(() => setPlaying(false));
          else el.pause();
        }}
        className="text-accent hover:text-accent-hover"
      >
        {playing ? (
          <Pause className="size-5" fill="currentColor" />
        ) : (
          <Play className="size-5 rtl:-scale-x-100" fill="currentColor" />
        )}
      </IconButton>
      <input
        type="range"
        min={0}
        max={duration}
        step="any"
        value={Math.min(time, duration)}
        disabled={!duration}
        aria-label={t("audio.seek")}
        aria-valuetext={clock(time)}
        onChange={(e) => {
          const next = Number(e.currentTarget.value);
          if (audio.current) audio.current.currentTime = next;
          setTime(next);
        }}
        className="h-11 min-w-0 flex-1 cursor-pointer accent-accent disabled:cursor-default"
      />
      <span className="w-10 shrink-0 text-end text-xs text-text-muted tabular-nums">
        {clock(playing || time > 0 ? time : duration)}
      </span>
    </fieldset>
  );
}
