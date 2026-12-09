import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import ToggleButton from "@mui/material/ToggleButton";
import Box from "@mui/material/Box";
import { DataGrid, GridColDef, GridPaginationModel } from "@mui/x-data-grid";
import { listJobs, Job } from "@/api/jobs";
import { activeLocale, formatDateTime, formatNumber } from "@/lib/format";

const PAGE_SIZE = 25;
const JOB_TYPES = ["print", "scan", "copy"] as const;

export default function JobsPage() {
  const { t, i18n } = useTranslation();
  const locale = activeLocale(i18n.language);
  const [page, setPage] = useState(1); // 1-indexed (API)
  const [types, setTypes] = useState<string[]>([]); // empty = all
  const typeParam = types.length ? types.join(",") : undefined;
  const { data, isLoading } = useQuery({
    queryKey: ["jobs", page, typeParam ?? "all"],
    queryFn: () => listJobs(page, typeParam),
    placeholderData: keepPreviousData,
  });

  const jobTypeLabel = (code: string) => {
    if ((JOB_TYPES as readonly string[]).includes(code)) {
      return t(`jobs.type${code.charAt(0).toUpperCase()}${code.slice(1)}`);
    }
    return code;
  };

  const columns: GridColDef<Job>[] = [
    { field: "id", headerName: t("jobs.id"), width: 70 },
    {
      field: "job_type", headerName: t("jobs.type"), width: 110,
      valueFormatter: (v) => jobTypeLabel(String(v)),
    },
    { field: "source", headerName: t("jobs.source"), width: 110 },
    { field: "user_email", headerName: t("jobs.user"), width: 180 },
    { field: "printer_name", headerName: t("jobs.printer"), width: 160 },
    { field: "document_name", headerName: t("jobs.document"), minWidth: 220, flex: 1 },
    { field: "pages", headerName: t("jobs.pages"), width: 90 },
    { field: "copies", headerName: t("jobs.copies"), width: 90 },
    { field: "color", headerName: t("jobs.color"), width: 80, type: "boolean" },
    {
      field: "cost", headerName: t("jobs.cost"), width: 110,
      valueFormatter: (v) => formatNumber(v as string | number, locale),
    },
    {
      field: "submitted_at", headerName: t("jobs.submitted"), width: 180,
      valueFormatter: (v) => formatDateTime(v as string, locale),
    },
  ];

  return (
    <>
      <Box sx={{ mb: 2, display: "flex", gap: 1, alignItems: "center" }}>
        <ToggleButton
          size="small"
          value="all"
          selected={types.length === 0}
          onClick={() => {
            setTypes([]);
            setPage(1);
          }}
        >
          {t("jobs.filterAll")}
        </ToggleButton>
        <ToggleButtonGroup
          size="small"
          value={types}
          onChange={(_, v) => {
            setTypes(v);
            setPage(1); // reset to first page when filter changes
          }}
        >
          <ToggleButton value="print">{t("jobs.typePrint")}</ToggleButton>
          <ToggleButton value="scan">{t("jobs.typeScan")}</ToggleButton>
          <ToggleButton value="copy">{t("jobs.typeCopy")}</ToggleButton>
        </ToggleButtonGroup>
      </Box>
      <div style={{ height: 600, width: "100%" }}>
        <DataGrid
          rows={data?.results ?? []}
          columns={columns}
          loading={isLoading}
          paginationMode="server"
          rowCount={data?.count ?? 0}
          paginationModel={{ page: page - 1, pageSize: PAGE_SIZE }}
          onPaginationModelChange={(m: GridPaginationModel) => setPage(m.page + 1)}
          pageSizeOptions={[PAGE_SIZE]}
          disableRowSelectionOnClick
        />
      </div>
    </>
  );
}
