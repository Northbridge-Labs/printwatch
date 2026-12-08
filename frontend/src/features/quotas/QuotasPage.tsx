import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import axios from "axios";
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem,
  Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Typography,
} from "@mui/material";
import {
  createQuotaRule, deleteQuotaRule, listDepartments, listKnownUsers, listQuotaRules,
  QuotaPeriod, QuotaRule, QuotaRuleInput, QuotaScope, updateQuotaRule,
} from "@/api/quotas";
import { activeLocale, formatDate } from "@/lib/format";

type Form = {
  scope: QuotaScope;
  target: string;
  period: QuotaPeriod;
  pages: string;
  cost: string;
  from: string;
  until: string;
};

const emptyForm = (): Form => ({
  scope: "user", target: "", period: "monthly", pages: "0", cost: "0", from: "", until: "",
});

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function errorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError(error)) {
    const data: unknown = error.response?.data;
    if (typeof data === "string") return data;
    if (data && typeof data === "object") {
      return Object.entries(data).map(([field, value]) =>
        `${field}: ${Array.isArray(value) ? value.join(", ") : String(value)}`,
      ).join("; ");
    }
  }
  return error instanceof Error ? error.message : fallback;
}

function toInput(form: Form): QuotaRuleInput {
  const target = Number(form.target);
  return {
    scope: form.scope,
    user: form.scope === "user" ? target : null,
    department: form.scope === "department" ? target : null,
    period: form.period,
    page_limit: Number(form.pages),
    cost_limit: form.cost,
    active_from: form.from,
    active_until: form.until || null,
  };
}

export default function QuotasPage() {
  const { t, i18n } = useTranslation();
  const locale = activeLocale(i18n.language);
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ["quota-rules"], queryFn: listQuotaRules });
  const departments = useQuery({ queryKey: ["quota-departments"], queryFn: listDepartments });
  const users = useQuery({ queryKey: ["quota-users"], queryFn: listKnownUsers });
  const [form, setForm] = useState<Form | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<QuotaRule | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const scopeLabel = (code: string) => t(`quotas.scope${cap(code)}`);
  const periodLabel = (code: string) => t(`quotas.period${cap(code)}`);

  const save = useMutation({
    mutationFn: ({ id, input }: { id: number | null; input: QuotaRuleInput }) =>
      id === null ? createQuotaRule(input) : updateQuotaRule(id, input),
    onSuccess: () => {
      setForm(null);
      qc.invalidateQueries({ queryKey: ["quota-rules"] });
    },
  });
  const remove = useMutation({
    mutationFn: deleteQuotaRule,
    onSuccess: () => {
      setDeleting(null);
      qc.invalidateQueries({ queryKey: ["quota-rules"] });
    },
  });

  const validate = (f: Form): string | null => {
    if (!/^[1-9]\d*$/.test(f.target) || !Number.isSafeInteger(Number(f.target))) {
      return t("quotas.validation.invalidScopeId", { scope: scopeLabel(f.scope) });
    }
    if (!/^\d+$/.test(f.pages) || Number(f.pages) > 2147483647) {
      return t("quotas.validation.invalidPageLimit");
    }
    if (!/^\d{1,8}(\.\d{1,4})?$/.test(f.cost)) {
      return t("quotas.validation.invalidCostLimit");
    }
    if (!f.from) return t("quotas.validation.startDateRequired");
    if (f.until && f.until < f.from) return t("quotas.validation.endDateBeforeStart");
    return null;
  };

  const openForm = (rule?: QuotaRule) => {
    setEditing(rule?.id ?? null);
    setValidationError(null);
    save.reset();
    setForm(rule ? {
      scope: rule.scope,
      target: String((rule.scope === "user" ? rule.user : rule.department) ?? ""),
      period: rule.period, pages: String(rule.page_limit), cost: String(rule.cost_limit),
      from: rule.active_from, until: rule.active_until ?? "",
    } : emptyForm());
  };

  const submit = () => {
    if (!form) return;
    const error = validate(form);
    setValidationError(error);
    if (!error) save.mutate({ id: editing, input: toInput(form) });
  };

  const targetName = (rule: QuotaRule) => rule.scope === "user"
    ? users.data?.find((user) => user.id === rule.user)?.email
      ?? t("common.userFallback", { id: rule.user })
    : departments.data?.find((department) => department.id === rule.department)?.name
      ?? t("common.departmentFallback", { id: rule.department });

  const deleteSummary = (rule: QuotaRule) =>
    t("quotas.deleteRuleSummary", { period: periodLabel(rule.period), target: targetName(rule) });

  return (
    <>
      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={2}>
        <Typography variant="h4">{t("quotas.title")}</Typography>
        <Button variant="contained" onClick={() => openForm()}>{t("quotas.createRule")}</Button>
      </Stack>
      <Typography mb={2}>{t("quotas.description")}</Typography>
      {rules.isLoading && <Typography>{t("quotas.loadingRules")}</Typography>}
      {rules.isError && <Alert severity="error">{t("quotas.loadError", { error: errorMessage(rules.error, t("common.somethingWentWrong")) })} <Button onClick={() => rules.refetch()}>{t("common.retry")}</Button></Alert>}
      {rules.data && (
        <TableContainer component={Paper}>
          <Table>
            <TableHead><TableRow>
              <TableCell>{t("quotas.scope")}</TableCell><TableCell>{t("quotas.target")}</TableCell><TableCell>{t("quotas.period")}</TableCell>
              <TableCell>{t("quotas.pageLimit")}</TableCell><TableCell>{t("quotas.costLimit")}</TableCell>
              <TableCell>{t("quotas.activeFrom")}</TableCell><TableCell>{t("quotas.activeUntil")}</TableCell><TableCell>{t("common.actions")}</TableCell>
            </TableRow></TableHead>
            <TableBody>
              {rules.data.length === 0 && <TableRow><TableCell colSpan={8}>{t("quotas.noRules")}</TableCell></TableRow>}
              {rules.data.map((rule) => (
                <TableRow key={rule.id}>
                  <TableCell>{scopeLabel(rule.scope)}</TableCell><TableCell>{targetName(rule)}</TableCell>
                  <TableCell>{periodLabel(rule.period)}</TableCell>
                  <TableCell>{Number(rule.page_limit) === 0 ? t("common.unlimited") : rule.page_limit}</TableCell>
                  <TableCell>{Number(rule.cost_limit) === 0 ? t("common.unlimited") : rule.cost_limit}</TableCell>
                  <TableCell>{formatDate(rule.active_from, locale)}</TableCell><TableCell>{rule.active_until ? formatDate(rule.active_until, locale) : t("common.noEndDate")}</TableCell>
                  <TableCell>
                    <Button size="small" onClick={() => openForm(rule)}>{t("common.edit")}</Button>
                    <Button size="small" color="error" onClick={() => { remove.reset(); setDeleting(rule); }}>{t("common.delete")}</Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Dialog open={form !== null} onClose={() => { if (!save.isPending) setForm(null); }} fullWidth maxWidth="sm">
        <DialogTitle>{editing === null ? t("quotas.createTitle") : t("quotas.editTitle")}</DialogTitle>
        {form && <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {validationError && <Alert severity="error">{validationError}</Alert>}
            {save.isError && <Alert severity="error">{t("quotas.couldNotSave", { error: errorMessage(save.error, t("common.somethingWentWrong")) })}</Alert>}
            <TextField select label={t("quotas.scope")} value={form.scope}
              onChange={(e) => setForm({ ...form, scope: e.target.value as QuotaScope, target: "" })}>
              <MenuItem value="user">{t("quotas.scopeUser")}</MenuItem><MenuItem value="department">{t("quotas.scopeDepartment")}</MenuItem>
            </TextField>
            {form.scope === "user" ? (
              <>
                {users.isLoading && <Typography>{t("quotas.loadingUsers")}</Typography>}
                {users.isError && <Alert severity="warning">{t("quotas.loadUsersError", { error: errorMessage(users.error, t("common.somethingWentWrong")) })} <Button onClick={() => users.refetch()}>{t("common.retry")}</Button></Alert>}
                <TextField select label={t("quotas.userLabel")} value={users.data?.some((user) => String(user.id) === form.target) ? form.target : ""}
                  onChange={(e) => setForm({ ...form, target: e.target.value })} disabled={!users.data?.length}>
                  {(users.data ?? []).map((user) => <MenuItem key={user.id} value={String(user.id)}>{user.email}{user.username ? ` (${user.username})` : ""} (#{user.id})</MenuItem>)}
                </TextField>
                <TextField label={t("quotas.userIdLabel")} value={form.target} type="number" inputProps={{ min: 1, step: 1 }}
                  onChange={(e) => setForm({ ...form, target: e.target.value })}
                  helperText={t("quotas.userIdHelper")} />
              </>
            ) : (
              <>
                {departments.isLoading && <Typography>{t("quotas.loadingDepartments")}</Typography>}
                {departments.isError && <Alert severity="error">{t("quotas.loadDepartmentsError", { error: errorMessage(departments.error, t("common.somethingWentWrong")) })} <Button onClick={() => departments.refetch()}>{t("common.retry")}</Button></Alert>}
                <TextField select label={t("quotas.departmentLabel")} value={form.target}
                  onChange={(e) => setForm({ ...form, target: e.target.value })}
                  disabled={!departments.data} helperText={t("quotas.departmentHelper")}>
                  {form.target && !departments.data?.some((department) => String(department.id) === form.target) &&
                    <MenuItem value={form.target}>{t("quotas.departmentFallbackMenuItem", { id: form.target })}</MenuItem>}
                  {(departments.data ?? []).map((department) => <MenuItem key={department.id} value={String(department.id)}>{department.name}</MenuItem>)}
                </TextField>
                {departments.data?.length === 0 && <Typography>{t("quotas.noDepartments")}</Typography>}
              </>
            )}
            <TextField select label={t("quotas.period")} value={form.period}
              onChange={(e) => setForm({ ...form, period: e.target.value as QuotaPeriod })}>
              <MenuItem value="daily">{t("quotas.periodDaily")}</MenuItem><MenuItem value="monthly">{t("quotas.periodMonthly")}</MenuItem>
            </TextField>
            <TextField label={t("quotas.pageLimit")} type="number" value={form.pages} inputProps={{ min: 0, step: 1 }}
              onChange={(e) => setForm({ ...form, pages: e.target.value })} helperText={t("quotas.pageLimitHelper")} />
            <TextField label={t("quotas.costLimit")} type="number" value={form.cost} inputProps={{ min: 0, step: "0.0001" }}
              onChange={(e) => setForm({ ...form, cost: e.target.value })} helperText={t("quotas.costLimitHelper")} />
            <TextField label={t("quotas.activeFrom")} type="date" value={form.from} required InputLabelProps={{ shrink: true }}
              onChange={(e) => setForm({ ...form, from: e.target.value })} />
            <TextField label={t("quotas.activeUntil")} type="date" value={form.until} InputLabelProps={{ shrink: true }}
              onChange={(e) => setForm({ ...form, until: e.target.value })} helperText={t("quotas.activeUntilHelper")} />
          </Stack>
        </DialogContent>}
        <DialogActions>
          <Button onClick={() => setForm(null)} disabled={save.isPending}>{t("common.cancel")}</Button>
          <Button onClick={submit} variant="contained" disabled={save.isPending}>{save.isPending ? t("common.saving") : t("common.save")}</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={deleting !== null} onClose={() => { if (!remove.isPending) setDeleting(null); }}>
        <DialogTitle>{t("quotas.deleteTitle")}</DialogTitle>
        <DialogContent>
          <Typography>{deleting ? t("quotas.deleteConfirm", { rule: deleteSummary(deleting) }) : t("quotas.deleteConfirmFallback")}</Typography>
          {remove.isError && <Alert severity="error">{t("quotas.couldNotDelete", { error: errorMessage(remove.error, t("common.somethingWentWrong")) })}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleting(null)} disabled={remove.isPending}>{t("common.cancel")}</Button>
          <Button color="error" onClick={() => deleting && remove.mutate(deleting.id)} disabled={remove.isPending}>
            {remove.isPending ? t("common.deleting") : t("common.delete")}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
