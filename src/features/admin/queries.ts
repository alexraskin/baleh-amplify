import { useQuery } from "@tanstack/react-query";
import type { AdminAuditEntry, AdminUsage } from "@shared/admin";
import { apiFetch } from "@/lib/api";

export function useAdminAccess() {
  return useQuery({
    queryKey: ["admin", "access"],
    queryFn: () => apiFetch<{ allowed: boolean }>("/admin/access"),
    retry: false,
    staleTime: 0,
  });
}

export function useAdminUsage(day: string, page: number, enabled: boolean) {
  return useQuery({
    queryKey: ["admin", "usage", day, page],
    queryFn: () => apiFetch<AdminUsage>(`/admin/usage?day=${encodeURIComponent(day)}&page=${page}`),
    enabled,
    retry: false,
    gcTime: 0,
  });
}

export function useAdminAudit(enabled: boolean) {
  return useQuery({
    queryKey: ["admin", "audit"],
    queryFn: () => apiFetch<{ entries: AdminAuditEntry[] }>("/admin/audit"),
    enabled,
    retry: false,
    gcTime: 0,
  });
}
