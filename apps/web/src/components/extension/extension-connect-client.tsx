"use client";

import type {
  ApiErrorEnvelope,
  ApiSuccessEnvelope,
  ApiTokenDto,
  CreatedApiTokenDto,
  PermissionScope,
  WorkspaceDto,
  WorkspaceRole,
} from "@rv/types";
import { Badge, Button, Input, cn, type TagTone } from "@rv/ui";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Globe,
  KeyRound,
  Loader2,
  Puzzle,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

interface CurrentUserSummary {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

export interface ExtensionConnectClientProps {
  readonly currentUser: CurrentUserSummary;
  readonly workspaces: readonly WorkspaceDto[];
  readonly initialLoadError?: string | null;
}

type ScopePresetId = "read_save" | "read_only";
type ExpiryOption = 30 | 90 | 365 | null;

interface ScopePresetDefinition {
  readonly id: ScopePresetId;
  readonly label: string;
  readonly badge: string;
  readonly description: string;
  readonly requiresWriteRole: boolean;
  readonly scopes: readonly PermissionScope[];
}

const SCOPE_PRESETS: readonly ScopePresetDefinition[] = [
  {
    id: "read_save",
    label: "Read & Save",
    badge: "Recommended",
    description:
      "Save pages and highlighted text, detect duplicate URLs, edit metadata, favorite items, and create tags inline.",
    requiresWriteRole: true,
    scopes: ["resources:read", "resources:write", "collections:read", "tags:read", "tags:write"],
  },
  {
    id: "read_only",
    label: "Read Only",
    badge: "Least Privilege",
    description:
      "Detect already-saved URLs and sync your collections and tags. All write and delete operations are blocked.",
    requiresWriteRole: false,
    scopes: ["resources:read", "collections:read", "tags:read"],
  },
];

const EXPIRY_OPTIONS: readonly { readonly label: string; readonly value: ExpiryOption }[] = [
  { label: "30 days", value: 30 },
  { label: "90 days", value: 90 },
  { label: "365 days", value: 365 },
  { label: "No expiry", value: null },
];

const ROLE_BADGE_TONE: Record<WorkspaceRole, TagTone> = {
  owner: "purple",
  admin: "blue",
  editor: "emerald",
  viewer: "amber",
};

function canWriteInWorkspace(role: WorkspaceRole): boolean {
  return role === "owner" || role === "admin" || role === "editor";
}

function extractApiErrorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    const envelope = payload as Partial<ApiErrorEnvelope>;
    const message = envelope.error?.message;
    if (typeof message === "string" && message.trim().length > 0) {
      return message;
    }
  }
  return fallback;
}

function formatDateLabel(iso: string | null): string {
  if (!iso) {
    return "Never";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date);
}

function getTokenStatus(token: ApiTokenDto): {
  readonly label: string;
  readonly tone: TagTone;
  readonly active: boolean;
} {
  if (token.revokedAt) {
    return { label: "Revoked", tone: "rose", active: false };
  }
  if (token.expiresAt && new Date(token.expiresAt).getTime() <= Date.now()) {
    return { label: "Expired", tone: "amber", active: false };
  }
  return { label: "Active", tone: "emerald", active: true };
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand below when clipboard permissions are restricted.
    }
  }

  if (typeof document === "undefined") {
    return false;
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();

  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

export function ExtensionConnectClient({
  currentUser,
  workspaces,
  initialLoadError = null,
}: ExtensionConnectClientProps) {
  const defaultWorkspace = useMemo(
    () => workspaces.find((ws) => ws.type === "personal") ?? workspaces[0] ?? null,
    [workspaces],
  );

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(
    defaultWorkspace?.id ?? "",
  );
  const [deviceLabel, setDeviceLabel] = useState<string>("Browser Extension");
  const [scopePreset, setScopePreset] = useState<ScopePresetId>(() =>
    defaultWorkspace && !canWriteInWorkspace(defaultWorkspace.role) ? "read_only" : "read_save",
  );
  const [expiresInDays, setExpiresInDays] = useState<ExpiryOption>(90);

  const [serverOrigin, setServerOrigin] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(initialLoadError);
  const [createdToken, setCreatedToken] = useState<CreatedApiTokenDto | null>(null);
  const [copiedField, setCopiedField] = useState<"token" | "origin" | null>(null);

  const [tokens, setTokens] = useState<ApiTokenDto[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(false);
  const [tokensError, setTokensError] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const selectedWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId) ?? null,
    [workspaces, selectedWorkspaceId],
  );

  const isViewerRole = selectedWorkspace ? !canWriteInWorkspace(selectedWorkspace.role) : true;
  const effectivePreset: ScopePresetId = isViewerRole ? "read_only" : scopePreset;
  const activePresetDefinition = useMemo(
    () => SCOPE_PRESETS.find((preset) => preset.id === effectivePreset) ?? SCOPE_PRESETS[1]!,
    [effectivePreset],
  );

  useEffect(() => {
    if (typeof window !== "undefined") {
      setServerOrigin(window.location.origin);
    }
  }, []);

  const fetchTokens = useCallback(async (workspaceId: string, signal?: AbortSignal) => {
    if (!workspaceId) {
      setTokens([]);
      return;
    }

    setLoadingTokens(true);
    setTokensError(null);
    try {
      const response = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tokens`, {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal,
      });

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (!signal?.aborted) {
          setTokensError(extractApiErrorMessage(payload, "Failed to load extension tokens."));
        }
        return;
      }

      if (!signal?.aborted) {
        const envelope = payload as ApiSuccessEnvelope<ApiTokenDto[]>;
        const list = Array.isArray(envelope?.data) ? envelope.data : [];
        setTokens(list.filter((token) => token.channelHint === "extension"));
      }
    } catch (error) {
      if (signal?.aborted) {
        return;
      }
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      setTokensError("Unable to reach ResourceVault to load existing extension tokens.");
    } finally {
      if (!signal?.aborted) {
        setLoadingTokens(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!selectedWorkspaceId) {
      return;
    }
    const controller = new AbortController();
    void fetchTokens(selectedWorkspaceId, controller.signal);
    return () => {
      controller.abort();
    };
  }, [selectedWorkspaceId, fetchTokens]);

  const handleWorkspaceChange = (nextWorkspaceId: string) => {
    setSelectedWorkspaceId(nextWorkspaceId);
    setCreatedToken(null);
    setConfirmRevokeId(null);
    setFormError(null);
    setStatusNotice(null);

    const nextWorkspace = workspaces.find((ws) => ws.id === nextWorkspaceId);
    if (nextWorkspace && !canWriteInWorkspace(nextWorkspace.role)) {
      setScopePreset("read_only");
    }
  };

  const handleCopy = async (value: string, field: "token" | "origin") => {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopiedField(field);
      setTimeout(() => {
        setCopiedField((current) => (current === field ? null : current));
      }, 2500);
    }
  };

  const handleGenerateToken = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setStatusNotice(null);

    if (!selectedWorkspace) {
      setFormError("Please select a workspace before generating an extension token.");
      return;
    }

    const trimmedName = deviceLabel.trim();
    if (!trimmedName) {
      setFormError('Please enter a device or browser label (for example, "Chrome on Laptop").');
      return;
    }
    if (trimmedName.length > 80) {
      setFormError("Device label must be 80 characters or fewer.");
      return;
    }

    setCreating(true);
    try {
      const response = await fetch(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspace.id)}/tokens`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            name: trimmedName,
            scopes: [...activePresetDefinition.scopes],
            channelHint: "extension",
            expiresInDays,
          }),
        },
      );

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setFormError(
          extractApiErrorMessage(payload, "Failed to generate extension token. Please try again."),
        );
        return;
      }

      const envelope = payload as ApiSuccessEnvelope<CreatedApiTokenDto>;
      if (!envelope?.data?.token || !envelope?.data?.record) {
        setFormError("Server returned an unexpected token response. Please try again.");
        return;
      }

      setCreatedToken(envelope.data);
      setCopiedField(null);
      setStatusNotice(`Created extension token "${envelope.data.record.name}".`);
      setTokens((prev) => [
        envelope.data.record,
        ...prev.filter((item) => item.id !== envelope.data.record.id),
      ]);
    } catch {
      setFormError("Network error while contacting ResourceVault. Please try again.");
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeToken = async (token: ApiTokenDto) => {
    if (!selectedWorkspace) {
      return;
    }

    setRevokingId(token.id);
    setTokensError(null);
    setStatusNotice(null);
    try {
      const response = await fetch(
        `/api/v1/workspaces/${encodeURIComponent(selectedWorkspace.id)}/tokens/${encodeURIComponent(token.id)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        },
      );

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setTokensError(extractApiErrorMessage(payload, "Unable to revoke this extension token."));
        return;
      }

      const revokedAtIso = new Date().toISOString();
      setTokens((prev) =>
        prev.map((item) =>
          item.id === token.id ? { ...item, revokedAt: item.revokedAt ?? revokedAtIso } : item,
        ),
      );
      setConfirmRevokeId(null);
      setStatusNotice(`Revoked extension token "${token.name}".`);

      if (createdToken?.record.id === token.id) {
        setCreatedToken(null);
      }
    } catch {
      setTokensError("Network error while revoking token. Please try again.");
    } finally {
      setRevokingId(null);
    }
  };

  const activeExtensionCount = useMemo(
    () => tokens.filter((token) => getTokenStatus(token).active).length,
    [tokens],
  );

  return (
    <div className="flex min-h-screen w-full flex-col bg-[#171717] p-2 text-[#FAFAFA] sm:p-3">
      <div className="flex flex-1 flex-col rounded-xl border border-[#222222] bg-[#0A0A0A]">
        {/* Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222222] px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-2 rounded-lg border border-[#232323] bg-[#141414] px-2.5 py-1.5 text-[12.5px] font-medium text-[#D4D4D4] transition-colors hover:border-[#383838] hover:bg-[#1C1C1C] hover:text-[#FAFAFA]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Dashboard</span>
            </Link>
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="h-6 w-6 shrink-0 rounded-full bg-gradient-to-br from-[#6366F1] via-[#9333EA] to-[#DDD6FE] shadow-inner"
              />
              <span className="text-[14.5px] font-semibold tracking-[-0.015em] text-[#FAFAFA]">
                ResourceVault
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[12px] text-[#A3A3A3]">
            <span className="hidden sm:inline">Signed in as</span>
            <span className="rounded-md border border-[#232323] bg-[#141414] px-2.5 py-1 font-medium text-[#E5E5E5]">
              {currentUser.email}
            </span>
          </div>
        </header>

        {/* Main Content */}
        <main className="mx-auto w-full max-w-[880px] flex-1 space-y-6 px-4 py-8 sm:px-6">
          {/* Page Intro */}
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#232323] bg-[#141414] px-2.5 py-1 text-[11.5px] font-medium text-[#D4D4D4]">
              <Puzzle className="h-3.5 w-3.5 text-[#A78BFA]" />
              <span>Zero-Password Browser Extension Setup</span>
            </div>
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#FAFAFA] sm:text-[24px]">
              Connect Your Browser Extension
            </h1>
            <p className="max-w-[680px] text-[13.5px] leading-relaxed text-[#8C8C8C]">
              Mint a scoped Personal Access Token for the ResourceVault browser extension. Your
              account password is never requested or stored by the extension—each browser receives a
              dedicated, revocable token scoped to a single workspace.
            </p>
          </div>

          {/* Live Status Announcement */}
          {statusNotice ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center justify-between gap-3 rounded-xl border border-[#34D399]/25 bg-[#12261F] px-4 py-2.5 text-[12.5px] text-[#6EE7B7]"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#34D399]" />
                <span>{statusNotice}</span>
              </div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => setStatusNotice(null)}
                className="rounded p-0.5 text-[#6EE7B7]/80 transition-colors hover:bg-white/10 hover:text-[#FAFAFA]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {/* One-Time Generated Token Reveal Panel */}
          {createdToken ? (
            <section
              aria-label="Generated extension token"
              className="rounded-xl border border-[#34D399]/35 bg-[#141414] p-5 shadow-2xl sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#34D399]/30 bg-[#12261F] text-[#34D399]">
                    <KeyRound className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-[15px] font-semibold text-[#FAFAFA]">
                      Your Extension Token Is Ready
                    </h2>
                    <p className="mt-0.5 text-[12.5px] text-[#A3A3A3]">
                      Device:{" "}
                      <span className="font-medium text-[#FAFAFA]">{createdToken.record.name}</span>
                      {" • "}
                      Workspace:{" "}
                      <span className="font-medium text-[#FAFAFA]">
                        {selectedWorkspace?.name ?? createdToken.record.workspaceId}
                      </span>
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setCreatedToken(null)}
                >
                  Done &amp; Hide Token
                </Button>
              </div>

              <div className="mt-4 flex items-start gap-2 rounded-lg border border-[#F59E0B]/30 bg-[#2B1F11] px-3.5 py-2.5 text-[12px] leading-relaxed text-[#FCD34D]">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" />
                <span>
                  Copy this token now. ResourceVault stores only a one-way SHA-256 hash and will{" "}
                  <strong className="font-semibold text-[#FEF3C7]">never show it again</strong>{" "}
                  after you close or leave this page.
                </span>
              </div>

              {/* Token Value + 1-Click Copy */}
              <div className="mt-4 space-y-3">
                <div className="space-y-1.5">
                  <span className="block text-[11.5px] font-medium tracking-wide text-[#A3A3A3] uppercase">
                    Scoped Extension Token (Shown Once)
                  </span>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <code
                      data-testid="generated-extension-token"
                      className="block flex-1 overflow-x-auto rounded-lg border border-[#2A2A2A] bg-[#0A0A0A] px-3 py-2.5 font-mono text-[12.5px] text-[#6EE7B7] select-all"
                    >
                      {createdToken.token}
                    </code>
                    <Button
                      type="button"
                      onClick={() => void handleCopy(createdToken.token, "token")}
                      className="shrink-0"
                    >
                      {copiedField === "token" ? (
                        <>
                          <Check className="h-4 w-4" />
                          <span>Copied Token</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4" />
                          <span>Copy Token</span>
                        </>
                      )}
                    </Button>
                  </div>
                </div>

                {serverOrigin ? (
                  <div className="space-y-1.5">
                    <span className="block text-[11.5px] font-medium tracking-wide text-[#A3A3A3] uppercase">
                      Server URL
                    </span>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <code className="block flex-1 overflow-x-auto rounded-lg border border-[#232323] bg-[#0A0A0A] px-3 py-2 font-mono text-[12px] text-[#E5E5E5] select-all">
                        {serverOrigin}
                      </code>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleCopy(serverOrigin, "origin")}
                        className="shrink-0"
                      >
                        {copiedField === "origin" ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-[#34D399]" />
                            <span>Copied URL</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Copy URL</span>
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Step-by-Step Instructions */}
              <div className="mt-5 rounded-lg border border-[#232323] bg-[#0F0F0F] p-4">
                <h3 className="text-[12.5px] font-semibold text-[#FAFAFA]">
                  Next Steps to Finish Connecting
                </h3>
                <ol className="mt-2.5 list-decimal space-y-1.5 pl-4 text-[12.5px] leading-relaxed text-[#A3A3A3]">
                  <li>
                    Click the <span className="text-[#E5E5E5]">ResourceVault</span> icon in your
                    browser toolbar (or open the extension{" "}
                    <span className="text-[#E5E5E5]">Options</span> page).
                  </li>
                  <li>
                    Confirm your <span className="text-[#E5E5E5]">Server URL</span> is set to{" "}
                    <code className="rounded bg-[#1A1A1A] px-1.5 py-0.5 font-mono text-[11.5px] text-[#E5E5E5]">
                      {serverOrigin || "your ResourceVault URL"}
                    </code>
                    .
                  </li>
                  <li>
                    Paste the <code className="font-mono text-[#6EE7B7]">rv_live_...</code> token
                    into the Scoped Token field and click{" "}
                    <span className="font-medium text-[#FAFAFA]">Connect</span>.
                  </li>
                  <li>
                    Approve the browser prompt granting optional host access strictly for this
                    server origin. Your token is stored only in device-local{" "}
                    <code className="font-mono text-[#D4D4D4]">storage.local</code> and never synced
                    to cloud browser profiles.
                  </li>
                </ol>
              </div>
            </section>
          ) : null}

          {/* Token Generator Card */}
          <section
            aria-label="Generate extension token"
            className="rounded-xl border border-[#232323] bg-[#141414] p-5 sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#222222] pb-4">
              <div>
                <h2 className="text-[15.5px] font-semibold text-[#FAFAFA]">
                  Generate Extension Token
                </h2>
                <p className="mt-0.5 text-[12.5px] text-[#8C8C8C]">
                  Choose a workspace, device label, least-privilege scope preset, and expiration.
                </p>
              </div>
              <Badge tone="neutral" size="sidebar">
                <ShieldCheck className="h-3 w-3 text-[#34D399]" />
                <span>channelHint: extension</span>
              </Badge>
            </div>

            {workspaces.length === 0 ? (
              <div className="mt-5 flex flex-col items-start gap-3 rounded-lg border border-[#262626] bg-[#0E0E0E] p-4">
                <div className="flex items-start gap-2 text-[13px] text-[#FDA4AF]">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FB7185]" />
                  <span>
                    {formError ??
                      "No workspaces were found for your account. Open the dashboard first to initialize your personal workspace."}
                  </span>
                </div>
                <Button asChild variant="secondary" size="sm">
                  <Link href="/">Return to Dashboard</Link>
                </Button>
              </div>
            ) : (
              <form onSubmit={handleGenerateToken} className="mt-5 space-y-5" noValidate>
                {formError ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3.5 py-2.5 text-[12.5px] leading-snug text-[#FDA4AF]"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FB7185]" />
                    <span>{formError}</span>
                  </div>
                ) : null}

                {/* 1. Workspace Selection */}
                <fieldset className="space-y-2">
                  <legend className="text-[12.5px] font-medium text-[#D4D4D4]">
                    1. Target Workspace
                  </legend>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {workspaces.map((workspace) => {
                      const isSelected = workspace.id === selectedWorkspaceId;
                      return (
                        <button
                          key={workspace.id}
                          type="button"
                          onClick={() => handleWorkspaceChange(workspace.id)}
                          aria-pressed={isSelected}
                          className={cn(
                            "flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none",
                            isSelected
                              ? "border-[#FAFAFA]/60 bg-[#1B1B1B]"
                              : "border-[#262626] bg-[#101010] hover:border-[#383838] hover:bg-[#171717]",
                          )}
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-medium text-[#FAFAFA]">
                              {workspace.name}
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-[#8C8C8C] capitalize">
                              {workspace.type} workspace
                            </div>
                          </div>
                          <Badge tone={ROLE_BADGE_TONE[workspace.role]} size="sidebar">
                            {workspace.role}
                          </Badge>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                {/* 2. Device Label */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="extension-device-label"
                    className="block text-[12.5px] font-medium text-[#D4D4D4]"
                  >
                    2. Device / Browser Label
                  </label>
                  <Input
                    id="extension-device-label"
                    name="deviceLabel"
                    type="text"
                    maxLength={80}
                    required
                    value={deviceLabel}
                    onChange={(event) => setDeviceLabel(event.target.value)}
                    placeholder="e.g. Chrome on Work Laptop, Firefox Home"
                    disabled={creating}
                  />
                  <p className="text-[11.5px] text-[#737373]">
                    Give each browser a recognizable name so you can revoke one device without
                    affecting others.
                  </p>
                </div>

                {/* 3. Least-Privilege Scope Preset */}
                <fieldset className="space-y-2">
                  <legend className="text-[12.5px] font-medium text-[#D4D4D4]">
                    3. Permission Scope Preset
                  </legend>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {SCOPE_PRESETS.map((preset) => {
                      const disabledForRole = preset.requiresWriteRole && isViewerRole;
                      const isSelected = effectivePreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={disabledForRole || creating}
                          aria-pressed={isSelected}
                          onClick={() => setScopePreset(preset.id)}
                          className={cn(
                            "flex flex-col items-start gap-2 rounded-lg border p-3.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none",
                            disabledForRole
                              ? "cursor-not-allowed border-[#232323] bg-[#0F0F0F] opacity-55"
                              : isSelected
                                ? "border-[#FAFAFA]/60 bg-[#1B1B1B]"
                                : "border-[#262626] bg-[#101010] hover:border-[#383838] hover:bg-[#171717]",
                          )}
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="text-[13px] font-semibold text-[#FAFAFA]">
                              {preset.label}
                            </span>
                            <Badge
                              tone={preset.id === "read_save" ? "blue" : "neutral"}
                              size="card"
                            >
                              {preset.badge}
                            </Badge>
                          </div>
                          <p className="text-[12px] leading-relaxed text-[#9A9A9A]">
                            {preset.description}
                          </p>
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {preset.scopes.map((scope) => (
                              <span
                                key={scope}
                                className="rounded bg-[#202020] px-1.5 py-0.5 font-mono text-[10.5px] text-[#D4D4D4]"
                              >
                                {scope}
                              </span>
                            ))}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {isViewerRole && selectedWorkspace ? (
                    <div className="flex items-start gap-2 rounded-lg border border-[#F59E0B]/25 bg-[#2B1F11] px-3 py-2 text-[12px] leading-relaxed text-[#FCD34D]">
                      <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FBBF24]" />
                      <span>
                        Your role in{" "}
                        <strong className="font-medium">{selectedWorkspace.name}</strong> is{" "}
                        <strong className="font-medium">viewer</strong>, so write scopes (
                        <code className="font-mono">resources:write</code>,{" "}
                        <code className="font-mono">tags:write</code>) are disabled. Use{" "}
                        <strong className="font-medium">Read Only</strong> or ask a workspace admin
                        for <strong className="font-medium">editor</strong> access.
                      </span>
                    </div>
                  ) : null}
                </fieldset>

                {/* 4. Optional Expiry */}
                <fieldset className="space-y-2">
                  <legend className="text-[12.5px] font-medium text-[#D4D4D4]">
                    4. Token Expiration
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {EXPIRY_OPTIONS.map((option) => {
                      const isSelected = expiresInDays === option.value;
                      return (
                        <button
                          key={option.label}
                          type="button"
                          disabled={creating}
                          aria-pressed={isSelected}
                          onClick={() => setExpiresInDays(option.value)}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none",
                            isSelected
                              ? "border-[#FAFAFA]/60 bg-[#222222] text-[#FAFAFA]"
                              : "border-[#262626] bg-[#101010] text-[#A3A3A3] hover:border-[#383838] hover:text-[#FAFAFA]",
                          )}
                        >
                          <Clock className="h-3.5 w-3.5" />
                          <span>{option.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                {/* Submit CTA */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#222222] pt-4">
                  <p className="text-[11.5px] text-[#737373]">
                    Effective permissions are always capped by your live workspace role (
                    <code className="font-mono text-[#A3A3A3]">Role ∩ Scopes</code>).
                  </p>
                  <Button type="submit" disabled={creating || !selectedWorkspace}>
                    {creating ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Generating Token...</span>
                      </>
                    ) : (
                      <>
                        <KeyRound className="h-4 w-4" />
                        <span>Generate Extension Token</span>
                      </>
                    )}
                  </Button>
                </div>
              </form>
            )}
          </section>

          {/* Existing Extension Tokens Section */}
          {selectedWorkspace ? (
            <section
              aria-label="Existing extension tokens"
              className="rounded-xl border border-[#232323] bg-[#141414] p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222222] pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-[15.5px] font-semibold text-[#FAFAFA]">
                      Existing Extension Tokens
                    </h2>
                    <Badge tone="neutral" size="card">
                      {activeExtensionCount} active
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-[12.5px] text-[#8C8C8C]">
                    Tokens issued for browser extensions in{" "}
                    <span className="text-[#D4D4D4]">{selectedWorkspace.name}</span>. Revoking a
                    token disconnects that browser immediately.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={loadingTokens}
                  onClick={() => void fetchTokens(selectedWorkspace.id)}
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", loadingTokens && "animate-spin")} />
                  <span>Refresh</span>
                </Button>
              </div>

              {tokensError ? (
                <div
                  role="alert"
                  className="mt-4 flex items-start gap-2 rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3.5 py-2.5 text-[12.5px] text-[#FDA4AF]"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FB7185]" />
                  <span>{tokensError}</span>
                </div>
              ) : null}

              {loadingTokens && tokens.length === 0 ? (
                <div className="mt-5 flex items-center gap-2 text-[13px] text-[#8C8C8C]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading extension tokens...</span>
                </div>
              ) : tokens.length === 0 ? (
                <div className="mt-5 rounded-lg border border-dashed border-[#2A2A2A] bg-[#0E0E0E] px-4 py-6 text-center">
                  <p className="text-[13px] font-medium text-[#D4D4D4]">
                    No browser extension tokens yet
                  </p>
                  <p className="mt-1 text-[12px] text-[#737373]">
                    Generate a token above to connect Chrome, Edge, Brave, Arc, or Firefox to this
                    workspace.
                  </p>
                </div>
              ) : (
                <ul className="mt-4 divide-y divide-[#222222]">
                  {tokens.map((token) => {
                    const status = getTokenStatus(token);
                    const isConfirming = confirmRevokeId === token.id;
                    const isRevoking = revokingId === token.id;

                    return (
                      <li
                        key={token.id}
                        className="flex flex-col gap-3 py-4 first:pt-2 last:pb-1 sm:flex-row sm:items-start sm:justify-between"
                      >
                        <div className="min-w-0 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-[13.5px] font-medium text-[#FAFAFA]">
                              {token.name}
                            </span>
                            <Badge tone={status.tone} size="card">
                              {status.label}
                            </Badge>
                            <code className="rounded bg-[#1E1E1E] px-1.5 py-0.5 font-mono text-[11px] text-[#A3A3A3]">
                              {token.tokenPrefix}••••••••
                            </code>
                          </div>

                          <div className="flex flex-wrap gap-1">
                            {token.scopes.map((scope) => (
                              <span
                                key={scope}
                                className="rounded bg-[#1D1D1D] px-1.5 py-0.5 font-mono text-[10.5px] text-[#B8B8B8]"
                              >
                                {scope}
                              </span>
                            ))}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[#737373]">
                            <span>Created {formatDateLabel(token.createdAt)}</span>
                            <span>
                              Last used:{" "}
                              {token.lastUsedAt ? formatDateLabel(token.lastUsedAt) : "Never"}
                            </span>
                            <span>
                              {token.revokedAt
                                ? `Revoked ${formatDateLabel(token.revokedAt)}`
                                : token.expiresAt
                                  ? `Expires ${formatDateLabel(token.expiresAt)}`
                                  : "No expiry"}
                            </span>
                          </div>
                        </div>

                        {status.active ? (
                          <div className="flex shrink-0 items-center gap-2 self-start">
                            {isConfirming ? (
                              <>
                                <Button
                                  type="button"
                                  variant="destructive"
                                  size="sm"
                                  disabled={isRevoking}
                                  onClick={() => void handleRevokeToken(token)}
                                >
                                  {isRevoking ? (
                                    <>
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      <span>Revoking...</span>
                                    </>
                                  ) : (
                                    <span>Confirm Revoke</span>
                                  )}
                                </Button>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  disabled={isRevoking}
                                  onClick={() => setConfirmRevokeId(null)}
                                >
                                  Cancel
                                </Button>
                              </>
                            ) : (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => setConfirmRevokeId(token.id)}
                                className="text-[#FDA4AF] hover:border-[#FB7185]/40 hover:bg-[#32161E] hover:text-[#FECDD3]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>Revoke</span>
                              </Button>
                            )}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ) : null}

          {/* Footer Security Trust Bar */}
          <footer className="flex flex-wrap items-center justify-center gap-4 pt-2 pb-4 text-[11.5px] text-[#737373]">
            <span className="inline-flex items-center gap-1.5">
              <Globe className="h-3.5 w-3.5" />
              <span>Self-Hosted First</span>
            </span>
            <span aria-hidden="true" className="text-[#2A2A2A]">
              •
            </span>
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Zero Passwords Stored</span>
            </span>
            <span aria-hidden="true" className="text-[#2A2A2A]">
              •
            </span>
            <span className="inline-flex items-center gap-1.5">
              <KeyRound className="h-3.5 w-3.5" />
              <span>Audited as actor_type = &apos;extension&apos;</span>
            </span>
          </footer>
        </main>
      </div>
    </div>
  );
}
