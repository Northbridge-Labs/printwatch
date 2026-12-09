import { useTranslation } from "react-i18next";
import Select from "@mui/material/Select";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n";

export default function LanguageSwitcher() {
  const { i18n, t } = useTranslation();
  const current = (SUPPORTED_LOCALES as readonly string[]).includes(i18n.language)
    ? (i18n.language as Locale)
    : "en";

  return (
    <Tooltip title={t("language.select")}>
      <Select
        size="small"
        value={current}
        onChange={(e) => i18n.changeLanguage(e.target.value as Locale)}
        sx={{
          mr: 2,
          "& .MuiSelect-select": { py: 0.75, px: 1.5 },
        }}
        variant="standard"
        disableUnderline
      >
        {SUPPORTED_LOCALES.map((lng) => (
          <MenuItem key={lng} value={lng}>
            {t(`language.${lng}`)}
          </MenuItem>
        ))}
      </Select>
    </Tooltip>
  );
}
