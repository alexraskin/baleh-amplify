// Seeds production with the demo room: names, languages, invitations and a short history.
// Re-running creates another room; delete old ones from the room settings.
import { api, cast, person, sleep, tokenFor } from "./lib.ts";

const tokens = Object.fromEntries(
  await Promise.all(cast.map(async (p) => [p.id, await tokenFor(p)])),
);

for (const p of cast) {
  await api(tokens[p.id], "PATCH", "/me", { displayName: p.name });
  await api(tokens[p.id], "PUT", "/me/language", { preferredLanguage: p.lang });
}

const room = await api(tokens.romina, "POST", "/rooms", { name: "Saturday hike 🥾" });
for (const guest of cast.filter((p) => p.id !== "romina")) {
  await api(tokens.romina, "POST", `/rooms/${room.id}/invitations`, { email: guest.email });
  const invitations = await api(tokens[guest.id], "GET", "/invitations");
  const list = Array.isArray(invitations) ? invitations : invitations.invitations;
  await api(tokens[guest.id], "POST", `/invitations/${list[0].id}/accept`);
}

// Each person writes in their own language; Bedrock does the rest.
const history: [string, string][] = [
  ["hans", "Wer ist am Samstag beim Wandern dabei?"],
  ["elif", "Ben varım! Saat kaçta buluşuyoruz?"],
  ["alex", "Count me in. I can drive two people 🚗"],
  ["romina", "من هم میام! ساعت ۸ صبح خوبه؟"],
  ["hans", "8 Uhr passt. Treffpunkt am Bahnhof?"],
  ["elif", "Harika, görüşürüz 👍"],
];
for (const [who, text] of history) {
  await api(tokens[who], "POST", `/rooms/${room.id}/messages`, {
    text,
    clientId: crypto.randomUUID(),
  });
  await sleep(1500);
}

const page = await api(tokens.alex, "GET", `/rooms/${room.id}/messages`);
for (const m of page.messages) {
  const t = m.translations.find((x: { language: string }) => x.language === person("alex").lang);
  console.log(`${m.senderName}: ${m.text}  →  ${t?.text ?? "(original)"}`);
}
console.log(`room ${room.id}`);
