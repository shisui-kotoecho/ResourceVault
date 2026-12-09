"use client";

import { Button, Input } from "@rv/ui";
import { usernameSchema } from "@rv/validation";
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

export function SignUpForm() {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("validation.enterName"));
      return;
    }

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError(t("validation.validEmail"));
      return;
    }

    const trimmedUsername = username.trim().toLowerCase();
    if (trimmedUsername.length > 0) {
      const check = usernameSchema.safeParse(trimmedUsername);
      if (!check.success) {
        setError(check.error.issues[0]?.message ?? t("validation.invalidUsername"));
        return;
      }
    }

    if (password.length < 8) {
      setError(t("validation.passwordMin"));
      return;
    }

    if (password.length > 128) {
      setError(t("validation.passwordMax"));
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          name: trimmedName,
          email: trimmedEmail,
          ...(trimmedUsername ? { username: trimmedUsername } : {}),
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
        setError(extractAuthError(payload, t("validation.createAccountFailed")));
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
      title={t("auth.createYourAccount")}
      subtitle={t("auth.signUpSubtitle")}
      footer={
        <>
          {t("auth.alreadyHaveAccount")}{" "}
          <Link
            href="/sign-in"
            className="font-medium text-[#FAFAFA] underline-offset-4 hover:underline"
          >
            {t("auth.signInLink")}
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
          <span className="text-[12px] font-medium text-[#D4D4D4]">{t("auth.nameLabel")}</span>
          <Input
            id="sign-up-name"
            name="name"
            type="text"
            autoComplete="name"
            autoFocus
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Alex Rivera"
            disabled={submitting}
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-[12px] font-medium text-[#D4D4D4]">{t("auth.emailLabel")}</span>
          <Input
            id="sign-up-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            disabled={submitting}
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-[12px] font-medium text-[#D4D4D4]">{t("auth.usernameLabel")}</span>
          <Input
            id="sign-up-username"
            name="username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={30}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={t("auth.usernamePlaceholder")}
            disabled={submitting}
          />
          <p className="text-[11.5px] text-[#737373]">{t("auth.usernameHint")}</p>
        </label>

        <div className="space-y-1.5">
          <label
            htmlFor="sign-up-password"
            className="block text-[12px] font-medium text-[#D4D4D4]"
          >
            {t("auth.passwordLabel")}
          </label>
          <div className="relative">
            <Input
              id="sign-up-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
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
          <p className="text-[11.5px] text-[#737373]">{t("auth.passwordMinHint")}</p>
        </div>

        <Button
          type="submit"
          disabled={submitting}
          className="mt-1 h-9 w-full rounded-lg bg-[#FAFAFA] text-[13px] font-semibold text-[#0A0A0A] hover:bg-[#E5E5E5]"
        >
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t("auth.creatingAccount")}</span>
            </>
          ) : (
            <span>{t("auth.createAccount")}</span>
          )}
        </Button>
      </form>
    </AuthShell>
  );
}
