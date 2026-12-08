import { useTranslation } from "react-i18next";
import { PieChart } from "@mui/x-charts/PieChart";
import type { Summary } from "@/api/reporting";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

interface Props {
  data: Summary["by_type"];
  height?: number;
}

/** Donut chart of job counts by type, derived from the summary aggregate. */
export default function JobsByTypePie({ data, height = 320 }: Props) {
  const { t } = useTranslation();

  const slices = data.map((b) => ({
    id: b.job_type,
    value: b.count,
    label: t(`jobs.type${cap(b.job_type)}`),
  }));

  if (slices.length === 0) return null;

  return (
    <PieChart
      series={[
        {
          data: slices,
          innerRadius: 55,
          outerRadius: 95,
          paddingAngle: 2,
          arcLabel: "label",
          arcLabelMinAngle: 25,
        },
      ]}
      height={height}
      margin={{ top: 8, bottom: 8, left: 8, right: 8 }}
      slotProps={{
        legend: { direction: "column", position: { vertical: "middle", horizontal: "right" } },
      }}
    />
  );
}
