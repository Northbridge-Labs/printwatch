import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import axios from "axios";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
} from "@mui/material";
import { createPrinter, updatePrinter, type Printer } from "@/api/printers";
import { listDepartments } from "@/api/quotas";

const STATUSES = ["online", "offline", "error", "unknown"] as const;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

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

type Form = {
  name: string;
  host: string;
  model: string;
  status: string;
  department: string; // "" = none
  cost_per_page_bw: string;
  cost_per_page_color: string;
  scan_cost_per_page: string;
};

const emptyForm = (): Form => ({
  name: "",
  host: "",
  model: "",
  status: "unknown",
  department: "",
  cost_per_page_bw: "0",
  cost_per_page_color: "0",
  scan_cost_per_page: "0",
});

const fromPrinter = (p: Printer): Form => ({
  name: p.name,
  host: p.host,
  model: p.model,
  status: p.status,
  department: p.department == null ? "" : String(p.department),
  cost_per_page_bw: String(p.cost_per_page_bw),
  cost_per_page_color: String(p.cost_per_page_color),
  scan_cost_per_page: String(p.scan_cost_per_page),
});

interface Props {
  open: boolean;
  printer: Printer | null; // null = create
  onClose: () => void;
  onSaved: () => void;
}

export default function PrinterFormDialog({ open, printer, onClose, onSaved }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const departments = useQuery({
    queryKey: ["departments"],
    queryFn: listDepartments,
  });

  const [form, setForm] = useState<Form>(emptyForm());
  const [validationError, setValidationError] = useState<string | null>(null);

  // Sync form state whenever the dialog opens or the target printer changes.
  useEffect(() => {
    if (open) {
      setForm(printer ? fromPrinter(printer) : emptyForm());
      setValidationError(null);
    }
  }, [open, printer]);

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name: form.name,
        host: form.host,
        model: form.model,
        status: form.status,
        department: form.department === "" ? null : Number(form.department),
        cost_per_page_bw: form.cost_per_page_bw,
        cost_per_page_color: form.cost_per_page_color,
        scan_cost_per_page: form.scan_cost_per_page,
      };
      return printer === null
        ? createPrinter(payload)
        : updatePrinter(printer.id, payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["printers"] });
      onSaved();
    },
  });

  const submit = () => {
    if (!form.name.trim()) {
      setValidationError(t("printers.nameRequired"));
      return;
    }
    save.mutate();
  };

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle>
        {printer === null ? t("printers.createTitle") : t("printers.editTitle")}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {validationError && <Alert severity="error">{validationError}</Alert>}
          {save.isError && (
            <Alert severity="error">
              {t("printers.couldNotSave", {
                error: errorMessage(save.error, t("common.somethingWentWrong")),
              })}
            </Alert>
          )}
          <TextField
            label={t("printers.name")}
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
          />
          <TextField
            label={t("printers.model")}
            value={form.model}
            onChange={(e) => set("model", e.target.value)}
          />
          <TextField
            label={t("printers.host")}
            value={form.host}
            onChange={(e) => set("host", e.target.value)}
          />
          <TextField
            select
            label={t("printers.status")}
            value={form.status}
            onChange={(e) => set("status", e.target.value)}
          >
            {STATUSES.map((s) => (
              <MenuItem key={s} value={s}>
                {t(`printers.status${cap(s)}`)}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            label={t("printers.department")}
            value={form.department}
            onChange={(e) => set("department", e.target.value)}
          >
            <MenuItem value="">{t("printers.noDepartment")}</MenuItem>
            {(departments.data ?? []).map((d) => (
              <MenuItem key={d.id} value={String(d.id)}>
                {d.name}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            label={t("printers.bwCost")}
            type="number"
            inputProps={{ min: 0, step: "0.0001" }}
            value={form.cost_per_page_bw}
            onChange={(e) => set("cost_per_page_bw", e.target.value)}
          />
          <TextField
            label={t("printers.colorCost")}
            type="number"
            inputProps={{ min: 0, step: "0.0001" }}
            value={form.cost_per_page_color}
            onChange={(e) => set("cost_per_page_color", e.target.value)}
          />
          <TextField
            label={t("printers.scanCost")}
            type="number"
            inputProps={{ min: 0, step: "0.0001" }}
            value={form.scan_cost_per_page}
            onChange={(e) => set("scan_cost_per_page", e.target.value)}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={save.isPending}>
          {t("common.cancel")}
        </Button>
        <Button onClick={submit} variant="contained" disabled={save.isPending}>
          {save.isPending ? t("common.saving") : t("common.save")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
