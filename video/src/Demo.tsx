import type { CSSProperties, ReactNode } from "react";
import {
  AbsoluteFill,
  Audio,
  Img,
  interpolate,
  OffthreadVideo,
  Sequence,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

export const FPS = 30;

export type Manifest = { id: string; lines: { text: string; file: string; seconds: number }[] }[];
export type Beat = { actor: string; beat: string; at: number };

/** One scene: how long it lasts and when each narration line starts, in seconds. */
export interface PlannedScene {
  id: string;
  seconds: number;
  lines: { text: string; file: string; start: number; seconds: number }[];
}

export type DemoProps = {
  manifest: Manifest;
  timeline: Beat[];
  scenes: PlannedScene[];
};

const colors = {
  bg: "#f7f6f2",
  surface: "#ffffff",
  text: "#252620",
  muted: "#85857d",
  border: "#e8e6df",
  accent: "#477b65",
  accentSoft: "#e2eee7",
  ink: "#161714",
};

const GAP = 0.35;
/** Lead-in on the phone footage before the "ready" beat. */
const LEAD = 1;

const beatAt = (timeline: Beat[], actor: string, beat: string) =>
  timeline.find((b) => b.actor === actor && b.beat.startsWith(beat))?.at ?? 0;

/** Lays narration lines one after another from `start`; returns them and where they end. */
function lay(lines: Manifest[number]["lines"], start: number) {
  let t = start;
  const laid = lines.map((line) => {
    const placed = { ...line, start: t };
    t += line.seconds + GAP;
    return placed;
  });
  return { laid, end: t };
}

export function planScenes(manifest: Manifest, timeline: Beat[]): PlannedScene[] {
  const scene = (id: string) => manifest.find((s) => s.id === id)?.lines ?? [];

  // The two phones share one clock: both "ready" beats were marked at the same instant.
  const ready = beatAt(timeline, "alex", "ready");
  const footage = beatAt(timeline, "alex", "end") - ready + LEAD;
  const hook = lay(scene("hook"), 0.4);
  const translated = beatAt(timeline, "alex", "translated:romina-1") - ready + LEAD;
  const reply = lay(scene("reply"), Math.max(hook.end, translated + 0.5));
  const phones: PlannedScene = {
    id: "phones",
    seconds: Math.max(footage, reply.end + 0.6),
    lines: [...hook.laid, ...reply.laid],
  };

  const simple = (id: string, lead = 0.6, tail = 0.9): PlannedScene => {
    const { laid, end } = lay(scene(id), lead);
    return { id, seconds: end + tail, lines: laid };
  };
  return [
    simple("intro", 0.4, 0.6),
    phones,
    simple("problem"),
    simple("features"),
    simple("built"),
    simple("privacy"),
    simple("close", 0.6, 2.6),
  ];
}

const fontFaces = `
@font-face { font-family: Inter; src: url(${staticFile("fonts/inter.woff2")}) format("woff2"); font-weight: 100 900; }
@font-face { font-family: Vazirmatn; src: url(${staticFile("fonts/vazirmatn.woff2")}) format("woff2"); font-weight: 100 900; }
`;
const font = "Inter, Vazirmatn, sans-serif";

export function Demo({ timeline, scenes }: DemoProps) {
  const frames = scenes.map((scene) => Math.ceil(scene.seconds * FPS));
  const starts = frames.map((_, i) => frames.slice(0, i).reduce((sum, n) => sum + n, 0));
  return (
    <AbsoluteFill style={{ background: colors.bg, fontFamily: font, color: colors.text }}>
      <style>{fontFaces}</style>
      {scenes.map((scene, i) => {
        return (
          <Sequence key={scene.id} from={starts[i]} durationInFrames={frames[i]} name={scene.id}>
            <SceneFrame>
              {scene.id === "intro" && <Intro />}
              {scene.id === "phones" && <Phones timeline={timeline} />}
              {scene.id === "problem" && <Problem scene={scene} />}
              {scene.id === "features" && <Features scene={scene} />}
              {scene.id === "built" && <Built scene={scene} />}
              {scene.id === "privacy" && <Privacy scene={scene} />}
              {scene.id === "close" && <Close />}
            </SceneFrame>
            <Narration scene={scene} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
}

/** Fades each scene in. */
function SceneFrame({ children }: { children: ReactNode }) {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 12], [0, 1], { extrapolateRight: "clamp" });
  return <AbsoluteFill style={{ opacity }}>{children}</AbsoluteFill>;
}

function Narration({ scene }: { scene: PlannedScene }) {
  return (
    <>
      {scene.lines.map((line) => (
        <Sequence
          key={line.file}
          from={Math.round(line.start * FPS)}
          durationInFrames={Math.ceil((line.seconds + GAP) * FPS)}
        >
          <Audio src={staticFile(line.file)} />
          <Caption text={line.text} />
        </Sequence>
      ))}
    </>
  );
}

function Caption({ text }: { text: string }) {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 5], [0, 1], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: 46 }}>
      <div
        style={{
          opacity,
          maxWidth: 1400,
          padding: "14px 28px",
          borderRadius: 18,
          background: "rgba(22, 23, 20, 0.82)",
          color: "#fff",
          fontSize: 34,
          lineHeight: 1.3,
          fontWeight: 500,
          textAlign: "center",
        }}
      >
        {text}
      </div>
    </AbsoluteFill>
  );
}

function useEnter(delay = 0) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - delay * fps, fps, config: { damping: 200 } });
}

/** Seconds into the current scene at which line `index` starts. */
const lineStart = (scene: PlannedScene, index: number) => scene.lines[index]?.start ?? 0;

// ── Phones ────────────────────────────────────────────────────────────────────────────────

function Phones({ timeline }: { timeline: Beat[] }) {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const ready = {
    romina: beatAt(timeline, "romina", "ready"),
    alex: beatAt(timeline, "alex", "ready"),
  };
  // Scene time of a beat on the shared clock.
  const at = (actor: "romina" | "alex", beat: string) =>
    beatAt(timeline, actor, beat) - ready[actor] + LEAD;
  const chips = [
    {
      show: at("alex", "translated:romina-1"),
      side: "right" as const,
      text: "Translated by Amazon Bedrock",
    },
    {
      show: at("romina", "translated:alex-1"),
      side: "left" as const,
      text: "Translated by Amazon Bedrock",
    },
  ];
  return (
    <AbsoluteFill
      style={{
        flexDirection: "row",
        justifyContent: "center",
        alignItems: "flex-start",
        gap: 260,
        paddingTop: 36,
      }}
    >
      <Phone
        actor="romina"
        label="Romina"
        language="writes Persian"
        startFrom={Math.max(0, ready.romina - LEAD)}
        chip={chips[1]!}
        t={t}
      />
      <Phone
        actor="alex"
        label="Alex"
        language="reads English"
        startFrom={Math.max(0, ready.alex - LEAD)}
        chip={chips[0]!}
        t={t}
      />
    </AbsoluteFill>
  );
}

function Phone(props: {
  actor: string;
  label: string;
  language: string;
  startFrom: number;
  chip: { show: number; text: string };
  t: number;
}) {
  const { fps } = useVideoConfig();
  const enter = useEnter(props.actor === "alex" ? 0.15 : 0);
  const chipIn = spring({ frame: (props.t - props.chip.show) * fps, fps, config: { damping: 14 } });
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 18,
        transform: `translateY(${(1 - enter) * 40}px)`,
        opacity: enter,
      }}
    >
      <div style={{ fontSize: 28, fontWeight: 700 }}>
        {props.label}{" "}
        <span style={{ color: colors.muted, fontWeight: 500 }}>· {props.language}</span>
      </div>
      <div style={{ position: "relative" }}>
        <div
          style={{
            width: 380,
            height: 795,
            boxSizing: "content-box",
            borderRadius: 44,
            overflow: "hidden",
            border: `9px solid ${colors.ink}`,
            boxShadow: "0 30px 80px rgba(22,23,20,0.25)",
            background: colors.surface,
          }}
        >
          <OffthreadVideo
            src={staticFile(`clips/${props.actor}.mp4`)}
            startFrom={Math.round(props.startFrom * FPS)}
            style={{ width: 380, height: 795 }}
            muted
          />
        </div>
        {props.t >= props.chip.show && (
          <div
            style={{
              position: "absolute",
              top: 110,
              whiteSpace: "nowrap",
              ...(props.actor === "alex" ? { left: 330 } : { right: 330 }),
              transform: `scale(${chipIn})`,
              background: colors.accent,
              color: "#fff",
              padding: "12px 20px",
              borderRadius: 999,
              fontSize: 22,
              fontWeight: 600,
              boxShadow: "0 10px 30px rgba(71,123,101,0.35)",
              display: "flex",
              alignItems: "center",
              gap: 10,
            }}
          >
            <Img
              src={staticFile("aws/Arch_Amazon-Bedrock_48.svg")}
              style={{ width: 30, height: 30, borderRadius: 6 }}
            />
            {props.chip.text}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Problem ───────────────────────────────────────────────────────────────────────────────

const bubbles = [
  { text: "Wer ist am Samstag dabei?", x: -560, y: -250, dir: "ltr" },
  { text: "Ben varım! 🙌", x: 520, y: -210, dir: "ltr" },
  { text: "من هم میام!", x: -470, y: 190, dir: "rtl" },
  { text: "Count me in 🚗", x: 560, y: 230, dir: "ltr" },
  { text: "¿A qué hora?", x: -40, y: -330, dir: "ltr" },
  { text: "أنا قادم أيضاً", x: 40, y: 330, dir: "rtl" },
];

function Problem({ scene }: { scene: PlannedScene }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const answer = lineStart(scene, 3);
  const converge = spring({
    frame: frame - answer * fps,
    fps,
    config: { damping: 200 },
    durationInFrames: 30,
  });
  const logoIn = spring({ frame: frame - (answer + 0.4) * fps, fps, config: { damping: 12 } });
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center" }}>
      {bubbles.map((bubble, i) => {
        const appear = spring({
          frame: frame - (0.3 + i * 0.35) * fps,
          fps,
          config: { damping: 14 },
        });
        const x = bubble.x * (1 - converge);
        const y = bubble.y * (1 - converge);
        return (
          <div
            key={bubble.text}
            dir={bubble.dir}
            style={{
              position: "absolute",
              transform: `translate(${x}px, ${y}px) scale(${appear * (1 - converge * 0.6)})`,
              opacity: appear * (1 - converge),
              background: i % 2 ? colors.accentSoft : colors.surface,
              border: `2px solid ${colors.border}`,
              borderRadius: 28,
              padding: "20px 30px",
              fontSize: 38,
              fontWeight: 500,
              boxShadow: "0 12px 40px rgba(22,23,20,0.08)",
            }}
          >
            {bubble.text}
          </div>
        );
      })}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 28,
          transform: `scale(${logoIn})`,
          opacity: logoIn,
        }}
      >
        <Img src={staticFile("logo.svg")} style={{ width: 170, height: 170 }} />
        <div style={{ fontSize: 84, fontWeight: 800, letterSpacing: -2 }}>Baleh</div>
        <div style={{ fontSize: 40, color: colors.muted }}>Chat with anyone, in any language.</div>
      </div>
    </AbsoluteFill>
  );
}

// ── Features ──────────────────────────────────────────────────────────────────────────────

const featureCards = [
  { icon: "👆", title: "See the original", body: "One tap shows exactly what was written." },
  {
    icon: "🎙️",
    title: "Photos, voice, replies",
    body: "Voice notes are transcribed and translated too.",
  },
  {
    icon: "✓✓",
    title: "Live everything",
    body: "Read receipts, typing and presence, in real time.",
  },
  {
    icon: "🌐",
    title: "Six languages",
    body: "English, فارسی, العربية, Deutsch, Türkçe, Español.",
  },
];

function Features({ scene }: { scene: PlannedScene }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", paddingBottom: 80 }}>
      <Heading>What you get</Heading>
      <div
        style={{ display: "grid", gridTemplateColumns: "repeat(2, 640px)", gap: 36, marginTop: 40 }}
      >
        {featureCards.map((card, i) => {
          const appear = spring({
            frame: frame - lineStart(scene, i) * fps,
            fps,
            config: { damping: 18 },
          });
          return (
            <Card
              key={card.title}
              style={{ opacity: appear, transform: `translateY(${(1 - appear) * 30}px)` }}
            >
              <div style={{ fontSize: 54, width: 80 }}>{card.icon}</div>
              <div>
                <div style={{ fontSize: 36, fontWeight: 700 }}>{card.title}</div>
                <div style={{ fontSize: 28, color: colors.muted, marginTop: 6 }}>{card.body}</div>
              </div>
            </Card>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

// ── Built on AWS ──────────────────────────────────────────────────────────────────────────

const amplifyParts = ["Static site + CDN", "API on Lambda", "Postgres", "Sign-in · 2FA"];
const services = [
  { icon: "Arch_Amazon-Bedrock_48.svg", name: "Amazon Bedrock", role: "Translation", line: 2 },
  { icon: "Arch_AWS-AppSync_48.svg", name: "AppSync Events", role: "Live delivery", line: 3 },
  {
    icon: "Arch_Amazon-Simple-Storage-Service_48.svg",
    name: "Amazon S3",
    role: "Private media",
    line: 3,
  },
  { icon: "Arch_Amazon-Transcribe_48.svg", name: "Transcribe", role: "Voice", line: 3 },
];

function Built({ scene }: { scene: PlannedScene }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const amplifyIn = spring({ frame: frame - 0.2 * fps, fps, config: { damping: 200 } });
  const partsAt = lineStart(scene, 1);
  const tfIn = spring({ frame: frame - lineStart(scene, 4) * fps, fps, config: { damping: 200 } });
  return (
    <AbsoluteFill
      style={{ padding: "90px 140px", flexDirection: "row", gap: 80, alignItems: "center" }}
    >
      <div
        style={{
          flex: 1.1,
          opacity: amplifyIn,
          transform: `translateX(${(1 - amplifyIn) * -40}px)`,
        }}
      >
        <div
          style={{
            border: `3px solid #ff9900`,
            borderRadius: 32,
            padding: 40,
            background: colors.surface,
            boxShadow: "0 20px 60px rgba(22,23,20,0.08)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 22 }}>
            <Img
              src={staticFile("aws/Arch_AWS-Amplify_48.svg")}
              style={{ width: 84, height: 84, borderRadius: 14 }}
            />
            <div>
              <div style={{ fontSize: 44, fontWeight: 800 }}>AWS Amplify Gen 3</div>
              <div style={{ fontSize: 26, color: colors.muted }}>
                preview + production, fully separate
              </div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18, marginTop: 34 }}>
            {amplifyParts.map((part, i) => {
              const appear = spring({
                frame: frame - (partsAt + 0.5 + i * 0.6) * fps,
                fps,
                config: { damping: 18 },
              });
              return (
                <div
                  key={part}
                  style={{
                    opacity: appear,
                    transform: `scale(${0.9 + appear * 0.1})`,
                    background: colors.accentSoft,
                    borderRadius: 18,
                    padding: "20px 24px",
                    fontSize: 30,
                    fontWeight: 600,
                    display: "flex",
                    alignItems: "center",
                    gap: 14,
                  }}
                >
                  {part === "Postgres" && (
                    <Img
                      src={staticFile("aws/Arch_Amazon-Aurora_48.svg")}
                      style={{ width: 40, height: 40, borderRadius: 8 }}
                    />
                  )}
                  {part}
                </div>
              );
            })}
          </div>
        </div>
        <div
          style={{
            marginTop: 36,
            opacity: tfIn,
            fontFamily: "monospace",
            fontSize: 25,
            lineHeight: 1.5,
            background: colors.ink,
            color: "#e8e6df",
            borderRadius: 20,
            padding: "22px 28px",
          }}
        >
          <span style={{ color: "#82b9a0" }}>resource</span> "awscc_amplifygen3_app" "this" {"{"}
          <br />
          &nbsp;&nbsp;app_name = <span style={{ color: "#f0c674" }}>"baleh"</span>
          <br />
          &nbsp;&nbsp;backend &nbsp;= {"{"} migrations_directory ={" "}
          <span style={{ color: "#f0c674" }}>"migrations"</span> {"}"}
          <br />
          {"}"}
        </div>
      </div>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 26 }}>
        {services.map((service, i) => {
          const appear = spring({
            frame: frame - (lineStart(scene, service.line) + i * 0.25) * fps,
            fps,
            config: { damping: 16 },
          });
          return (
            <Card
              key={service.name}
              style={{
                opacity: appear,
                transform: `translateX(${(1 - appear) * 50}px)`,
                padding: "22px 30px",
              }}
            >
              <Img
                src={staticFile(`aws/${service.icon}`)}
                style={{ width: 72, height: 72, borderRadius: 12 }}
              />
              <div>
                <div style={{ fontSize: 34, fontWeight: 700 }}>{service.name}</div>
                <div style={{ fontSize: 26, color: colors.muted }}>{service.role}</div>
              </div>
            </Card>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

// ── Privacy ───────────────────────────────────────────────────────────────────────────────

const privacyPoints = [
  {
    icon: "🔒",
    title: "Encrypted at rest",
    body: "AES-256-GCM before any message reaches Postgres.",
  },
  {
    icon: "📍",
    title: "No hidden metadata",
    body: "Photos are re-encoded: no GPS, no camera data.",
  },
  {
    icon: "🛡️",
    title: "Checked on the server",
    body: "Every request is authorized, every body validated.",
  },
];

function Privacy({ scene }: { scene: PlannedScene }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", paddingBottom: 80 }}>
      <Heading>Private by design</Heading>
      <div style={{ display: "flex", gap: 36, marginTop: 44 }}>
        {privacyPoints.map((point, i) => {
          const appear = spring({
            frame: frame - lineStart(scene, i) * fps,
            fps,
            config: { damping: 18 },
          });
          return (
            <Card
              key={point.title}
              style={{
                width: 480,
                flexDirection: "column",
                alignItems: "flex-start",
                opacity: appear,
                transform: `translateY(${(1 - appear) * 30}px)`,
              }}
            >
              <div style={{ fontSize: 60 }}>{point.icon}</div>
              <div style={{ fontSize: 36, fontWeight: 700 }}>{point.title}</div>
              <div style={{ fontSize: 28, color: colors.muted }}>{point.body}</div>
            </Card>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

// ── Intro ─────────────────────────────────────────────────────────────────────────────────

function Intro() {
  const logoIn = useEnter(0.05);
  const badgeIn = useEnter(0.5);
  return (
    <AbsoluteFill
      style={{ justifyContent: "center", alignItems: "center", gap: 30, paddingBottom: 80 }}
    >
      <Img
        src={staticFile("logo.svg")}
        style={{ width: 150, height: 150, transform: `scale(${logoIn})` }}
      />
      <div style={{ fontSize: 84, fontWeight: 800, letterSpacing: -2, opacity: logoIn }}>Baleh</div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          opacity: badgeIn,
          fontSize: 34,
          color: colors.muted,
        }}
      >
        <Img
          src={staticFile("aws/Arch_AWS-Amplify_48.svg")}
          style={{ width: 48, height: 48, borderRadius: 8 }}
        />
        Made for the AWS Amplify your Ideas Competition
      </div>
    </AbsoluteFill>
  );
}

// ── Close ─────────────────────────────────────────────────────────────────────────────────

function Close() {
  const logoIn = useEnter(0.1);
  const badgeIn = useEnter(1.4);
  return (
    <AbsoluteFill
      style={{ justifyContent: "center", alignItems: "center", gap: 30, paddingBottom: 80 }}
    >
      <Img
        src={staticFile("logo.svg")}
        style={{ width: 180, height: 180, transform: `scale(${logoIn})` }}
      />
      <div style={{ fontSize: 96, fontWeight: 800, letterSpacing: -2, opacity: logoIn }}>Baleh</div>
      <div style={{ fontSize: 42, color: colors.muted, opacity: logoIn }}>
        Chat with anyone, in any language.
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          opacity: badgeIn,
          fontSize: 28,
          color: colors.muted,
        }}
      >
        <Img
          src={staticFile("aws/Arch_AWS-Amplify_48.svg")}
          style={{ width: 44, height: 44, borderRadius: 8 }}
        />
        Built on AWS Amplify Gen 3
      </div>
      <div style={{ fontSize: 26, color: colors.muted, opacity: badgeIn }}>
        Made for the AWS Amplify your Ideas Competition
      </div>
    </AbsoluteFill>
  );
}

// ── Pieces ────────────────────────────────────────────────────────────────────────────────

function Heading({ children }: { children: ReactNode }) {
  const enter = useEnter(0.1);
  return (
    <div style={{ fontSize: 64, fontWeight: 800, letterSpacing: -1, opacity: enter }}>
      {children}
    </div>
  );
}

function Card({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 26,
        background: colors.surface,
        border: `2px solid ${colors.border}`,
        borderRadius: 28,
        padding: 34,
        boxShadow: "0 16px 50px rgba(22,23,20,0.07)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}
