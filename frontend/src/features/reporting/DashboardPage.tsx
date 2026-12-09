import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import Grid from "@mui/material/Grid";
import Card from "@mui/material/Card";
import CardContent from "@mui/material/CardContent";
import Typography from "@mui/material/Typography";
import Stack from "@mui/material/Stack";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import {
  fetchSummary,
  fetchCostTrend,
  fetchPagesByUser,
  fetchPagesByPrinter,
} from "@/api/reporting";
import { activeLocale, formatNumber } from "@/lib/format";
import { RANGE_PRESETS, rangeForPreset, type RangePreset } from "@/lib/dateRange";
import ChartCard from "@/components/charts/ChartCard";
import JobsByTypePie from "./charts/JobsByTypePie";
import CostTrendChart from "./charts/CostTrendChart";
import PagesByUserChart from "./charts/PagesByUserChart";
import PagesByPrinterChart from "./charts/PagesByPrinterChart";

export default function DashboardPage() {
  const { t, i18n } = useTranslation();
  const locale = activeLocale(i18n.language);
  const [preset, setPreset] = useState<RangePreset>(30);
  const range = rangeForPreset(preset);

  const summary = useQuery({
    queryKey: ["summary", range.start, range.end],
    queryFn: () => fetchSummary(range.start, range.end),
  });
  const costTrend = useQuery({
    queryKey: ["cost-trend", range.start, range.end],
    queryFn: () => fetchCostTrend(range.start, range.end),
  });
  const pagesByUser = useQuery({
    queryKey: ["pages-by-user", range.start, range.end],
    queryFn: () => fetchPagesByUser(range.start, range.end),
  });
  const pagesByPrinter = useQuery({
    queryKey: ["pages-by-printer", range.start, range.end],
    queryFn: () => fetchPagesByPrinter(range.start, range.end),
  });

  const byType = summary.data?.by_type ?? [];
  const hasByType = byType.some((b) => b.count > 0);

  return (
    <>
      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={3}>
        <Typography variant="h4">{t("dashboard.title")}</Typography>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={preset}
          onChange={(_, v: RangePreset | null) => v && setPreset(v)}
          aria-label={t("dashboard.rangeLabel")}
        >
          {RANGE_PRESETS.map((days) => (
            <ToggleButton key={days} value={days}>
              {t(`dashboard.range${days}d`)}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Stack>

      {summary.isError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {t("dashboard.noData")}{" "}
          <Button size="small" onClick={() => summary.refetch()}>
            {t("common.retry")}
          </Button>
        </Alert>
      )}

      <Grid container spacing={2} sx={{ mb: 2 }}>
        <Grid item xs={12} md={4}>
          <Card>
            <CardContent>
              <Typography color="text.secondary">{t("dashboard.totalJobs")}</Typography>
              <Typography variant="h4">
                {summary.isLoading ? "-" : (summary.data?.total_jobs ?? 0)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid item xs={12} md={4}>
          <Card>
            <CardContent>
              <Typography color="text.secondary">{t("dashboard.totalPages")}</Typography>
              <Typography variant="h4">
                {summary.isLoading ? "-" : (summary.data?.total_pages ?? 0)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid item xs={12} md={4}>
          <Card>
            <CardContent>
              <Typography color="text.secondary">{t("dashboard.totalCost")}</Typography>
              <Typography variant="h4">
                {summary.isLoading
                  ? "-"
                  : summary.data?.total_cost != null
                    ? formatNumber(summary.data.total_cost, locale)
                    : "0"}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      <Grid container spacing={2}>
        <Grid item xs={12} md={4}>
          <ChartCard
            title={t("dashboard.jobsByType")}
            isLoading={summary.isLoading}
            isEmpty={!summary.isLoading && !hasByType}
            noDataLabel={t("dashboard.noData")}
          >
            <JobsByTypePie data={byType} />
          </ChartCard>
        </Grid>
        <Grid item xs={12} md={8}>
          <ChartCard
            title={t("dashboard.costTrend")}
            isLoading={costTrend.isLoading}
            isEmpty={!costTrend.isLoading && (costTrend.data ?? []).length === 0}
            noDataLabel={t("dashboard.noData")}
          >
            <CostTrendChart data={costTrend.data ?? []} />
          </ChartCard>
        </Grid>
        <Grid item xs={12} md={6}>
          <ChartCard
            title={t("dashboard.pagesByUser")}
            isLoading={pagesByUser.isLoading}
            isEmpty={!pagesByUser.isLoading && (pagesByUser.data ?? []).length === 0}
            noDataLabel={t("dashboard.noData")}
          >
            <PagesByUserChart data={pagesByUser.data ?? []} />
          </ChartCard>
        </Grid>
        <Grid item xs={12} md={6}>
          <ChartCard
            title={t("dashboard.pagesByPrinter")}
            isLoading={pagesByPrinter.isLoading}
            isEmpty={!pagesByPrinter.isLoading && (pagesByPrinter.data ?? []).length === 0}
            noDataLabel={t("dashboard.noData")}
          >
            <PagesByPrinterChart data={pagesByPrinter.data ?? []} />
          </ChartCard>
        </Grid>
      </Grid>
    </>
  );
}
