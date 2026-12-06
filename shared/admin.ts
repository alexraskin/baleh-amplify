import { z } from "zod";

export const adminUsageQuerySchema = z.strictObject({
  day: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

export interface AdminUsage {
  day: string;
  page: number;
  pageSize: number;
  totals: { users: number; characters: number; messages: number };
  limits: { characters: number; messages: number };
  users: { userId: string; characters: number; messages: number }[];
}

export interface AdminAuditEntry {
  id: string;
  actorId: string | null;
  action: "usage.view";
  day: string;
  createdAt: string;
}
