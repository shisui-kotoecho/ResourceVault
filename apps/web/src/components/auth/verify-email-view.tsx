"use client";

import { Button, Input } from "@rv/ui";
import { AlertCircle, CheckCircle2, Loader2, MailCheck } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useI18n } from "@/i18n";
import { AuthShell } from "./auth-shell";

export function VerifyEmailView() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const token = searchParams.get("token");

  const [status, setStatus] = useState<"idle" | "verifying" | "verified" | "error">(
    token ? "verifying" : "idle",
  );
  const [message, setMessage] = useState<string | null>(null);
  const [resendEmail, setResendEmail] = useState("");
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setStatus("verifying");

    void fetch(`/api/auth/verify-email?token=${encodeURIComponent(token)}`, {
      method: "GET",
      credentials: "same-origin",
    })
      .then(async (res) => {
        if (cancelled) return;
        if (res.ok) {
          setStatus("verified");
          setMessage(t("auth.emailVerifiedSuccess"));
        } else {
          setStatus("error");
          setMessage(t("auth.emailVerifyInvalid"));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatus("error");
          setMessage(t("auth.emailVerifyFailed"));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token, t]);

  const handleResend = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = resendEmail.trim().toLowerCase();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setMessage(t("validation.validEmail"));
      return;
    }

    setResending(true);
    setMessage(null);
    try {
      const callbackURL = `${window.location.origin}/verify-email`;
      await fetch("/api/auth/send-verification-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email: trimmed, callbackURL }),
      });
      setResent(true);
    } catch {
      setMessage(t("validation.authServerUnreachable"));
    } finally {
      setResending(false);
    }
  };

  return (
    <AuthShell
      title={t("auth.verifyEmail")}
      subtitle={t("auth.verifySubtitle")}
      footer={
        <>
          {t("auth.readyToSignIn")}{" "}
          <Link
            href="/sign-in"
            className="font-medium text-[#FAFAFA] underline-offset-4 hover:underline"
          >
            {t("auth.goToSignIn")}
          </Link>
        </>
      }
    >
      <div className="space-y-4">
        {status === "verifying" ? (
          <div className="flex items-center justify-center gap-2.5 py-6 text-[13px] text-[#D4D4D4]">
            <Loader2 className="h-4 w-4 animate-spin text-[#FAFAFA]" />
            <span>{t("auth.verifyingLink")}</span>
          </div>
        ) : null}

        {status === "verified" ? (
          <>
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-[#34D399]/30 bg-[#12261F] px-3.5 py-3 text-[12.5px] leading-relaxed text-[#A7F3D0]"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#34D399]" />
              <span>{message}</span>
            </div>
            <Link
              href="/"
              className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#FAFAFA] text-[13px] font-semibold text-[#0A0A0A] hover:bg-[#E5E5E5]"
            >
              {t("auth.openVault")}
            </Link>
          </>
        ) : null}

        {status !== "verifying" && status !== "verified" ? (
          <>
            {status === "error" && message ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2.5 text-[12.5px] text-[#FDA4AF]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FB7185]" />
                <span>{message}</span>
              </div>
            ) : null}

            {resent ? (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-lg border border-[#34D399]/30 bg-[#12261F] px-3.5 py-3 text-[12.5px] text-[#A7F3D0]"
              >
                <MailCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#34D399]" />
                <span>{t("auth.verificationResent")}</span>
              </div>
            ) : (
              <form onSubmit={handleResend} className="space-y-3" noValidate>
                <p className="text-[12.5px] leading-relaxed text-[#A3A3A3]">
                  {t("auth.resendPrompt")}
                </p>
                <Input
                  type="email"
                  required
                  value={resendEmail}
                  onChange={(e) => setResendEmail(e.target.value)}
                  placeholder="you@example.com"
                  disabled={resending}
                />
                <Button
                  type="submit"
                  disabled={resending}
                  className="h-9 w-full rounded-lg bg-[#FAFAFA] text-[13px] font-semibold text-[#0A0A0A] hover:bg-[#E5E5E5]"
                >
                  {resending ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t("auth.sending")}</span>
                    </>
                  ) : (
                    <span>{t("auth.resendVerification")}</span>
                  )}
                </Button>
              </form>
            )}
          </>
        ) : null}
      </div>
    </AuthShell>
  );
}
