"use client";

import { BUILT_IN_AVATAR_PRESETS, type BuiltInAvatarId, type UserProfileDto } from "@rv/types";
import { Badge, Button, Input, cn } from "@rv/ui";
import {
  AlertCircle,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  Loader2,
  Mail,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { useI18n } from "@/i18n";
import { apiClient, getErrorMessage } from "@/lib/api-client";
import { BuiltInAvatarArtwork, UserAvatar } from "./user-avatar";

export interface ProfileSettingsPanelProps {
  readonly initialProfile: UserProfileDto;
  readonly emailChangedBanner?: boolean;
  readonly onProfileUpdated?: (profile: UserProfileDto) => void;
}

const ALLOWED_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];

function formatFileSizeLimit(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

function formatDateDisplay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function isAllowedAvatarFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  const extOk = ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
  const mimeOk =
    !file.type ||
    file.type === "image/jpeg" ||
    file.type === "image/png" ||
    file.type === "image/webp";
  return extOk && mimeOk;
}

export function ProfileSettingsPanel({
  initialProfile,
  emailChangedBanner = false,
  onProfileUpdated,
}: ProfileSettingsPanelProps) {
  const { t } = useI18n();
  const [profile, setProfile] = useState<UserProfileDto>(initialProfile);

  // Display name & username editing
  const [nameDraft, setNameDraft] = useState(initialProfile.name);
  const [usernameDraft, setUsernameDraft] = useState(initialProfile.username ?? "");
  const [savingName, setSavingName] = useState(false);
  const [nameFeedback, setNameFeedback] = useState<{
    readonly tone: "success" | "error";
    readonly text: string;
  } | null>(null);

  // Avatar upload / preset / removal state
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [selectingPresetId, setSelectingPresetId] = useState<BuiltInAvatarId | null>(null);
  const [removingAvatar, setRemovingAvatar] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [avatarFeedback, setAvatarFeedback] = useState<{
    readonly tone: "success" | "error";
    readonly text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Email change state
  const [newEmailDraft, setNewEmailDraft] = useState("");
  const [requestingEmailChange, setRequestingEmailChange] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<{
    readonly tone: "success" | "error";
    readonly text: string;
  } | null>(null);

  const normalizedUsernameDraft = usernameDraft.trim().toLowerCase();
  const isNameDirty =
    nameDraft.trim() !== profile.name || normalizedUsernameDraft !== (profile.username ?? "");

  const commitProfile = (next: UserProfileDto) => {
    setProfile(next);
    onProfileUpdated?.(next);
  };

  const handleSaveName = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameFeedback({ tone: "error", text: t("profile.nameRequired") });
      return;
    }

    setSavingName(true);
    setNameFeedback(null);
    try {
      const updated = await apiClient.updateProfile({
        name: trimmed,
        ...(normalizedUsernameDraft !== (profile.username ?? "")
          ? { username: normalizedUsernameDraft.length > 0 ? normalizedUsernameDraft : null }
          : {}),
      });
      commitProfile(updated);
      setNameDraft(updated.name);
      setUsernameDraft(updated.username ?? "");
      setNameFeedback({ tone: "success", text: t("profile.profileSaved") });
    } catch (error) {
      setNameFeedback({
        tone: "error",
        text: getErrorMessage(error, t("profile.profileSaveError")),
      });
    } finally {
      setSavingName(false);
    }
  };

  const handleCancelName = () => {
    setNameDraft(profile.name);
    setUsernameDraft(profile.username ?? "");
    setNameFeedback(null);
  };

  const runAvatarUpload = async (file: File) => {
    setAvatarFeedback(null);

    if (!isAllowedAvatarFile(file)) {
      setAvatarFeedback({ tone: "error", text: t("profile.avatarInvalidType") });
      return;
    }
    if (file.size === 0) {
      setAvatarFeedback({ tone: "error", text: t("profile.avatarEmpty") });
      return;
    }
    if (file.size > profile.maxAvatarBytes) {
      setAvatarFeedback({
        tone: "error",
        text: t("profile.avatarTooLarge", { max: formatFileSizeLimit(profile.maxAvatarBytes) }),
      });
      return;
    }

    setUploadingAvatar(true);
    setUploadProgress(5);
    try {
      const updated = await apiClient.uploadAvatar(file, (pct) => {
        setUploadProgress(Math.max(5, pct));
      });
      commitProfile(updated);
      setAvatarFeedback({ tone: "success", text: t("profile.avatarUploaded") });
    } catch (error) {
      setAvatarFeedback({
        tone: "error",
        text: getErrorMessage(error, t("profile.avatarUploadError")),
      });
    } finally {
      setUploadingAvatar(false);
      setUploadProgress(0);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      void runAvatarUpload(file);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void runAvatarUpload(file);
    }
  };

  const handleSelectPreset = async (presetId: BuiltInAvatarId) => {
    if (profile.avatarType === "preset" && profile.avatarPresetId === presetId) {
      return;
    }
    setSelectingPresetId(presetId);
    setAvatarFeedback(null);
    try {
      const updated = await apiClient.updateProfile({ avatarPresetId: presetId });
      commitProfile(updated);
      setAvatarFeedback({ tone: "success", text: t("profile.avatarPresetSaved") });
    } catch (error) {
      setAvatarFeedback({
        tone: "error",
        text: getErrorMessage(error, t("profile.avatarUploadError")),
      });
    } finally {
      setSelectingPresetId(null);
    }
  };

  const handleRemoveAvatar = async () => {
    if (profile.avatarType === "none") return;
    setRemovingAvatar(true);
    setAvatarFeedback(null);
    try {
      const updated = await apiClient.removeAvatar();
      commitProfile(updated);
      setAvatarFeedback({ tone: "success", text: t("profile.avatarRemoved") });
    } catch (error) {
      setAvatarFeedback({
        tone: "error",
        text: getErrorMessage(error, t("profile.avatarUploadError")),
      });
    } finally {
      setRemovingAvatar(false);
    }
  };

  const handleRequestEmailChange = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newEmailDraft.trim().toLowerCase();
    if (!trimmed) {
      setEmailFeedback({ tone: "error", text: t("profile.emailRequired") });
      return;
    }
    if (trimmed === profile.email.toLowerCase()) {
      setEmailFeedback({ tone: "error", text: t("profile.emailMustDiffer") });
      return;
    }

    setRequestingEmailChange(true);
    setEmailFeedback(null);
    try {
      const result = await apiClient.requestEmailChange(trimmed);
      setNewEmailDraft("");
      setEmailFeedback({ tone: "success", text: result.message });
    } catch (error) {
      setEmailFeedback({
        tone: "error",
        text: getErrorMessage(error, t("profile.emailChangeError")),
      });
    } finally {
      setRequestingEmailChange(false);
    }
  };

  return (
    <div className="space-y-6">
      {emailChangedBanner ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-[#22C55E]/30 bg-[#22C55E]/10 px-4 py-3 text-[13px] text-[#86EFAC]"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t("profile.emailChangeConfirmed")}</span>
        </div>
      ) : null}

      {/* Account Overview Card */}
      <section className="rounded-xl border border-[#222222] bg-[#141414] p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <UserAvatar
              name={profile.name}
              email={profile.email}
              avatarType={profile.avatarType}
              avatarPresetId={profile.avatarPresetId}
              avatarUrl={profile.avatarUrl}
              size="xl"
              className="border-[#383838] shadow-md"
            />
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-[18px] font-semibold text-[#FAFAFA]">
                  {profile.name}
                </h2>
                <Badge tone={profile.emailVerified ? "emerald" : "amber"} size="card">
                  {profile.emailVerified ? t("profile.verified") : t("profile.unverified")}
                </Badge>
              </div>
              <p className="truncate text-[13px] text-[#A3A3A3]">{profile.email}</p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-[12px] text-[#737373]">
                <span className="inline-flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5" />
                  <span>
                    {t("profile.memberSince")} {formatDateDisplay(profile.createdAt)}
                  </span>
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={uploadingAvatar || removingAvatar}
              onClick={() => fileInputRef.current?.click()}
            >
              <Camera className="h-3.5 w-3.5" />
              <span>
                {profile.avatarType === "upload"
                  ? t("profile.changePicture")
                  : t("profile.uploadPicture")}
              </span>
            </Button>
            {profile.avatarType !== "none" ? (
              <Button
                type="button"
                variant="ghost"
                disabled={uploadingAvatar || removingAvatar}
                onClick={handleRemoveAvatar}
                className="text-[#FCA5A5] hover:bg-[#EF4444]/10 hover:text-[#FCA5A5]"
              >
                {removingAvatar ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>{t("profile.removePicture")}</span>
              </Button>
            ) : null}
          </div>
        </div>
      </section>

      {/* Avatar Upload & Built-in Avatar Selection */}
      <section className="space-y-5 rounded-xl border border-[#222222] bg-[#141414] p-5 sm:p-6">
        <div className="space-y-1">
          <h3 className="text-[15px] font-semibold text-[#FAFAFA]">{t("profile.avatarSection")}</h3>
          <p className="text-[12.5px] text-[#8C8C8C]">
            {t("profile.avatarSectionDesc", { max: formatFileSizeLimit(profile.maxAvatarBytes) })}
          </p>
        </div>

        {/* Upload Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          className={cn(
            "flex flex-col items-center justify-between gap-3 rounded-xl border border-dashed px-4 py-4 transition-colors sm:flex-row",
            isDragOver
              ? "border-[#3B82F6] bg-[#3B82F6]/10"
              : "border-[#2F2F2F] bg-[#101010] hover:border-[#404040]",
          )}
        >
          <div className="flex items-center gap-3 text-left">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#2A2A2A] bg-[#181818] text-[#A3A3A3]">
              <Upload className="h-4 w-4" />
            </span>
            <div>
              <p className="text-[13px] font-medium text-[#E5E5E5]">
                {t("profile.avatarDropHint")}
              </p>
              <p className="text-[11.5px] text-[#737373]">
                {t("profile.avatarFormatsHint", {
                  max: formatFileSizeLimit(profile.maxAvatarBytes),
                })}
              </p>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            aria-label={t("profile.uploadPicture")}
            onChange={handleFileChange}
            className="hidden"
          />
          <Button
            type="button"
            variant="secondary"
            disabled={uploadingAvatar}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploadingAvatar ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            <span>{t("profile.chooseImage")}</span>
          </Button>
        </div>

        {/* Upload Progress Bar (native <progress> for strict zero-inline-style CSP compliance) */}
        {uploadingAvatar ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px] text-[#A3A3A3]">
              <span>{t("profile.uploadingAvatar")}</span>
              <span>{uploadProgress}%</span>
            </div>
            <progress
              value={uploadProgress}
              max={100}
              aria-label={t("profile.uploadingAvatar")}
              className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-[#222222] [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-[#3B82F6] [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-[#222222] [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-[#3B82F6]"
            />
          </div>
        ) : null}

        {avatarFeedback ? (
          <div
            role={avatarFeedback.tone === "error" ? "alert" : "status"}
            className={cn(
              "flex items-center gap-2 rounded-lg border px-3 py-2 text-[12.5px]",
              avatarFeedback.tone === "error"
                ? "border-[#EF4444]/30 bg-[#EF4444]/10 text-[#FCA5A5]"
                : "border-[#22C55E]/30 bg-[#22C55E]/10 text-[#86EFAC]",
            )}
          >
            {avatarFeedback.tone === "error" ? (
              <AlertCircle className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            )}
            <span>{avatarFeedback.text}</span>
          </div>
        ) : null}

        {/* Built-in Avatars Grid */}
        <div className="space-y-3 pt-1">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#D4D4D4]">
              <Sparkles className="h-3.5 w-3.5 text-[#A78BFA]" />
              <span>{t("profile.builtInAvatars")}</span>
            </span>
            <span className="text-[11.5px] text-[#737373]">{t("profile.builtInAvatarsHint")}</span>
          </div>

          <div
            className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-6"
            role="group"
            aria-label={t("profile.builtInAvatars")}
          >
            {BUILT_IN_AVATAR_PRESETS.map((preset) => {
              const selected =
                profile.avatarType === "preset" && profile.avatarPresetId === preset.id;
              const busy = selectingPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-label={preset.label}
                  aria-pressed={selected}
                  disabled={uploadingAvatar || removingAvatar || selectingPresetId !== null}
                  onClick={() => void handleSelectPreset(preset.id)}
                  className={cn(
                    "group relative flex flex-col items-center gap-1.5 rounded-xl border p-2.5 text-center transition-colors focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none",
                    selected
                      ? "border-[#FAFAFA]/60 bg-[#222222]"
                      : "border-[#242424] bg-[#101010] hover:border-[#3A3A3A] hover:bg-[#191919]",
                  )}
                >
                  <span className="relative h-11 w-11 overflow-hidden rounded-full border border-[#323232]">
                    <BuiltInAvatarArtwork presetId={preset.id} />
                    {busy ? (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/60">
                        <Loader2 className="h-4 w-4 animate-spin text-white" />
                      </span>
                    ) : null}
                  </span>
                  <span className="w-full truncate text-[11px] font-medium text-[#D4D4D4]">
                    {preset.label}
                  </span>
                  {selected ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-1.5 right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#FAFAFA] text-[#0A0A0A]"
                    >
                      <Check className="h-2.5 w-2.5" />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Display Name Form */}
        <form
          onSubmit={handleSaveName}
          className="space-y-4 rounded-xl border border-[#222222] bg-[#141414] p-5 sm:p-6"
        >
          <div className="space-y-1">
            <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
              {t("profile.displayNameSection")}
            </h3>
            <p className="text-[12.5px] text-[#8C8C8C]">{t("profile.displayNameDesc")}</p>
          </div>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("profile.displayNameLabel")}
            </span>
            <Input
              value={nameDraft}
              onChange={(e) => {
                setNameDraft(e.target.value);
                setNameFeedback(null);
              }}
              maxLength={100}
              required
              placeholder={t("profile.displayNamePlaceholder")}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("profile.usernameLabel")}
            </span>
            <Input
              value={usernameDraft}
              onChange={(e) => {
                setUsernameDraft(e.target.value);
                setNameFeedback(null);
              }}
              maxLength={30}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder={t("profile.usernamePlaceholder")}
            />
            <p className="text-[11.5px] text-[#737373]">{t("profile.usernameHint")}</p>
          </label>

          {nameFeedback ? (
            <p
              role={nameFeedback.tone === "error" ? "alert" : "status"}
              className={cn(
                "text-[12.5px]",
                nameFeedback.tone === "error" ? "text-[#FCA5A5]" : "text-[#86EFAC]",
              )}
            >
              {nameFeedback.text}
            </p>
          ) : null}

          <div className="flex items-center gap-2 pt-1">
            <Button type="submit" disabled={savingName || !isNameDirty}>
              {savingName ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              <span>{t("common.saveChanges")}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={savingName || !isNameDirty}
              onClick={handleCancelName}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </form>

        {/* Registered Email & Verified Change Form */}
        <form
          onSubmit={handleRequestEmailChange}
          className="space-y-4 rounded-xl border border-[#222222] bg-[#141414] p-5 sm:p-6"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-[#A3A3A3]" />
              <h3 className="text-[15px] font-semibold text-[#FAFAFA]">
                {t("profile.emailSection")}
              </h3>
            </div>
            <p className="text-[12.5px] text-[#8C8C8C]">{t("profile.emailSectionDesc")}</p>
          </div>

          <div className="rounded-lg border border-[#242424] bg-[#101010] px-3.5 py-2.5 text-[12.5px]">
            <div className="text-[11px] font-medium text-[#737373]">
              {t("profile.currentEmail")}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-[#FAFAFA]">{profile.email}</span>
              <span className="inline-flex items-center gap-1 text-[11.5px] text-[#8C8C8C]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#34D399]" />
                {profile.emailVerified ? t("profile.verified") : t("profile.unverified")}
              </span>
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("profile.newEmailLabel")}
            </span>
            <Input
              type="email"
              value={newEmailDraft}
              onChange={(e) => {
                setNewEmailDraft(e.target.value);
                setEmailFeedback(null);
              }}
              placeholder="name@example.com"
              autoComplete="email"
              required
            />
          </label>

          {emailFeedback ? (
            <p
              role={emailFeedback.tone === "error" ? "alert" : "status"}
              className={cn(
                "text-[12.5px]",
                emailFeedback.tone === "error" ? "text-[#FCA5A5]" : "text-[#86EFAC]",
              )}
            >
              {emailFeedback.text}
            </p>
          ) : null}

          <div className="flex items-center gap-2 pt-1">
            <Button type="submit" disabled={requestingEmailChange || !newEmailDraft.trim()}>
              {requestingEmailChange ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              <span>{t("profile.requestEmailChange")}</span>
            </Button>
            {newEmailDraft ? (
              <Button
                type="button"
                variant="ghost"
                disabled={requestingEmailChange}
                onClick={() => {
                  setNewEmailDraft("");
                  setEmailFeedback(null);
                }}
              >
                {t("common.cancel")}
              </Button>
            ) : null}
          </div>
        </form>
      </div>
    </div>
  );
}
