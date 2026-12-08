import { useState } from "react";
import { useMutation, useQuery, keepPreviousData, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import Alert from "@mui/material/Alert";
import Dialog from "@mui/material/Dialog";
import DialogTitle from "@mui/material/DialogTitle";
import DialogContent from "@mui/material/DialogContent";
import DialogActions from "@mui/material/DialogActions";
import EditIcon from "@mui/icons-material/Edit";
import DeleteIcon from "@mui/icons-material/DeleteOutline";
import AddIcon from "@mui/icons-material/Add";
import {
  DataGrid,
  GridColDef,
  GridPaginationModel,
  type GridRenderCellParams,
} from "@mui/x-data-grid";
import axios from "axios";
import { deletePrinter, listPrinters, type Printer } from "@/api/printers";
import { activeLocale, formatNumber } from "@/lib/format";
import PrinterFormDialog from "./PrinterFormDialog";

const PAGE_SIZE = 25;

function errorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const data: unknown = error.response?.data;
    if (typeof data === "string") return data;
    if (data && typeof data === "object") {
      return Object.entries(data)
        .map(([field, value]) =>
          `${field}: ${Array.isArray(value) ? value.join(", ") : String(value)}`,
        )
        .join("; ");
    }
  }
  return error instanceof Error ? error.message : fallback;
}

export default function PrintersPage() {
  const { t, i18n } = useTranslation();
  const locale = activeLocale(i18n.language);
  const qc = useQueryClient();
  const [page, setPage] = useState(1); // 1-indexed (API)
  const [editing, setEditing] = useState<Printer | null | "new">(null);
  const [deleting, setDeleting] = useState<Printer | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ["printers", page],
    queryFn: () => listPrinters(page),
    placeholderData: keepPreviousData,
  });

  const remove = useMutation({
    mutationFn: (p: Printer) => deletePrinter(p.id),
    onSuccess: () => {
      // If we just removed the last row on a non-first page, step back one page.
      if ((data?.results.length ?? 0) <= 1 && page > 1) setPage(page - 1);
      qc.invalidateQueries({ queryKey: ["printers"] });
      setDeleting(null);
    },
  });

  const columns: GridColDef<Printer>[] = [
    { field: "id", headerName: t("printers.id"), width: 70 },
    { field: "name", headerName: t("printers.name"), minWidth: 200, flex: 1 },
    { field: "model", headerName: t("printers.model"), width: 150 },
    { field: "host", headerName: t("printers.host"), width: 150 },
    { field: "status", headerName: t("printers.status"), width: 110 },
    {
      field: "cost_per_page_bw", headerName: t("printers.bwCost"), width: 110,
      valueFormatter: (v) => formatNumber(v as string | number, locale),
    },
    {
      field: "cost_per_page_color", headerName: t("printers.colorCost"), width: 110,
      valueFormatter: (v) => formatNumber(v as string | number, locale),
    },
    {
      field: "scan_cost_per_page", headerName: t("printers.scanCost"), width: 110,
      valueFormatter: (v) => formatNumber(v as string | number, locale),
    },
    {
      field: "actions",
      headerName: t("common.actions"),
      width: 120,
      sortable: false,
      filterable: false,
      renderCell: (params: GridRenderCellParams<Printer>) => {
        const printer = params.row;
        return (
          <Box sx={{ display: "flex", gap: 0.5 }}>
            <IconButton
              size="small"
              aria-label={t("printers.edit")}
              onClick={() => setEditing(printer)}
            >
              <EditIcon fontSize="small" />
            </IconButton>
            <IconButton
              size="small"
              color="error"
              aria-label={t("printers.delete")}
              onClick={() => setDeleting(printer)}
            >
              <DeleteIcon fontSize="small" />
            </IconButton>
          </Box>
        );
      },
    },
  ];

  return (
    <>
      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={2}>
        <Typography variant="h4">{t("nav.printers")}</Typography>
        <Button
          variant="contained"
          startIcon={<AddIcon />}
          onClick={() => setEditing("new")}
        >
          {t("printers.new")}
        </Button>
      </Stack>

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

      <PrinterFormDialog
        open={editing !== null}
        printer={editing === "new" ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={() => setEditing(null)}
      />

      <Dialog
        open={deleting !== null}
        onClose={() => {
          if (!remove.isPending) setDeleting(null);
        }}
      >
        <DialogTitle>{t("printers.deleteTitle")}</DialogTitle>
        <DialogContent>
          <Typography>
            {deleting
              ? t("printers.deleteConfirm", { name: deleting.name })
              : t("printers.deleteConfirmFallback")}
          </Typography>
          {remove.isError && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {t("printers.couldNotDelete", {
                error: errorMessage(remove.error, t("common.somethingWentWrong")),
              })}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleting(null)} disabled={remove.isPending}>
            {t("common.cancel")}
          </Button>
          <Button
            color="error"
            disabled={remove.isPending}
            onClick={() => deleting && remove.mutate(deleting)}
          >
            {remove.isPending ? t("common.deleting") : t("common.delete")}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
