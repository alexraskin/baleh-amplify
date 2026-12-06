import { createServerAdmin } from "@aws-amplifygen3/auth-js/server";

import type { Env } from "../platform/env.ts";
import {
  adminUsageQuerySchema,
  type AdminAuditEntry,
  type AdminUsage,
} from "../../shared/admin.ts";
import type { Auth } from "../session.ts";
import { HttpError, json } from "../http.ts";
import { assertWithinRateLimit, DAILY_CHARACTER_BUDGET, DAILY_MESSAGE_LIMIT } from "../session.ts";

async function adminIdentity(_request: Request, env: Env, auth: Auth): Promise<string | null> {
  const user = await auth.user();
  if (!user) throw new HttpError(401, "Not signed in");
  const grant = await env.DB.prepare(`select 1 from "adminAccount" where "userId" = ?`)
    .bind(user.id)
    .first();
  if (!grant) return null;
  // Admins need two-step sign-in on and a verified email, both held by the auth service.
  const { data, error } = await createServerAdmin({ baseUrl: `${env.BACKEND_URL}/auth` }).getUser({
    id: user.id,
  });
  if (error) console.error("Admin check failed", error.code);
  return data?.user?.twoFactorEnabled === true && data.user.emailVerified === true ? user.id : null;
}

async function requireAdmin(request: Request, env: Env, auth: Auth) {
  const id = await adminIdentity(request, env, auth);
  if (!id) throw new HttpError(403, "Forbidden");
  return id;
}

const privateHeaders = { "Cache-Control": "no-store" };

export async function getAdminAccess(request: Request, env: Env, auth: Auth) {
  return json(
    { allowed: (await adminIdentity(request, env, auth)) !== null },
    { headers: privateHeaders },
  );
}

export async function getAdminUsage(request: Request, env: Env, auth: Auth) {
  const actorId = await requireAdmin(request, env, auth);
  await assertWithinRateLimit(env, actorId, "other");
  const parsed = adminUsageQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!parsed.success) throw new HttpError(400, "Invalid request");
  const day = parsed.data.day ?? new Date().toISOString().slice(0, 10);
  const page = parsed.data.page;
  const pageSize = 50;
  // Only counters: this endpoint never queries messages, ciphertext, names, or email addresses.
  const results = await env.DB.batch([
    env.DB.prepare(`select count(*) as users, coalesce(sum("characters"), 0) as characters,
      coalesce(sum("messages"), 0) as messages from "dailyUsage" where "day" = ?`).bind(day),
    env.DB.prepare(`select "userId", "characters", "messages" from "dailyUsage"
      where "day" = ? order by "characters" desc, "userId" limit ? offset ?`).bind(
      day,
      pageSize,
      (page - 1) * pageSize,
    ),
    env.DB.prepare(`insert into "adminAudit" ("id", "actorId", "action", "day", "createdAt")
      values (?, ?, 'usage.view', ?, ?)`).bind(
      crypto.randomUUID(),
      actorId,
      day,
      new Date().toISOString(),
    ),
  ]);
  return json(
    {
      day,
      page,
      pageSize,
      totals: results[0]!.results[0] as unknown as AdminUsage["totals"],
      users: results[1]!.results as unknown as AdminUsage["users"],
      limits: { characters: DAILY_CHARACTER_BUDGET, messages: DAILY_MESSAGE_LIMIT },
    } satisfies AdminUsage,
    { headers: privateHeaders },
  );
}

export async function getAdminAudit(request: Request, env: Env, auth: Auth) {
  await requireAdmin(request, env, auth);
  const { results } = await env.DB.prepare(
    `select "id", "actorId", "action", "day", "createdAt" from "adminAudit"
     order by "createdAt" desc, "id" desc limit 100`,
  ).all<AdminAuditEntry>();
  return json({ entries: results }, { headers: privateHeaders });
}
