"use client";

import { Button, Input } from "@rv/ui";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useI18n } from "@/i18n";
import { AuthShell } from "./auth-shell";

export function ForgotPasswordForm() {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError(t("validation.validEmail"));
      return;
    }

    setSubmitting(true);
    try {
      const redirectTo = `${window.location.origin}/reset-password`;
      const response = await fetch("/api/auth/request-password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email: trimmedEmail, redirectTo }),
      });

      if (!response.ok && response.status === 429) {
        setError(t("validation.tooManyRequests"));
        setSubmitting(false);
        return;
      }

      setSent(true);
    } catch {
      setError(t("validation.authServerUnreachable"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      title={t("auth.resetPassword")}
      subtitle={t("auth.forgotSubtitle")}
      footer={
        <>
          {t("auth.rememberedPassword")}{" "}
          <Link
            href="/sign-in"
            className="font-medium text-[#FAFAFA] underline-offset-4 hover:underline"
          >
            {t("auth.backToSignIn")}
          </Link>
        </>
      }
    >
      {sent ? (
        <div className="space-y-4">
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-[#34D399]/30 bg-[#12261F] px-3.5 py-3 text-[12.5px] leading-relaxed text-[#A7F3D0]"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#34D399]" />
            <span>{t("auth.resetSentMessage", { email: email.trim() })}</span>
          </div>
          <Link
            href="/sign-in"
            className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#FAFAFA] text-[13px] font-semibold text-[#0A0A0A] hover:bg-[#E5E5E5]"
          >
            {t("auth.returnToSignIn")}
          </Link>
        </div>
      ) : (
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
            <span className="text-[12px] font-medium text-[#D4D4D4]">{t("auth.emailLabel")}</span>
            <Input
              id="forgot-email"
              name="email"
              type="email"
              autoComplete="email"
              autoFocus
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              disabled={submitting}
            />
          </label>

          <Button
            type="submit"
            disabled={submitting}
            className="mt-1 h-9 w-full rounded-lg bg-[#FAFAFA] text-[13px] font-semibold text-[#0A0A0A] hover:bg-[#E5E5E5]"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{t("auth.sendingLink")}</span>
              </>
            ) : (
              <span>{t("auth.sendResetLink")}</span>
            )}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}
