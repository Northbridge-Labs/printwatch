import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import Paper from "@mui/material/Paper";
import { login, fetchMe } from "@/api/auth";
import { useAuthStore } from "@/store/auth";

export default function LoginPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const { setTokens, setUser } = useAuthStore();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const { access, refresh } = await login(email, password);
      setTokens(access, refresh);
      const me = await fetchMe();
      setUser(me);
      navigate("/");
    } catch {
      setError(t("auth.invalidCredentials"));
    }
  };

  return (
    <Box
      sx={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Paper sx={{ p: 4, maxWidth: 400, width: "100%" }}>
        <Typography variant="h5" mb={2}>{t("auth.loginTitle")}</Typography>
        <form onSubmit={submit}>
          <TextField
            fullWidth label={t("auth.email")} margin="normal"
            value={email} onChange={(e) => setEmail(e.target.value)}
          />
          <TextField
            fullWidth label={t("auth.password")} type="password" margin="normal"
            value={password} onChange={(e) => setPassword(e.target.value)}
          />
          {error && <Typography color="error" mt={1}>{error}</Typography>}
          <Button type="submit" fullWidth variant="contained" sx={{ mt: 2 }}>
            {t("auth.login")}
          </Button>
        </form>
      </Paper>
    </Box>
  );
}
