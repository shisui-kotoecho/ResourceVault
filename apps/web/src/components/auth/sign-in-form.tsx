"use client";

import { Button, Input } from "@rv/ui";
import { isEmailIdentifier } from "@rv/validation";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useI18n } from "@/i18n";
import { AuthShell } from "./auth-shell";

interface AuthErrorPayload {
  readonly message?: string;
  readonly code?: string;
  readonly error?: { readonly message?: string };
}

function extractAuthError(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const record = payload as AuthErrorPayload;
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message;
    }
    if (record.error && typeof record.error.message === "string" && record.error.message.trim()) {
      return record.error.message;
    }
  }
  return fallback;
}

export function SignInForm() {
  const { t } = useI18n();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const trimmedIdentifier = identifier.trim();
    if (!trimmedIdentifier) {
      setError(t("validation.enterIdentifier"));
      return;
    }

    if (
      isEmailIdentifier(trimmedIdentifier) &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedIdentifier)
    ) {
      setError(t("validation.validEmail"));
      return;
    }

    if (!password) {
      setError(t("validation.enterPassword"));
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/sign-in/identifier", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          identifier: trimmedIdentifier,
          password,
        }),
      });

      if (!response.ok) {
        let payload: unknown = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        setError(extractAuthError(payload, t("validation.invalidCredentials")));
        setSubmitting(false);
        return;
      }

      window.location.assign("/");
    } catch {
      setError(t("validation.authServerUnreachable"));
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      title={t("auth.welcomeBack")}
      subtitle={t("auth.signInSubtitle")}
      footer={
        <>
          {t("auth.noAccount")}{" "}
          <Link
            href="/sign-up"
            className="font-medium text-[#FAFAFA] underline-offset-4 hover:underline"
          >
            {t("auth.createAccountLink")}
          </Link>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2.5 text-[12.5px] leading-snug text-[#FDA4AF]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FB7185]" />
            <span>{error}</span>
          </div>
        ) : null}

        <label className="block space-y-1.5">
          <span className="text-[12px] font-medium text-[#D4D4D4]">
            {t("auth.identifierLabel")}
          </span>
          <Input
            id="sign-in-email"
            name="identifier"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            required
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder={t("auth.identifierPlaceholder")}
            disabled={submitting}
          />
        </label>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="sign-in-password"
              className="block text-[12px] font-medium text-[#D4D4D4]"
            >
              {t("auth.passwordLabel")}
            </label>
            <Link
              href="/forgot-password"
              className="text-[11.5px] text-[#8C8C8C] transition-colors hover:text-[#FAFAFA]"
            >
              {t("auth.forgotPassword")}
            </Link>
          </div>
          <div className="relative">
            <Input
              id="sign-in-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("auth.passwordPlaceholder")}
              disabled={submitting}
              className="pr-9"
            />
            <button
              type="button"
              aria-label={showPassword ? t("auth.hidePassword") : t("auth.showPassword")}
              onClick={() => setShowPassword((prev) => !prev)}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[#737373] transition-colors hover:text-[#FAFAFA]"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <Button
          type="submit"
          disabled={submitting}
          className="mt-1 h-9 w-full rounded-lg bg-[#FAFAFA] text-[13px] font-semibold text-[#0A0A0A] hover:bg-[#E5E5E5]"
        >
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t("auth.signingIn")}</span>
            </>
          ) : (
            <span>{t("auth.signIn")}</span>
          )}
        </Button>
      </form>
    </AuthShell>
  );
}
