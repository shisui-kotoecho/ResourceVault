"use client";

import type {
  ApiTokenDto,
  AuditLogEntryDto,
  CreatedApiTokenDto,
  PermissionScope,
  ResourceSortOption,
  UserProfileDto,
  UserSettingsDto,
  WorkspaceDto,
  WorkspaceMemberDto,
} from "@rv/types";
import { Badge, Button, Input, cn } from "@rv/ui";
import {
  ArrowLeft,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Puzzle,
  RefreshCw,
  ScrollText,
  Settings2,
  ShieldCheck,
  Trash2,
  User,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ProfileSettingsPanel } from "@/components/profile/profile-settings-panel";
import { UserAvatar } from "@/components/profile/user-avatar";
import { useI18n, type MessageKey } from "@/i18n";
import { apiClient, getErrorMessage } from "@/lib/api-client";

interface SettingsViewProps {
  readonly user: { readonly name: string; readonly email: string };
  readonly initialProfile: UserProfileDto;
  readonly workspaces: readonly WorkspaceDto[];
  readonly initialSettings: UserSettingsDto;
}

type SettingsTab = "profile" | "preferences" | "tokens" | "workspace" | "audit";

const LOCALE_OPTIONS = [
  { code: "en", label: "English (en)" },
  { code: "es", label: "Español (es)" },
  { code: "de", label: "Deutsch (de)" },
  { code: "fr", label: "Français (fr)" },
  { code: "bn", label: "বাংলা (bn)" },
] as const;

const TOKEN_SCOPE_OPTIONS: readonly {
  readonly scope: PermissionScope;
  readonly labelKey: MessageKey;
}[] = [
  { scope: "resources:read", labelKey: "settings.scopeReadResources" },
  { scope: "resources:write", labelKey: "settings.scopeWriteResources" },
  { scope: "resources:delete", labelKey: "settings.scopeDeleteResources" },
  { scope: "collections:write", labelKey: "settings.scopeWriteCollections" },
  { scope: "tags:write", labelKey: "settings.scopeWriteTags" },
  { scope: "export:read", labelKey: "settings.scopeExport" },
];

export function SettingsView({
  user,
  initialProfile,
  workspaces,
  initialSettings,
}: SettingsViewProps) {
  const { setLocale: setAppLocale, t } = useI18n();
  const [profile, setProfile] = useState<UserProfileDto>(initialProfile);
  const [activeTab, setActiveTab] = useState<SettingsTab>("profile");
  const [selectedWsId, setSelectedWsId] = useState<string>(workspaces[0]?.id ?? "");

  // Preferences state
  const [locale, setLocale] = useState(initialSettings.locale);
  const [defaultView, setDefaultView] = useState<"grid" | "list">(initialSettings.defaultView);
  const [defaultSort, setDefaultSort] = useState<ResourceSortOption>(initialSettings.defaultSort);
  const [metadataOptIn, setMetadataOptIn] = useState(initialSettings.metadataFetchOptIn);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsStatus, setPrefsStatus] = useState<string | null>(null);

  // Tokens state
  const [tokens, setTokens] = useState<ApiTokenDto[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [tokenScopes, setTokenScopes] = useState<PermissionScope[]>([
    "resources:read",
    "resources:write",
  ]);
  const [mintingToken, setMintingToken] = useState(false);
  const [mintedToken, setMintedToken] = useState<CreatedApiTokenDto | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);

  // Members state
  const [members, setMembers] = useState<WorkspaceMemberDto[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);

  // Audit log state
  const [auditLogs, setAuditLogs] = useState<AuditLogEntryDto[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditFilter, setAuditFilter] = useState("");

  const activeWorkspace = workspaces.find((ws) => ws.id === selectedWsId) ?? workspaces[0];
  const isAdmin = activeWorkspace?.role === "owner" || activeWorkspace?.role === "admin";

  const loadTokens = async (wsId: string) => {
    if (!wsId) return;
    setLoadingTokens(true);
    setTokenError(null);
    try {
      const res = await fetch(`/api/v1/workspaces/${encodeURIComponent(wsId)}/tokens`, {
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error("Unable to load API tokens.");
      const json = (await res.json()) as { data: ApiTokenDto[] };
      setTokens(json.data ?? []);
    } catch (err) {
      setTokenError(getErrorMessage(err, "Unable to load API tokens."));
    } finally {
      setLoadingTokens(false);
    }
  };

  const loadMembers = async (wsId: string) => {
    if (!wsId) return;
    setLoadingMembers(true);
    try {
      const items = await apiClient.listWorkspaceMembers(wsId);
      setMembers(items);
    } catch {
      setMembers([]);
    } finally {
      setLoadingMembers(false);
    }
  };

  const loadAudit = async (wsId: string) => {
    if (!wsId) return;
    setLoadingAudit(true);
    setAuditError(null);
    try {
      const items = await apiClient.listAuditLogs(wsId, { limit: 100 });
      setAuditLogs(items);
    } catch (err) {
      setAuditLogs([]);
      setAuditError(getErrorMessage(err, t("settings.auditAdminRequired")));
    } finally {
      setLoadingAudit(false);
    }
  };

  useEffect(() => {
    if (!selectedWsId) return;
    if (activeTab === "tokens") void loadTokens(selectedWsId);
    if (activeTab === "workspace") void loadMembers(selectedWsId);
    if (activeTab === "audit") void loadAudit(selectedWsId);
  }, [activeTab, selectedWsId]);

  const handleSavePrefs = async (e: FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    setPrefsStatus(null);
    try {
      const saved = await apiClient.updateUserSettings({
        locale,
        defaultView,
        defaultSort,
        metadataFetchOptIn: metadataOptIn,
      });
      setAppLocale(saved.locale);
      setPrefsStatus(t("settings.preferencesSaved"));
    } catch (err) {
      setPrefsStatus(getErrorMessage(err, t("settings.preferencesError")));
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleMintToken = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedWsId || !tokenName.trim() || tokenScopes.length === 0) return;
    setMintingToken(true);
    setTokenError(null);
    setMintedToken(null);
    try {
      const res = await fetch(`/api/v1/workspaces/${encodeURIComponent(selectedWsId)}/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          name: tokenName.trim(),
          scopes: tokenScopes,
          channelHint: "api",
        }),
      });
      const json = (await res.json()) as {
        data?: CreatedApiTokenDto;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message || "Failed to generate token.");
      }
      setMintedToken(json.data);
      setTokenName("");
      await loadTokens(selectedWsId);
    } catch (err) {
      setTokenError(getErrorMessage(err, "Unable to create API token."));
    } finally {
      setMintingToken(false);
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    if (!selectedWsId) return;
    setTokenError(null);
    try {
      const res = await fetch(
        `/api/v1/workspaces/${encodeURIComponent(selectedWsId)}/tokens/${encodeURIComponent(tokenId)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
        },
      );
      if (!res.ok) throw new Error("Failed to revoke token.");
      await loadTokens(selectedWsId);
    } catch (err) {
      setTokenError(getErrorMessage(err, "Unable to revoke token."));
    }
  };

  const filteredAuditLogs = auditFilter.trim()
    ? auditLogs.filter((entry) => {
        const needle = auditFilter.trim().toLowerCase();
        return (
          entry.action.toLowerCase().includes(needle) ||
          entry.entityType.toLowerCase().includes(needle) ||
          (entry.actorEmail ?? "").toLowerCase().includes(needle) ||
          entry.actorType.toLowerCase().includes(needle)
        );
      })
    : auditLogs;

  return (
    <div className="flex min-h-screen w-full flex-col bg-[#171717] p-2 text-[#FAFAFA] sm:p-3">
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col rounded-xl border border-[#222222] bg-[#0A0A0A] p-5 sm:p-8">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#222222] pb-5">
          <div className="space-y-1">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-[12px] text-[#8C8C8C] transition-colors hover:text-[#FAFAFA]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{t("settings.backToVault")}</span>
            </Link>
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#FAFAFA]">
              {t("settings.title")}
            </h1>
            <div className="flex items-center gap-2 pt-0.5 text-[13px] text-[#8C8C8C]">
              <UserAvatar
                name={profile.name || user.name}
                email={profile.email || user.email}
                avatarType={profile.avatarType}
                avatarPresetId={profile.avatarPresetId}
                avatarUrl={profile.avatarUrl}
                size="xs"
              />
              <span>
                {t("settings.signedInAs")}{" "}
                <span className="text-[#E5E5E5]">{profile.email || user.email}</span>
              </span>
            </div>
          </div>

          {workspaces.length > 0 ? (
            <label className="flex items-center gap-2 text-[12.5px] text-[#A3A3A3]">
              <span>{t("settings.workspaceLabel")}</span>
              <select
                aria-label="Active workspace"
                value={selectedWsId}
                onChange={(e) => setSelectedWsId(e.target.value)}
                className="h-9 rounded-lg border border-[#2A2A2A] bg-[#141414] px-3 text-[13px] text-[#FAFAFA] focus-visible:border-[#404040] focus-visible:outline-none"
              >
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} ({ws.role})
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>

        {/* Navigation Tabs */}
        <div className="mt-5 flex flex-wrap gap-1.5 border-b border-[#222222] pb-4" role="tablist">
          {(
            [
              { id: "profile", label: t("settings.tabProfile"), icon: User },
              { id: "preferences", label: t("settings.tabPreferences"), icon: Settings2 },
              { id: "tokens", label: t("settings.tabTokens"), icon: KeyRound },
              { id: "workspace", label: t("settings.tabWorkspace"), icon: Users },
              { id: "audit", label: t("settings.tabAudit"), icon: ScrollText },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(id)}
                className={cn(
                  "inline-flex items-center gap-2 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors",
                  active
                    ? "bg-[#262626] text-[#FAFAFA]"
                    : "text-[#A3A3A3] hover:bg-[#191919] hover:text-[#FAFAFA]",
                )}
              >
                <Icon className="h-4 w-4" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div className="mt-6 flex-1">
          {activeTab === "profile" ? (
            <ProfileSettingsPanel initialProfile={profile} onProfileUpdated={setProfile} />
          ) : activeTab === "preferences" ? (
            <form
              onSubmit={handleSavePrefs}
              className="max-w-xl space-y-5 rounded-xl border border-[#222222] bg-[#141414] p-6"
            >
              <div className="space-y-1">
                <h2 className="text-[15px] font-semibold text-[#FAFAFA]">
                  {t("settings.userPreferences")}
                </h2>
                <p className="text-[12.5px] text-[#8C8C8C]">{t("settings.userPreferencesDesc")}</p>
              </div>

              <label className="block space-y-1.5">
                <span className="text-[12px] font-medium text-[#D4D4D4]">
                  {t("settings.interfaceLanguage")}
                </span>
                <select
                  aria-label="Interface Language"
                  value={locale}
                  onChange={(e) => setLocale(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-[#2A2A2A] bg-[#101010] px-3 text-[13px] text-[#FAFAFA]"
                >
                  {LOCALE_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5">
                  <span className="text-[12px] font-medium text-[#D4D4D4]">
                    {t("settings.defaultView")}
                  </span>
                  <select
                    aria-label="Default View"
                    value={defaultView}
                    onChange={(e) => setDefaultView(e.target.value as "grid" | "list")}
                    className="flex h-9 w-full rounded-lg border border-[#2A2A2A] bg-[#101010] px-3 text-[13px] text-[#FAFAFA]"
                  >
                    <option value="grid">{t("settings.gridViewOption")}</option>
                    <option value="list">{t("settings.listViewOption")}</option>
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-[12px] font-medium text-[#D4D4D4]">
                    {t("settings.defaultSort")}
                  </span>
                  <select
                    aria-label="Default Sort"
                    value={defaultSort}
                    onChange={(e) => setDefaultSort(e.target.value as ResourceSortOption)}
                    className="flex h-9 w-full rounded-lg border border-[#2A2A2A] bg-[#101010] px-3 text-[13px] text-[#FAFAFA]"
                  >
                    <option value="date_desc">{t("settings.sortNewestFirst")}</option>
                    <option value="date_asc">{t("settings.sortOldestFirst")}</option>
                    <option value="title_asc">{t("settings.sortTitleAZ")}</option>
                    <option value="favorites_first">{t("settings.sortFavoritesFirst")}</option>
                    <option value="type_asc">{t("settings.sortTypeOption")}</option>
                  </select>
                </label>
              </div>

              <label className="flex items-start gap-2.5 text-[13px] text-[#D4D4D4]">
                <input
                  type="checkbox"
                  checked={metadataOptIn}
                  onChange={(e) => setMetadataOptIn(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[#383838] bg-[#101010]"
                />
                <span>{t("settings.metadataOptInLabel")}</span>
              </label>

              <div className="flex items-center gap-3">
                <Button type="submit" disabled={savingPrefs}>
                  {savingPrefs ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t("dialog.saving")}
                    </>
                  ) : (
                    t("settings.savePreferences")
                  )}
                </Button>
                {prefsStatus ? (
                  <span className="text-[12.5px] text-[#A7F3D0]">{prefsStatus}</span>
                ) : null}
              </div>
            </form>
          ) : null}

          {activeTab === "tokens" ? (
            <div className="space-y-5">
              <div className="rounded-xl border border-[#222222] bg-[#141414] p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-[15px] font-semibold text-[#FAFAFA]">
                      {t("settings.createTokenTitle")}
                    </h2>
                    <p className="text-[12.5px] text-[#8C8C8C]">{t("settings.createTokenDesc")}</p>
                  </div>
                  <Link
                    href="/extension/connect"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A2A2A] bg-[#1B1B1B] px-3 py-1.5 text-[12px] font-medium text-[#E5E5E5] hover:border-[#3A3A3A]"
                  >
                    <Puzzle className="h-3.5 w-3.5" />
                    <span>{t("settings.extensionWizard")}</span>
                  </Link>
                </div>

                {tokenError ? (
                  <div
                    role="alert"
                    className="mt-4 rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2 text-[12.5px] text-[#FDA4AF]"
                  >
                    {tokenError}
                  </div>
                ) : null}

                {mintedToken ? (
                  <div className="mt-4 space-y-2 rounded-lg border border-[#34D399]/30 bg-[#12261F] p-4">
                    <div className="text-[12.5px] font-semibold text-[#A7F3D0]">
                      {t("settings.copyTokenWarning")}
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 overflow-x-auto rounded bg-[#0A0A0A] px-3 py-2 font-mono text-[12px] text-[#FAFAFA]">
                        {mintedToken.token}
                      </code>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          void navigator.clipboard?.writeText(mintedToken.token);
                          setCopiedToken(true);
                          setTimeout(() => setCopiedToken(false), 2000);
                        }}
                      >
                        {copiedToken ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{copiedToken ? t("settings.copied") : t("settings.copy")}</span>
                      </Button>
                    </div>
                  </div>
                ) : null}

                <form onSubmit={handleMintToken} className="mt-4 space-y-4">
                  <label className="block space-y-1.5">
                    <span className="text-[12px] font-medium text-[#D4D4D4]">
                      {t("settings.tokenName")}
                    </span>
                    <Input
                      value={tokenName}
                      onChange={(e) => setTokenName(e.target.value)}
                      placeholder={t("settings.tokenNamePlaceholder")}
                      required
                      disabled={mintingToken}
                    />
                  </label>

                  <div className="space-y-1.5">
                    <span className="text-[12px] font-medium text-[#D4D4D4]">
                      {t("settings.scopes")}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {TOKEN_SCOPE_OPTIONS.map(({ scope, labelKey }) => {
                        const checked = tokenScopes.includes(scope);
                        return (
                          <button
                            key={scope}
                            type="button"
                            onClick={() =>
                              setTokenScopes((prev) =>
                                prev.includes(scope)
                                  ? prev.filter((s) => s !== scope)
                                  : [...prev, scope],
                              )
                            }
                            className={cn(
                              "rounded-lg border px-2.5 py-1 text-[12px] transition-colors",
                              checked
                                ? "border-[#FAFAFA]/40 bg-[#262626] text-[#FAFAFA]"
                                : "border-[#262626] bg-[#101010] text-[#A3A3A3]",
                            )}
                          >
                            {t(labelKey)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <Button
                    type="submit"
                    disabled={mintingToken || !tokenName.trim() || tokenScopes.length === 0}
                  >
                    {mintingToken ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t("settings.generating")}
                      </>
                    ) : (
                      t("settings.generateToken")
                    )}
                  </Button>
                </form>
              </div>

              <div className="rounded-xl border border-[#222222] bg-[#141414] p-6">
                <h3 className="text-[14px] font-semibold text-[#FAFAFA]">
                  {t("settings.activePastTokens")}
                </h3>
                {loadingTokens ? (
                  <p className="mt-3 text-[12.5px] text-[#8C8C8C]">{t("settings.loadingTokens")}</p>
                ) : tokens.length === 0 ? (
                  <p className="mt-3 text-[12.5px] text-[#8C8C8C]">{t("settings.noTokens")}</p>
                ) : (
                  <div className="mt-3 space-y-2">
                    {tokens.map((tok) => (
                      <div
                        key={tok.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#242424] bg-[#101010] px-3.5 py-2.5 text-[12.5px]"
                      >
                        <div>
                          <div className="flex items-center gap-2 font-medium text-[#FAFAFA]">
                            <span>{tok.name}</span>
                            <code className="text-[11px] text-[#8C8C8C]">{tok.tokenPrefix}…</code>
                            {tok.revokedAt ? (
                              <Badge tone="rose" size="card">
                                {t("settings.revoked")}
                              </Badge>
                            ) : (
                              <Badge tone="emerald" size="card">
                                {t("settings.active")}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-[#737373]">
                            {t("settings.scopes")}: {tok.scopes.join(", ")}
                          </div>
                        </div>
                        {!tok.revokedAt ? (
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            onClick={() => void handleRevokeToken(tok.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {t("settings.revoke")}
                          </Button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {activeTab === "workspace" ? (
            <div className="rounded-xl border border-[#222222] bg-[#141414] p-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-[15px] font-semibold text-[#FAFAFA]">
                    {t("settings.membersTitle", {
                      workspace: activeWorkspace?.name ?? "Workspace",
                    })}
                  </h2>
                  <p className="text-[12.5px] text-[#8C8C8C]">{t("settings.membersDesc")}</p>
                </div>
                {activeWorkspace ? (
                  <Badge tone="neutral" size="card" className="capitalize">
                    {activeWorkspace.type} · {activeWorkspace.role}
                  </Badge>
                ) : null}
              </div>

              {loadingMembers ? (
                <p className="mt-4 text-[12.5px] text-[#8C8C8C]">{t("settings.loadingMembers")}</p>
              ) : (
                <div className="mt-4 space-y-2">
                  {members.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between rounded-lg border border-[#242424] bg-[#101010] px-3.5 py-2.5 text-[13px]"
                    >
                      <div>
                        <div className="font-medium text-[#FAFAFA]">{m.name}</div>
                        <div className="text-[12px] text-[#8C8C8C]">{m.email}</div>
                      </div>
                      <Badge tone="blue" size="card" className="capitalize">
                        {m.role}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {activeTab === "audit" ? (
            <div className="space-y-4 rounded-xl border border-[#222222] bg-[#141414] p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#34D399]" />
                  <div>
                    <h2 className="text-[15px] font-semibold text-[#FAFAFA]">
                      {t("settings.auditTitle")}
                    </h2>
                    <p className="text-[12px] text-[#8C8C8C]">{t("settings.auditDesc")}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    value={auditFilter}
                    onChange={(e) => setAuditFilter(e.target.value)}
                    placeholder={t("settings.auditFilterPlaceholder")}
                    className="h-8 w-56 text-[12.5px]"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={loadingAudit}
                    onClick={() => void loadAudit(selectedWsId)}
                  >
                    <RefreshCw className={cn("h-3.5 w-3.5", loadingAudit && "animate-spin")} />
                    {t("settings.refresh")}
                  </Button>
                </div>
              </div>

              {!isAdmin && auditError ? (
                <div className="rounded-lg border border-[#F59E0B]/30 bg-[#2C1E10] px-3.5 py-3 text-[12.5px] text-[#FDE68A]">
                  {auditError}
                </div>
              ) : auditError ? (
                <div className="rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3.5 py-3 text-[12.5px] text-[#FDA4AF]">
                  {auditError}
                </div>
              ) : loadingAudit ? (
                <p className="text-[12.5px] text-[#8C8C8C]">{t("settings.loadingAudit")}</p>
              ) : filteredAuditLogs.length === 0 ? (
                <p className="text-[12.5px] text-[#8C8C8C]">{t("settings.noAuditEvents")}</p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-[#242424]">
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead className="border-b border-[#242424] bg-[#101010] text-[#8C8C8C]">
                      <tr>
                        <th className="px-3 py-2 font-medium">{t("settings.colTimestamp")}</th>
                        <th className="px-3 py-2 font-medium">{t("settings.colActor")}</th>
                        <th className="px-3 py-2 font-medium">{t("settings.colChannel")}</th>
                        <th className="px-3 py-2 font-medium">{t("settings.colAction")}</th>
                        <th className="px-3 py-2 font-medium">{t("settings.colEntity")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#202020] bg-[#121212]">
                      {filteredAuditLogs.map((entry) => (
                        <tr key={entry.id} className="hover:bg-[#191919]">
                          <td className="px-3 py-2 whitespace-nowrap text-[#A3A3A3] tabular-nums">
                            {new Date(entry.createdAt).toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-[#E5E5E5]">
                            {entry.actorEmail ?? entry.actorUserId ?? "system"}
                          </td>
                          <td className="px-3 py-2">
                            <Badge
                              tone={
                                entry.actorType === "mcp"
                                  ? "purple"
                                  : entry.actorType === "extension"
                                    ? "cyan"
                                    : "neutral"
                              }
                              size="card"
                            >
                              {entry.actorType}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 font-mono text-[#FAFAFA]">{entry.action}</td>
                          <td className="px-3 py-2 text-[#A3A3A3]">
                            {entry.entityType}
                            {entry.entityId ? ` · ${entry.entityId.slice(0, 8)}…` : ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
