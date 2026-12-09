"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { normalizeUiLocale, translateMessage, type MessageKey, type UiLocale } from "./messages";

export type { MessageKey, UiLocale };

interface I18nContextValue {
  readonly locale: UiLocale;
  readonly setLocale: (next: string) => void;
  readonly t: (key: MessageKey, params?: Readonly<Record<string, string | number>>) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "en",
  setLocale: () => undefined,
  t: (key, params) => translateMessage("en", key, params),
});

export function I18nProvider({
  initialLocale = "en",
  children,
}: {
  readonly initialLocale?: string;
  readonly children: ReactNode;
}) {
  const [locale, setLocaleState] = useState<UiLocale>(() => normalizeUiLocale(initialLocale));

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem("rv_locale");
      if (stored) {
        setLocaleState(normalizeUiLocale(stored));
      }
    } catch {
      // Ignore storage access errors in restricted contexts
    }
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale: (next: string) => {
        const normalized = normalizeUiLocale(next);
        setLocaleState(normalized);
        try {
          window.localStorage.setItem("rv_locale", normalized);
        } catch {
          // Ignore storage errors
        }
      },
      t: (key, params) => translateMessage(locale, key, params),
    }),
    [locale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
