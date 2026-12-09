"use client";

import { Button, Input } from "@rv/ui";
import { AlertCircle, CheckCircle2, Eye, EyeOff, Loader2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useI18n } from "@/i18n";
import { AuthShell } from "./auth-shell";

export function ResetPasswordForm() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const initialToken = searchParams.get("token") ?? "";
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    if (!token.trim()) {
      setError(t("validation.resetTokenRequired"));
      return;
    }
    if (newPassword.length < 8) {
      setError(t("validation.passwordMin"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t("validation.passwordsMismatch"));
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          token: token.trim(),
          newPassword,
        }),
      });

      if (!response.ok) {
        let message = t("validation.invalidResetToken");
        try {
          const payload = (await response.json()) as {
            message?: string;
            error?: { message?: string };
          };
          message = payload.message || payload.error?.message || message;
        } catch {
          // Use fallback error message
        }
        setError(message);
        setSubmitting(false);
        return;
      }

      setDone(true);
    } catch {
      setError(t("validation.authServerUnreachable"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      title={t("auth.chooseNewPassword")}
      subtitle={t("auth.resetSubtitle")}
      footer={
        <>
          {t("auth.needFreshLink")}{" "}
          <Link
            href="/forgot-password"
            className="font-medium text-[#FAFAFA] underline-offset-4 hover:underline"
          >
            {t("auth.requestPasswordReset")}
          </Link>
        </>
      }
    >
      {done ? (
        <div className="space-y-4">
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-[#34D399]/30 bg-[#12261F] px-3.5 py-3 text-[12.5px] leading-relaxed text-[#A7F3D0]"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#34D399]" />
            <span>{t("auth.passwordUpdated")}</span>
          </div>
          <Link
            href="/sign-in"
            className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#FAFAFA] text-[13px] font-semibold text-[#0A0A0A] hover:bg-[#E5E5E5]"
          >
            {t("auth.continueToSignIn")}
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

          {!initialToken ? (
            <label className="block space-y-1.5">
              <span className="text-[12px] font-medium text-[#D4D4D4]">
                {t("auth.resetTokenLabel")}
              </span>
              <Input
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={t("auth.resetTokenPlaceholder")}
                required
                disabled={submitting}
              />
            </label>
          ) : null}

          <div className="space-y-1.5">
            <label
              htmlFor="reset-new-password"
              className="block text-[12px] font-medium text-[#D4D4D4]"
            >
              {t("auth.newPasswordLabel")}
            </label>
            <div className="relative">
              <Input
                id="reset-new-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={t("auth.passwordMinPlaceholder")}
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

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("auth.confirmPasswordLabel")}
            </span>
            <Input
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t("auth.confirmPasswordPlaceholder")}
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
                <span>{t("auth.updatingPassword")}</span>
              </>
            ) : (
              <span>{t("auth.updatePassword")}</span>
            )}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}
