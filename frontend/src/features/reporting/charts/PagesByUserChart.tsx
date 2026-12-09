import { useTranslation } from "react-i18next";
import { BarChart } from "@mui/x-charts/BarChart";
import type { PagesByUser } from "@/api/reporting";
import { activeLocale, formatNumber } from "@/lib/format";

interface Props {
  data: PagesByUser[];
  height?: number;
  limit?: number;
}

/** Horizontal bar chart of top users by page count. */
export default function PagesByUserChart({ data, height = 360, limit = 10 }: Props) {
  const { t, i18n } = useTranslation();
  const locale = activeLocale(i18n.language);

  const top = [...data]
    .sort((a, b) => b.pages - a.pages)
    .slice(0, limit);

  if (top.length === 0) return null;

  return (
    <BarChart
      layout="horizontal"
      yAxis={[
        {
          id: "users",
          data: top.map((u) => u.user__email),
          scaleType: "band",
        },
      ]}
      xAxis={[
        {
          id: "pages",
          scaleType: "linear",
          label: t("dashboard.axisPages"),
          valueFormatter: (v) => formatNumber(v, locale),
        },
      ]}
      series={[
        {
          id: "pages",
          data: top.map((u) => u.pages),
          label: t("dashboard.seriesPages"),
          valueFormatter: (v) => formatNumber(v, locale),
        },
      ]}
      height={height}
      grid={{ vertical: true }}
      margin={{ top: 8, bottom: 32, left: 120, right: 16 }}
    />
  );
}
