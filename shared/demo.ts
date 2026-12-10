import { z } from "zod";

import { languageSchema } from "./profile.ts";
import type { LanguageCode } from "./languages.ts";

/*
 * The sample conversation (server/demo.ts). The showcase account reads it as one of its
 * members; every visitor demo starts from a copy of it. Voice lines are recorded by
 * scripts/seed-showcase.ts (Amazon Polly), and their text is the transcript shown under the
 * audio. Persian has no Polly voice, so Sara only types.
 */

export interface DemoPersona {
  /** Stable handle: the persona's sign-in email is `persona-<slug>@…`. */
  slug: string;
  name: string;
  language: LanguageCode;
}

export const demoPersonas = [
  { slug: "lucia", name: "Lucía", language: "es" },
  { slug: "lena", name: "Lena", language: "de" },
  { slug: "sara", name: "Sara", language: "fa" },
  { slug: "omar", name: "Omar", language: "ar" },
  { slug: "emre", name: "Emre", language: "tr" },
] as const satisfies readonly DemoPersona[];

export type DemoPersonaSlug = (typeof demoPersonas)[number]["slug"];

/** Who the showcase account is in the sample, and its language. */
export const demoShowcase = { name: "Sam", language: "en" } as const satisfies {
  name: string;
  language: LanguageCode;
};

export interface DemoLine {
  /** A persona, or "you": the showcase account (and, in a copy, the visitor). */
  from: DemoPersonaSlug | "you";
  text: string;
  voice?: true;
}

export const demoRoomName = "Saturday dinner";

export const demoConversation: readonly DemoLine[] = [
  { from: "lucia", text: "¡Hola a todos! ¿Seguimos con la cena del sábado en mi casa?" },
  {
    from: "lena",
    voice: true,
    text: "Ja, auf jeden Fall! Ich bringe einen Kartoffelsalat mit. Soll ich auch Getränke besorgen?",
  },
  {
    from: "sara",
    text: "من هم میام! یه قورمه‌سبزی درست می‌کنم، اون‌قدر زیاد که برای همه کافی باشه.",
  },
  {
    from: "omar",
    voice: true,
    text: "رائع! سأحضر الحمص والفلافل. هل يحتاج أحد أن أوصله بالسيارة؟",
  },
  { from: "you", text: "Count me in! I'll bring dessert. What time should we get there?" },
  {
    from: "emre",
    voice: true,
    text: "Ben de geliyorum. Baklava getiririm. Saat yedi herkese uyar mı?",
  },
  { from: "lucia", text: "Las siete es perfecto. Omar, ¿puedes recoger a Sara de camino?" },
  { from: "omar", text: "بالتأكيد، سأمر عليها في السادسة والنصف." },
  { from: "sara", text: "ممنون عمر! 🙏 پس ساعت شش و نیم آماده‌ام." },
  { from: "lena", text: "Perfekt. Ich bringe auch meine Gitarre mit 🎸" },
  {
    from: "you",
    voice: true,
    text: "Great, see you all on Saturday! Lena, I can't wait to hear you play.",
  },
  {
    from: "lucia",
    voice: true,
    text: "¡Genial! Os mando la dirección esta noche. ¡Hasta el sábado!",
  },
];

/** POST /api/internal/demo/seed (sweep secret): recordings keyed by line index, as base64 WAV. */
export const demoSeedSchema = z
  .object({
    voices: z.record(z.string().regex(/^\d+$/), z.string().max(3_000_000)).default({}),
    /** Replace an existing sample conversation (and its copies' source) instead of refusing. */
    reset: z.boolean().default(false),
  })
  .strict();

/** POST /api/demo: a throwaway visitor account. */
export const createDemoSchema = z.object({ language: languageSchema.optional() }).strict();

/** What the demo sign-in routes return: credentials the browser signs in with right away. */
export interface DemoCredentials {
  email: string;
  password: string;
}

/** On /api/me: what kind of demo account this is, if any. */
export type DemoKind = "showcase" | "visitor";
