import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

export default function AlertsPage() {
  const { t } = useTranslation();
  return <Typography variant="h4">{t("alerts.comingSoon")}</Typography>;
}
