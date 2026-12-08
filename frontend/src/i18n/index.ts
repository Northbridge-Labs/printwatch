import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import en from "./locales/en.json";
import ptBR from "./locales/pt-BR.json";
import es from "./locales/es.json";

export const SUPPORTED_LOCALES = ["en", "pt-BR", "es"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

/** Map a raw language tag (e.g. navigator.language) to a supported locale. */
export function normalizeLocale(raw: string | undefined): Locale {
  if (!raw) return DEFAULT_LOCALE;
  const lower = raw.toLowerCase();
  if (SUPPORTED_LOCALES.includes(lower as Locale)) return lower as Locale;
  // Match by primary subtag: "pt" / "pt-PT" -> "pt-BR", "es" / "es-MX" -> "es"
  const primary = lower.split("-")[0];
  if (primary === "pt") return "pt-BR";
  if (primary === "es") return "es";
  return DEFAULT_LOCALE;
}

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      "pt-BR": { translation: ptBR },
      es: { translation: es },
    },
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: [...SUPPORTED_LOCALES],
    interpolation: { escapeValue: false },
    detection: {
      order: ["localStorage", "navigator"],
      lookupLocalStorage: "printwatch-locale",
      caches: ["localStorage"],
    },
    react: { useSuspense: false },
  });

// Keep <html lang="..."> in sync with the active language.
function applyDocumentLang(lng: string) {
  document.documentElement.lang = normalizeLocale(lng);
}
applyDocumentLang(i18n.language);
i18n.on("languageChanged", applyDocumentLang);

export default i18n;
