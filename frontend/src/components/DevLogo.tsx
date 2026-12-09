import { useTranslation } from "react-i18next";
import Stack from "@mui/material/Stack";
import Link from "@mui/material/Link";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import alternative_layout_light from "@/assets/alternative_layout_light.png";

export default function DevLogo() {
  const { t } = useTranslation();
  return (
    <Stack
      direction="row"
      spacing={1.5}
      alignItems="center"
      justifyContent="flex-end"
      sx={{ py: 1.5 }}
    >
      <Typography variant="caption" color="text.secondary">
        {t("devLogo.developer")}
      </Typography>
      <Link
        href="https://www.northbridgelabs.com.br"
        target="_blank"
        rel="noopener noreferrer"
        underline="none"
        sx={{ display: "flex", alignItems: "center", lineHeight: 0 }}
      >
        <Box
          component="img"
          src={alternative_layout_light}
          alt="Northbridge Labs"
          loading="lazy"
          decoding="async"
          sx={{ display: "block", height: 48, width: "auto", objectFit: "contain" }}
        />
      </Link>
    </Stack>
  );
}
