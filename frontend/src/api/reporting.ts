import api from "@/api/client";

export interface Summary {
  range: { start: string; end: string };
  total_jobs: number;
  total_pages: number;
  total_cost: string;
  by_type: { job_type: string; pages: number; cost: string; count: number }[];
}

export interface PagesByUser {
  user__email: string;
  pages: number;
  cost: string;
}

export interface PagesByPrinter {
  printer__name: string;
  pages: number;
  cost: string;
}

export interface JobsByType {
  job_type: string;
  count: number;
}

export interface CostTrendPoint {
  day: string;
  cost: string;
  pages: number;
}

export async function fetchSummary(start?: string, end?: string): Promise<Summary> {
  const { data } = await api.get<Summary>("/reporting/summary", {
    params: { start, end },
  });
  return data;
}

export async function fetchPagesByUser(
  start: string,
  end: string,
  type?: string,
): Promise<PagesByUser[]> {
  const { data } = await api.get<PagesByUser[]>("/reporting/pages-by-user", {
    params: { start, end, type },
  });
  return data;
}

export async function fetchPagesByPrinter(
  start: string,
  end: string,
  type?: string,
): Promise<PagesByPrinter[]> {
  const { data } = await api.get<PagesByPrinter[]>("/reporting/pages-by-printer", {
    params: { start, end, type },
  });
  return data;
}

export async function fetchJobsByType(start: string, end: string): Promise<JobsByType[]> {
  const { data } = await api.get<JobsByType[]>("/reporting/jobs-by-type", {
    params: { start, end },
  });
  return data;
}

export async function fetchCostTrend(
  start: string,
  end: string,
  type?: string,
): Promise<CostTrendPoint[]> {
  const { data } = await api.get<CostTrendPoint[]>("/reporting/cost-trend", {
    params: { start, end, type },
  });
  return data;
}
