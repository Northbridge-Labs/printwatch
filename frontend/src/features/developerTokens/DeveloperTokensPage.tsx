import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import Button from "@mui/material/Button";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Paper from "@mui/material/Paper";
import Alert from "@mui/material/Alert";
import { listTokens, mintToken, revokeToken } from "@/api/developerTokens";
import { activeLocale, formatDateTime } from "@/lib/format";

export default function DeveloperTokensPage() {
  const { t, i18n } = useTranslation();
  const locale = activeLocale(i18n.language);
  const { data } = useQuery({
    queryKey: ["dev-tokens"],
    queryFn: listTokens,
  });
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState("");
  const [minted, setMinted] = useState<string | null>(null);

  const mintMut = useMutation({
    mutationFn: () => mintToken(name, scopes ? scopes.split(",") : []),
    onSuccess: (tok) => {
      setMinted(tok.token);
      setName("");
      setScopes("");
      qc.invalidateQueries({ queryKey: ["dev-tokens"] });
    },
  });

  const revokeMut = useMutation({
    mutationFn: (id: number) => revokeToken(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dev-tokens"] }),
  });

  return (
    <>
      <Typography variant="h4" mb={2}>{t("devTokens.title")}</Typography>
      <TextField
        label={t("devTokens.tokenName")} value={name}
        onChange={(e) => setName(e.target.value)} sx={{ mr: 2 }}
      />
      <TextField
        label={t("devTokens.scopesLabel")} value={scopes}
        onChange={(e) => setScopes(e.target.value)} sx={{ mr: 2 }}
      />
      <Button
        variant="contained"
        onClick={() => mintMut.mutate()}
        disabled={!name}
      >
        {t("devTokens.mint")}
      </Button>
      {minted && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          {t("devTokens.copyWarning")}
          <pre>{minted}</pre>
        </Alert>
      )}
      <TableContainer component={Paper} sx={{ mt: 3 }}>
        <Table>
          <TableHead>
            <TableRow>
              <TableCell>{t("devTokens.id")}</TableCell>
              <TableCell>{t("devTokens.name")}</TableCell>
              <TableCell>{t("devTokens.jti")}</TableCell>
              <TableCell>{t("devTokens.scopes")}</TableCell>
              <TableCell>{t("devTokens.created")}</TableCell>
              <TableCell>{t("devTokens.revoked")}</TableCell>
              <TableCell></TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {(data ?? []).map((tok) => (
              <TableRow key={tok.id}>
                <TableCell>{tok.id}</TableCell>
                <TableCell>{tok.name}</TableCell>
                <TableCell>{tok.jti}</TableCell>
                <TableCell>{tok.scopes.join(", ")}</TableCell>
                <TableCell>{formatDateTime(tok.created_at, locale)}</TableCell>
                <TableCell>{tok.revoked_at ? formatDateTime(tok.revoked_at, locale) : "-"}</TableCell>
                <TableCell>
                  {!tok.revoked_at && (
                    <Button
                      color="error"
                      size="small"
                      onClick={() => revokeMut.mutate(tok.id)}
                    >
                      {t("devTokens.revoke")}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  );
}
