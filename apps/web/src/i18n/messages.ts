import { BN_MESSAGES } from "./locales/bn";
import { DE_MESSAGES } from "./locales/de";
import { EN_MESSAGES, type MessageCatalog, type MessageKey } from "./locales/en";
import { ES_MESSAGES } from "./locales/es";
import { FR_MESSAGES } from "./locales/fr";

export { EN_MESSAGES, type MessageCatalog, type MessageKey };

export const SUPPORTED_UI_LOCALES = ["en", "bn", "es", "fr", "de"] as const;
export type UiLocale = (typeof SUPPORTED_UI_LOCALES)[number];

export const MESSAGE_CATALOGS: Record<UiLocale, MessageCatalog> = {
  en: EN_MESSAGES,
  bn: BN_MESSAGES,
  es: ES_MESSAGES,
  fr: FR_MESSAGES,
  de: DE_MESSAGES,
};

export function normalizeUiLocale(raw?: string | null): UiLocale {
  if (!raw) return "en";
  const prefix = raw.trim().toLowerCase().split("-")[0] ?? "en";
  if ((SUPPORTED_UI_LOCALES as readonly string[]).includes(prefix)) {
    return prefix as UiLocale;
  }
  return "en";
}

export function translateMessage(
  locale: UiLocale,
  key: MessageKey,
  params?: Readonly<Record<string, string | number>>,
): string {
  const template = MESSAGE_CATALOGS[locale]?.[key] ?? EN_MESSAGES[key];
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (_match, name: string) =>
    params[name] !== undefined ? String(params[name]) : `{${name}}`,
  );
}
