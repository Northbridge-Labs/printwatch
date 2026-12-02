import api from "@/api/client";

export type QuotaScope = "user" | "department";
export type QuotaPeriod = "daily" | "monthly";

export interface QuotaRuleInput {
  scope: QuotaScope;
  user: number | null;
  department: number | null;
  period: QuotaPeriod;
  page_limit: number;
  cost_limit: string;
  active_from: string;
  active_until: string | null;
}

export interface QuotaRule extends QuotaRuleInput {
  id: number;
  created_at: string;
}

export interface Department {
  id: number;
  name: string;
}

export interface UserOption {
  id: number;
  email: string;
  username: string | null;
}

interface Page<T> {
  results: T[];
  next: string | null;
}

async function listAll<T>(path: string): Promise<T[]> {
  const items: T[] = [];
  let page: number | null = 1;
  const seen = new Set<number>();
  while (page !== null) {
    if (seen.has(page)) throw new Error("Invalid pagination response");
    seen.add(page);
    const data: Page<T> | T[] = (await api.get<Page<T> | T[]>(path, { params: { page } })).data;
    if (Array.isArray(data)) return [...items, ...data];
    items.push(...data.results);
    if (!data.next) {
      page = null;
    } else {
      const nextPage: string | null = new URL(data.next, window.location.origin).searchParams.get("page");
      if (!nextPage || !/^\d+$/.test(nextPage)) throw new Error("Invalid pagination response");
      page = Number(nextPage);
    }
  }
  return items;
}

export const listQuotaRules = () => listAll<QuotaRule>("/quotas/rules");
export const listDepartments = () => listAll<Department>("/departments");

export const listKnownUsers = () => listAll<UserOption>("/users");

export async function createQuotaRule(input: QuotaRuleInput): Promise<QuotaRule> {
  const { data } = await api.post<QuotaRule>("/quotas/rules", input);
  return data;
}

export async function updateQuotaRule(id: number, input: QuotaRuleInput): Promise<QuotaRule> {
  const { data } = await api.put<QuotaRule>(`/quotas/rules/${id}`, input);
  return data;
}

export async function deleteQuotaRule(id: number): Promise<void> {
  await api.delete(`/quotas/rules/${id}`);
}
