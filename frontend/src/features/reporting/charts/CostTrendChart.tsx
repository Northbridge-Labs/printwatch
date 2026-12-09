import { useTranslation } from "react-i18next";
import { LineChart } from "@mui/x-charts/LineChart";
import type { CostTrendPoint } from "@/api/reporting";
import { activeLocale, formatDate, formatNumber } from "@/lib/format";

interface Props {
  data: CostTrendPoint[];
  height?: number;
}

/** Daily cost trend line chart with locale-aware tick and tooltip formatting. */
export default function CostTrendChart({ data, height = 320 }: Props) {
  const { t, i18n } = useTranslation();
  const locale = activeLocale(i18n.language);

  if (data.length === 0) return null;

  return (
    <LineChart
      xAxis={[
        {
          id: "day",
          data: data.map((p) => p.day),
          scaleType: "point",
          label: t("dashboard.axisDay"),
          valueFormatter: (v) => formatDate(String(v), locale),
        },
      ]}
      yAxis={[
        {
          id: "cost",
          scaleType: "linear",
          label: t("dashboard.axisCost"),
          valueFormatter: (v) => formatNumber(v, locale),
        },
      ]}
      series={[
        {
          id: "cost",
          data: data.map((p) => Number(p.cost)),
          label: t("dashboard.seriesCost"),
          area: true,
          valueFormatter: (v) => formatNumber(v, locale),
        },
      ]}
      height={height}
      grid={{ horizontal: true }}
      margin={{ top: 8, bottom: 32, left: 64, right: 16 }}
    />
  );
}
