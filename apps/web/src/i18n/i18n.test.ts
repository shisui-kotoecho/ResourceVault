import { describe, expect, it } from "vitest";
import {
  EN_MESSAGES,
  MESSAGE_CATALOGS,
  normalizeUiLocale,
  SUPPORTED_UI_LOCALES,
  translateMessage,
  type MessageKey,
} from "./messages";

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{(\w+)\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

describe("Internationalization (5-locale complete catalog parity)", () => {
  it("normalizes browser/setting locale codes and falls back cleanly to English", () => {
    expect(normalizeUiLocale("en-US")).toBe("en");
    expect(normalizeUiLocale("bn-BD")).toBe("bn");
    expect(normalizeUiLocale("es-ES")).toBe("es");
    expect(normalizeUiLocale("fr-FR")).toBe("fr");
    expect(normalizeUiLocale("de-DE")).toBe("de");
    expect(normalizeUiLocale("ja-JP")).toBe("en");
    expect(normalizeUiLocale("")).toBe("en");
    expect(normalizeUiLocale(null)).toBe("en");
  });

  it("enforces 100% key coverage, non-empty strings, and placeholder parity across en, bn, es, fr, de", () => {
    const enKeys = Object.keys(EN_MESSAGES) as MessageKey[];
    expect(enKeys.length).toBeGreaterThanOrEqual(200);

    for (const locale of SUPPORTED_UI_LOCALES) {
      const catalog = MESSAGE_CATALOGS[locale];
      expect(Object.keys(catalog).length).toBe(enKeys.length);

      for (const key of enKeys) {
        const value = catalog[key];
        expect(typeof value, `${locale}.${key} must be a string`).toBe("string");
        expect(value.trim().length, `${locale}.${key} must be non-empty`).toBeGreaterThan(0);

        const expectedPlaceholders = extractPlaceholders(EN_MESSAGES[key]);
        const actualPlaceholders = extractPlaceholders(value);
        expect(actualPlaceholders, `${locale}.${key} placeholder mismatch`).toEqual(
          expectedPlaceholders,
        );
      }
    }
  });

  it("interpolates template parameters cleanly across all locales", () => {
    expect(translateMessage("en", "toast.addedFavorite", { title: "Docs" })).toBe(
      'Added "Docs" to Favorites',
    );
    expect(translateMessage("bn", "toast.addedFavorite", { title: "Docs" })).toContain("Docs");
    expect(translateMessage("es", "dialog.keepMyChanges", { version: 4 })).toContain("v4");
    expect(translateMessage("fr", "settings.membersTitle", { workspace: "Core" })).toContain(
      "Core",
    );
    expect(translateMessage("de", "toolbar.resourceCountPlural", { count: 12 })).toContain("12");
  });
});
