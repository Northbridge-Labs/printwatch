import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

function errorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const data: unknown = error.response?.data;
    if (typeof data === "string") return data;
    if (data && typeof data === "object") {
      return Object.entries(data).map(([field, value]) =>
        `${field}: ${Array.isArray(value) ? value.join(", ") : String(value)}`,
      ).join("; ");
    }
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}

function validate(form: Form): string | null {
  if (!/^[1-9]\d*$/.test(form.target) || !Number.isSafeInteger(Number(form.target))) {
    return `Select or enter a valid ${form.scope} ID.`;
  }
  if (!/^\d+$/.test(form.pages) || Number(form.pages) > 2147483647) {
    return "Page limit must be a whole number between 0 and 2147483647.";
  }
  if (!/^\d{1,8}(\.\d{1,4})?$/.test(form.cost)) {
    return "Cost limit must be non-negative with at most 8 digits before and 4 after the decimal point.";
  }
  if (!form.from) return "Start date is required.";
  if (form.until && form.until < form.from) return "End date cannot be before start date.";
  return null;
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
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ["quota-rules"], queryFn: listQuotaRules });
  const departments = useQuery({ queryKey: ["quota-departments"], queryFn: listDepartments });
  const users = useQuery({ queryKey: ["quota-users"], queryFn: listKnownUsers });
  const [form, setForm] = useState<Form | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<QuotaRule | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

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
    ? users.data?.find((user) => user.id === rule.user)?.email ?? `User #${rule.user}`
    : departments.data?.find((department) => department.id === rule.department)?.name
      ?? `Department #${rule.department}`;

  return (
    <>
      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={2}>
        <Typography variant="h4">Quota rules</Typography>
        <Button variant="contained" onClick={() => openForm()}>Create rule</Button>
      </Stack>
      <Typography mb={2}>
        Zero means unlimited. Department rules apply per user in the department,
        not as a shared pool.
      </Typography>
      {rules.isLoading && <Typography>Loading quota rules...</Typography>}
      {rules.isError && <Alert severity="error">Could not load quota rules: {errorMessage(rules.error)} <Button onClick={() => rules.refetch()}>Retry</Button></Alert>}
      {rules.data && (
        <TableContainer component={Paper}>
          <Table>
            <TableHead><TableRow>
              <TableCell>Scope</TableCell><TableCell>Target</TableCell><TableCell>Period</TableCell>
              <TableCell>Page limit</TableCell><TableCell>Cost limit</TableCell>
              <TableCell>Active from</TableCell><TableCell>Active until</TableCell><TableCell>Actions</TableCell>
            </TableRow></TableHead>
            <TableBody>
              {rules.data.length === 0 && <TableRow><TableCell colSpan={8}>No quota rules yet.</TableCell></TableRow>}
              {rules.data.map((rule) => (
                <TableRow key={rule.id}>
                  <TableCell>{rule.scope}</TableCell><TableCell>{targetName(rule)}</TableCell>
                  <TableCell>{rule.period}</TableCell>
                  <TableCell>{Number(rule.page_limit) === 0 ? "Unlimited" : rule.page_limit}</TableCell>
                  <TableCell>{Number(rule.cost_limit) === 0 ? "Unlimited" : rule.cost_limit}</TableCell>
                  <TableCell>{rule.active_from}</TableCell><TableCell>{rule.active_until ?? "No end date"}</TableCell>
                  <TableCell>
                    <Button size="small" onClick={() => openForm(rule)}>Edit</Button>
                    <Button size="small" color="error" onClick={() => { remove.reset(); setDeleting(rule); }}>Delete</Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Dialog open={form !== null} onClose={() => { if (!save.isPending) setForm(null); }} fullWidth maxWidth="sm">
        <DialogTitle>{editing === null ? "Create quota rule" : "Edit quota rule"}</DialogTitle>
        {form && <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {validationError && <Alert severity="error">{validationError}</Alert>}
            {save.isError && <Alert severity="error">Could not save rule: {errorMessage(save.error)}</Alert>}
            <TextField select label="Scope" value={form.scope}
              onChange={(e) => setForm({ ...form, scope: e.target.value as QuotaScope, target: "" })}>
              <MenuItem value="user">User</MenuItem><MenuItem value="department">Department</MenuItem>
            </TextField>
            {form.scope === "user" ? (
              <>
                {users.isLoading && <Typography>Loading known users...</Typography>}
                {users.isError && <Alert severity="warning">Could not load known users: {errorMessage(users.error)} <Button onClick={() => users.refetch()}>Retry</Button></Alert>}
                <TextField select label="User" value={users.data?.some((user) => String(user.id) === form.target) ? form.target : ""}
                  onChange={(e) => setForm({ ...form, target: e.target.value })} disabled={!users.data?.length}>
                  {(users.data ?? []).map((user) => <MenuItem key={user.id} value={String(user.id)}>{user.email}{user.username ? ` (${user.username})` : ""} (#{user.id})</MenuItem>)}
                </TextField>
                <TextField label="User ID" value={form.target} type="number" inputProps={{ min: 1, step: 1 }}
                  onChange={(e) => setForm({ ...form, target: e.target.value })}
                  helperText="You can also enter a user ID directly." />
              </>
            ) : (
              <>
                {departments.isLoading && <Typography>Loading departments...</Typography>}
                {departments.isError && <Alert severity="error">Could not load departments: {errorMessage(departments.error)} <Button onClick={() => departments.refetch()}>Retry</Button></Alert>}
                <TextField select label="Department" value={form.target}
                  onChange={(e) => setForm({ ...form, target: e.target.value })}
                  disabled={!departments.data} helperText="The limit applies to each user in this department.">
                  {form.target && !departments.data?.some((department) => String(department.id) === form.target) &&
                    <MenuItem value={form.target}>Department #{form.target}</MenuItem>}
                  {(departments.data ?? []).map((department) => <MenuItem key={department.id} value={String(department.id)}>{department.name}</MenuItem>)}
                </TextField>
                {departments.data?.length === 0 && <Typography>No departments available.</Typography>}
              </>
            )}
            <TextField select label="Period" value={form.period}
              onChange={(e) => setForm({ ...form, period: e.target.value as QuotaPeriod })}>
              <MenuItem value="daily">Daily</MenuItem><MenuItem value="monthly">Monthly</MenuItem>
            </TextField>
            <TextField label="Page limit" type="number" value={form.pages} inputProps={{ min: 0, step: 1 }}
              onChange={(e) => setForm({ ...form, pages: e.target.value })} helperText="0 means unlimited." />
            <TextField label="Cost limit" type="number" value={form.cost} inputProps={{ min: 0, step: "0.0001" }}
              onChange={(e) => setForm({ ...form, cost: e.target.value })} helperText="0 means unlimited; up to four decimal places." />
            <TextField label="Active from" type="date" value={form.from} required InputLabelProps={{ shrink: true }}
              onChange={(e) => setForm({ ...form, from: e.target.value })} />
            <TextField label="Active until" type="date" value={form.until} InputLabelProps={{ shrink: true }}
              onChange={(e) => setForm({ ...form, until: e.target.value })} helperText="Optional; leave blank for no end date." />
          </Stack>
        </DialogContent>}
        <DialogActions>
          <Button onClick={() => setForm(null)} disabled={save.isPending}>Cancel</Button>
          <Button onClick={submit} variant="contained" disabled={save.isPending}>{save.isPending ? "Saving..." : "Save"}</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={deleting !== null} onClose={() => { if (!remove.isPending) setDeleting(null); }}>
        <DialogTitle>Delete quota rule?</DialogTitle>
        <DialogContent>
          <Typography>Delete {deleting ? `${deleting.period} rule for ${targetName(deleting)}` : "this rule"}?</Typography>
          {remove.isError && <Alert severity="error">Could not delete rule: {errorMessage(remove.error)}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleting(null)} disabled={remove.isPending}>Cancel</Button>
          <Button color="error" onClick={() => deleting && remove.mutate(deleting.id)} disabled={remove.isPending}>
            {remove.isPending ? "Deleting..." : "Delete"}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
