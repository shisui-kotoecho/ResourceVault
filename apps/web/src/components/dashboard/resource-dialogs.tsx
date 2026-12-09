"use client";

import {
  BUILT_IN_RESOURCE_TYPE_SLUGS,
  TAG_TONES,
  type AttachmentDto,
  type BuiltInResourceTypeSlug,
  type FetchedUrlMetadataDto,
  type TagTone,
} from "@rv/types";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  SheetContent,
  Textarea,
  cn,
} from "@rv/ui";
import {
  createCollectionSchema,
  createTagSchema,
  createWorkspaceSchema,
  safeHttpUrlSchema,
  titleSchema,
} from "@rv/validation";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Calendar,
  Download,
  ExternalLink,
  Folder,
  Globe,
  Heart,
  Link2,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { useI18n } from "@/i18n";
import { RESOURCE_TYPE_LABELS } from "../../data/seed-resources";
import { apiClient, getErrorMessage, isVersionConflictError } from "../../lib/api-client";
import { renderCollectionIcon } from "./dashboard-sidebar";
import {
  isSafeHttpUrl,
  type CollectionIconName,
  type DashboardViewCollection,
  type DashboardViewResource,
  type DashboardViewTag,
} from "./dashboard-types";
import { ResourceEmblem } from "./resource-emblem";
import { SafeMarkdown } from "./safe-markdown";

export interface ResourceFormValues {
  readonly title: string;
  readonly url?: string | null;
  readonly description: string;
  readonly notes?: string | null;
  readonly resourceType: BuiltInResourceTypeSlug;
  readonly collectionIds: readonly string[];
  readonly tagIds: readonly string[];
  readonly isFavorite: boolean;
  readonly expectedVersion?: number;
}

export interface ResourceTypeOption {
  readonly slug: BuiltInResourceTypeSlug;
  readonly label: string;
}

interface ConflictBannerState {
  readonly message: string;
  readonly expectedVersion?: number;
  readonly actualVersion?: number;
  readonly serverTitle?: string;
  readonly serverDescription?: string | null;
  readonly serverUpdatedAt?: string;
}

interface ResourceFormDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingResource: DashboardViewResource | null;
  readonly collections: readonly DashboardViewCollection[];
  readonly tags: readonly DashboardViewTag[];
  readonly resourceTypeOptions?: readonly ResourceTypeOption[];
  readonly onSubmit: (values: ResourceFormValues, editingId?: string) => Promise<void>;
  readonly onCreateTagInline?: (name: string, color: TagTone) => Promise<DashboardViewTag>;
  readonly onReloadResource?: (resourceId: string) => Promise<DashboardViewResource | null>;
  readonly onConflictChange?: (hasConflict: boolean) => void;
  readonly onFetchMetadata?: (url: string) => Promise<FetchedUrlMetadataDto>;
}

const DEFAULT_TYPE_OPTIONS: readonly ResourceTypeOption[] = BUILT_IN_RESOURCE_TYPE_SLUGS.map(
  (slug) => ({
    slug,
    label: RESOURCE_TYPE_LABELS[slug],
  }),
);

export function ResourceFormDialog({
  open,
  onOpenChange,
  editingResource,
  collections,
  tags,
  resourceTypeOptions = DEFAULT_TYPE_OPTIONS,
  onSubmit,
  onCreateTagInline,
  onReloadResource,
  onConflictChange,
  onFetchMetadata,
}: ResourceFormDialogProps) {
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [resourceType, setResourceType] = useState<BuiltInResourceTypeSlug>("bookmark");
  const [collectionIds, setCollectionIds] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [isFavorite, setIsFavorite] = useState(false);
  const [expectedVersion, setExpectedVersion] = useState<number>(1);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [fetchingMetadata, setFetchingMetadata] = useState(false);
  const [metadataNotice, setMetadataNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictBannerState | null>(null);

  // Inline new tag creation state
  const [newTagName, setNewTagName] = useState("");
  const [newTagTone, setNewTagTone] = useState<TagTone>("blue");
  const [creatingTag, setCreatingTag] = useState(false);
  const [tagInlineError, setTagInlineError] = useState<string | null>(null);

  const hydrateFromResource = (resource: DashboardViewResource) => {
    setTitle(resource.title);
    setUrl(resource.url ?? "");
    setDescription(resource.description);
    setNotes(resource.notes ?? "");
    setResourceType(resource.resourceType);
    setCollectionIds([...resource.collectionIds]);
    setTagIds([...resource.tagIds]);
    setIsFavorite(resource.isFavorite);
    setExpectedVersion(resource.version);
  };

  useEffect(() => {
    if (!open) return;
    if (editingResource) {
      hydrateFromResource(editingResource);
    } else {
      setTitle("");
      setUrl("");
      setDescription("");
      setNotes("");
      setResourceType("bookmark");
      setCollectionIds([]);
      setTagIds([]);
      setIsFavorite(false);
      setExpectedVersion(1);
    }
    setError(null);
    setMetadataNotice(null);
    setConflict(null);
    setNewTagName("");
    setNewTagTone("blue");
    setTagInlineError(null);
  }, [open, editingResource]);

  useEffect(() => {
    onConflictChange?.(open && conflict !== null);
  }, [open, conflict, onConflictChange]);

  const toggleItem = (list: string[], id: string) =>
    list.includes(id) ? list.filter((item) => item !== id) : [...list, id];

  const handleCreateInlineTag = async () => {
    if (!onCreateTagInline) return;
    const trimmed = newTagName.trim();
    if (!trimmed) {
      setTagInlineError(t("validation.enterTagName"));
      return;
    }

    const parsed = createTagSchema.safeParse({ name: trimmed, color: newTagTone });
    if (!parsed.success) {
      setTagInlineError(parsed.error.issues[0]?.message ?? t("validation.invalidTagName"));
      return;
    }

    const existing = tags.find((t) => t.name.toLowerCase() === trimmed.toLowerCase());
    if (existing) {
      setTagIds((prev) => (prev.includes(existing.id) ? prev : [...prev, existing.id]));
      setNewTagName("");
      setTagInlineError(null);
      return;
    }

    setTagInlineError(null);
    setCreatingTag(true);
    try {
      const created = await onCreateTagInline(parsed.data.name, parsed.data.color);
      setTagIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      setNewTagName("");
    } catch (err) {
      setTagInlineError(getErrorMessage(err, "Could not create tag."));
    } finally {
      setCreatingTag(false);
    }
  };

  const handleReloadLatest = async () => {
    if (!editingResource || !onReloadResource) return;
    setReloading(true);
    setError(null);
    try {
      const latest = await onReloadResource(editingResource.id);
      if (latest) {
        hydrateFromResource(latest);
        setConflict(null);
      } else {
        setError("This resource no longer exists in the workspace.");
      }
    } catch (err) {
      setError(getErrorMessage(err, "Unable to reload the latest version."));
    } finally {
      setReloading(false);
    }
  };

  const handleFetchMetadata = async () => {
    if (!onFetchMetadata) return;
    const trimmed = url.trim();
    const check = safeHttpUrlSchema.safeParse(trimmed);
    if (!check.success) {
      setMetadataNotice(t("validation.validHttpUrlFirst"));
      return;
    }

    setFetchingMetadata(true);
    setMetadataNotice(null);
    try {
      const meta = await onFetchMetadata(check.data);
      if (meta.title && !title.trim()) {
        setTitle(meta.title);
      }
      if (meta.description && !description.trim()) {
        setDescription(meta.description);
      }
      if (!meta.title && !meta.description) {
        setMetadataNotice(t("validation.metadataNone"));
      } else {
        setMetadataNotice(t("validation.metadataFetched"));
      }
    } catch (err) {
      setMetadataNotice(getErrorMessage(err, t("validation.metadataFailed")));
    } finally {
      setFetchingMetadata(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMetadataNotice(null);
    setConflict(null);

    const parsedTitle = titleSchema.safeParse(title);
    if (!parsedTitle.success) {
      setError(parsedTitle.error.issues[0]?.message ?? t("validation.titleRequired"));
      return;
    }

    const trimmedUrl = url.trim();
    if (trimmedUrl) {
      const check = safeHttpUrlSchema.safeParse(trimmedUrl);
      if (!check.success) {
        setError(t("validation.validHttpUrl"));
        return;
      }
    }

    setSubmitting(true);
    try {
      await onSubmit(
        {
          title: parsedTitle.data,
          url: trimmedUrl || null,
          description: description.trim(),
          notes: notes.trim() || null,
          resourceType,
          collectionIds,
          tagIds,
          isFavorite,
          expectedVersion: editingResource ? expectedVersion : undefined,
        },
        editingResource?.id,
      );
      onOpenChange(false);
    } catch (err) {
      if (isVersionConflictError(err)) {
        const serverEntity = err.details?.currentEntity as
          { title?: string; description?: string | null; updatedAt?: string } | undefined;
        setConflict({
          message:
            err.message ||
            "This resource was updated on another device. Compare before overwriting or reload the latest version.",
          expectedVersion: err.details?.expectedVersion,
          actualVersion: err.details?.actualVersion,
          serverTitle: serverEntity?.title,
          serverDescription: serverEntity?.description,
          serverUpdatedAt: serverEntity?.updatedAt,
        });
      } else {
        setError(getErrorMessage(err, "Unable to save resource. Please try again."));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleForceKeepMine = async () => {
    if (!editingResource || !conflict?.actualVersion) return;
    const parsedTitle = titleSchema.safeParse(title);
    if (!parsedTitle.success) {
      setError(parsedTitle.error.issues[0]?.message ?? t("validation.titleRequired"));
      return;
    }

    const trimmedUrl = url.trim();
    if (trimmedUrl) {
      const check = safeHttpUrlSchema.safeParse(trimmedUrl);
      if (!check.success) {
        setError(t("validation.validHttpUrl"));
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(
        {
          title: parsedTitle.data,
          url: trimmedUrl || null,
          description: description.trim(),
          notes: notes.trim() || null,
          resourceType,
          collectionIds,
          tagIds,
          isFavorite,
          expectedVersion: conflict.actualVersion,
        },
        editingResource.id,
      );
      setConflict(null);
      onOpenChange(false);
    } catch (err) {
      if (isVersionConflictError(err)) {
        const serverEntity = err.details?.currentEntity as
          { title?: string; description?: string | null; updatedAt?: string } | undefined;
        setConflict({
          message: "Another update arrived before your save completed. Review the newest version.",
          expectedVersion: err.details?.expectedVersion,
          actualVersion: err.details?.actualVersion,
          serverTitle: serverEntity?.title,
          serverDescription: serverEntity?.description,
          serverUpdatedAt: serverEntity?.updatedAt,
        });
      } else {
        setError(getErrorMessage(err, "Unable to save your changes."));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {editingResource ? t("dialog.editResourceTitle") : t("dialog.addResourceTitle")}
          </DialogTitle>
          <DialogDescription>{t("dialog.resourceSubtitle")}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          {conflict ? (
            <div
              role="alert"
              data-testid="version-conflict-banner"
              className="space-y-2.5 rounded-lg border border-[#F59E0B]/40 bg-[#2C1E10] px-3.5 py-3 text-[12.5px] text-[#FDE68A]"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F59E0B]" />
                <div className="space-y-1">
                  <div className="font-semibold text-[#FEF3C7]">{t("dialog.conflictTitle")}</div>
                  <p className="leading-snug text-[#FDE68A]/90">
                    {conflict.message}
                    {conflict.expectedVersion !== undefined && conflict.actualVersion !== undefined
                      ? ` ${t("dialog.conflictVersions", { expected: conflict.expectedVersion, actual: conflict.actualVersion })}`
                      : ""}
                  </p>
                  {conflict.serverTitle ? (
                    <div className="mt-1.5 rounded-md border border-[#F59E0B]/25 bg-[#1B130B] px-2.5 py-1.5 text-[11.5px] text-[#FDE68A]">
                      <div>
                        <span className="text-[#F59E0B]">{t("dialog.serverTitle")}</span>{" "}
                        {conflict.serverTitle}
                      </div>
                      {conflict.serverDescription ? (
                        <div className="mt-0.5 line-clamp-2 text-[#FDE68A]/80">
                          <span className="text-[#F59E0B]">{t("dialog.serverDescription")}</span>{" "}
                          {conflict.serverDescription}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onReloadResource && editingResource ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={reloading || submitting}
                    onClick={handleReloadLatest}
                  >
                    {reloading ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t("dialog.reloading")}
                      </>
                    ) : (
                      <>
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t("dialog.reloadLatest")}
                      </>
                    )}
                  </Button>
                ) : null}
                {conflict.actualVersion !== undefined && editingResource ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={reloading || submitting}
                    onClick={handleForceKeepMine}
                  >
                    {t("dialog.keepMyChanges", { version: conflict.actualVersion + 1 })}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2 text-[12.5px] text-[#FDA4AF]"
            >
              {error}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1.5">
              <span className="text-[12px] font-medium text-[#D4D4D4]">
                {t("dialog.titleLabel")}
              </span>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("dialog.titlePlaceholder")}
                required
                disabled={submitting}
              />
            </label>

            <label className="space-y-1.5">
              <span className="text-[12px] font-medium text-[#D4D4D4]">
                {t("toolbar.resourceType")}
              </span>
              <select
                aria-label="Resource Type"
                value={resourceType}
                onChange={(e) => setResourceType(e.target.value as BuiltInResourceTypeSlug)}
                disabled={submitting}
                className="flex h-9 w-full rounded-lg border border-[#2A2A2A] bg-[#121212] px-3 text-[13px] text-[#FAFAFA] focus-visible:border-[#404040] focus-visible:outline-none"
              >
                {resourceTypeOptions.map((opt) => (
                  <option key={opt.slug} value={opt.slug}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">{t("dialog.urlLabel")}</span>
            <div className="flex items-center gap-2">
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com"
                type="url"
                disabled={submitting}
              />
              {onFetchMetadata ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={submitting || fetchingMetadata || !url.trim()}
                  onClick={() => void handleFetchMetadata()}
                  className="shrink-0"
                >
                  {fetchingMetadata ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Globe className="h-3.5 w-3.5" />
                  )}
                  {t("resource.fetchInfo")}
                </Button>
              ) : null}
            </div>
            {metadataNotice ? (
              <p className="text-[11.5px] text-[#A3A3A3]">{metadataNotice}</p>
            ) : null}
          </div>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("dialog.descriptionLabel")}
            </span>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("dialog.descriptionPlaceholder")}
              rows={2}
              disabled={submitting}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">{t("dialog.notesLabel")}</span>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t("dialog.notesPlaceholder")}
              rows={2}
              disabled={submitting}
            />
          </label>

          <div className="space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">{t("nav.collections")}</span>
            {collections.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {collections.map((col) => {
                  const selected = collectionIds.includes(col.id);
                  return (
                    <button
                      key={col.id}
                      type="button"
                      disabled={submitting}
                      onClick={() => setCollectionIds((prev) => toggleItem(prev, col.id))}
                      className={cn(
                        "flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors",
                        selected
                          ? "border-[#FAFAFA]/40 bg-[#262626] text-[#FAFAFA]"
                          : "border-[#262626] bg-[#121212] text-[#A3A3A3] hover:text-[#FAFAFA]",
                      )}
                    >
                      {renderCollectionIcon(col.icon, "h-3.5 w-3.5")}
                      <span>{col.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-[12px] text-[#737373]">{t("dialog.noCollectionsHint")}</p>
            )}
          </div>

          <div className="space-y-2">
            <span className="text-[12px] font-medium text-[#D4D4D4]">{t("nav.tags")}</span>
            {tags.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => {
                  const selected = tagIds.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      disabled={submitting}
                      onClick={() => setTagIds((prev) => toggleItem(prev, tag.id))}
                    >
                      <Badge
                        tone={tag.tone}
                        size="sidebar"
                        className={cn(
                          selected ? "ring-1 ring-current brightness-125" : "opacity-65",
                        )}
                      >
                        {tag.name}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* Inline New Tag Creator */}
            {onCreateTagInline ? (
              <div className="space-y-1.5 rounded-lg border border-[#242424] bg-[#111111] p-2.5">
                <div className="flex items-center gap-2">
                  <Input
                    value={newTagName}
                    onChange={(e) => {
                      setNewTagName(e.target.value);
                      setTagInlineError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleCreateInlineTag();
                      }
                    }}
                    placeholder={t("dialog.inlineTagPlaceholder")}
                    aria-label="New tag name"
                    disabled={creatingTag || submitting}
                    className="h-8 text-[12px]"
                  />
                  <select
                    aria-label="New tag color"
                    value={newTagTone}
                    onChange={(e) => setNewTagTone(e.target.value as TagTone)}
                    disabled={creatingTag || submitting}
                    className="h-8 rounded-lg border border-[#2A2A2A] bg-[#161616] px-2 text-[12px] text-[#FAFAFA] capitalize focus-visible:outline-none"
                  >
                    {TAG_TONES.map((tone) => (
                      <option key={tone} value={tone}>
                        {tone}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={creatingTag || submitting || !newTagName.trim()}
                    onClick={() => void handleCreateInlineTag()}
                    className="h-8 shrink-0"
                  >
                    {creatingTag ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <>
                        <Plus className="h-3.5 w-3.5" />
                        {t("dialog.add")}
                      </>
                    )}
                  </Button>
                </div>
                {tagInlineError ? (
                  <p className="text-[11.5px] text-[#FDA4AF]">{tagInlineError}</p>
                ) : null}
              </div>
            ) : null}
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[#D4D4D4]">
            <input
              type="checkbox"
              checked={isFavorite}
              onChange={(e) => setIsFavorite(e.target.checked)}
              disabled={submitting}
              className="h-4 w-4 rounded border-[#383838] bg-[#121212] accent-[#F42C37]"
            />
            <span>{t("dialog.markAsFavorite")}</span>
          </label>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {t("dialog.cancel")}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("dialog.saving")}
                </>
              ) : editingResource ? (
                t("dialog.saveChanges")
              ) : (
                t("dialog.addResourceTitle")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const COLLECTION_ICON_OPTIONS: readonly CollectionIconName[] = [
  "Folder",
  "Palette",
  "Code2",
  "Wrench",
  "BookOpen",
  "Sparkles",
  "Briefcase",
  "GraduationCap",
];

export interface CollectionFormValues {
  readonly name: string;
  readonly icon: CollectionIconName;
  readonly description?: string | null;
}

interface CollectionFormDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingCollection?: DashboardViewCollection | null;
  readonly onSubmit: (
    values: CollectionFormValues,
    editingCollection?: DashboardViewCollection | null,
  ) => Promise<void>;
}

export function CollectionFormDialog({
  open,
  onOpenChange,
  editingCollection = null,
  onSubmit,
}: CollectionFormDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<CollectionIconName>("Folder");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingCollection) {
      setName(editingCollection.name);
      setIcon(editingCollection.icon);
      setDescription(editingCollection.description ?? "");
    } else {
      setName("");
      setIcon("Folder");
      setDescription("");
    }
    setError(null);
  }, [open, editingCollection]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsed = createCollectionSchema.safeParse({
      name: name.trim(),
      icon,
      description: description.trim() || null,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? t("validation.collectionNameRequired"));
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit(
        {
          name: parsed.data.name,
          icon,
          description: parsed.data.description ?? null,
        },
        editingCollection,
      );
      onOpenChange(false);
    } catch (err) {
      setError(getErrorMessage(err, "Unable to save collection."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {editingCollection ? t("dialog.editCollectionTitle") : t("dialog.newCollectionTitle")}
          </DialogTitle>
          <DialogDescription>
            {editingCollection
              ? t("dialog.editCollectionDescription")
              : t("dialog.newCollectionDescription")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2 text-[12.5px] text-[#FDA4AF]"
            >
              {error}
            </div>
          ) : null}

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("dialog.collectionNameLabel")}
            </span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("dialog.collectionNamePlaceholder")}
              required
              disabled={submitting}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("dialog.descriptionOptionalLabel")}
            </span>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("dialog.collectionDescPlaceholder")}
              disabled={submitting}
            />
          </label>

          <div className="space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">{t("dialog.iconLabel")}</span>
            <div className="grid grid-cols-4 gap-2">
              {COLLECTION_ICON_OPTIONS.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-label={option}
                  disabled={submitting}
                  onClick={() => setIcon(option)}
                  className={cn(
                    "flex h-10 items-center justify-center rounded-lg border transition-colors",
                    icon === option
                      ? "border-[#FAFAFA]/40 bg-[#262626] text-[#FAFAFA]"
                      : "border-[#262626] bg-[#121212] text-[#A3A3A3] hover:text-[#FAFAFA]",
                  )}
                >
                  {renderCollectionIcon(option, "h-4 w-4")}
                </button>
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {t("dialog.cancel")}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("dialog.saving")}
                </>
              ) : editingCollection ? (
                t("dialog.saveCollection")
              ) : (
                t("dialog.createCollection")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface TagFormDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly tags: readonly DashboardViewTag[];
  readonly onCreateTag: (name: string, color: TagTone) => Promise<void>;
  readonly onDeleteTag?: (tagId: string) => Promise<void>;
}

export function TagFormDialog({
  open,
  onOpenChange,
  tags,
  onCreateTag,
  onDeleteTag,
}: TagFormDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [color, setColor] = useState<TagTone>("blue");
  const [submitting, setSubmitting] = useState(false);
  const [deletingTagId, setDeletingTagId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setColor("blue");
    setError(null);
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsed = createTagSchema.safeParse({ name: name.trim(), color });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Tag name is required.");
      return;
    }

    setSubmitting(true);
    try {
      await onCreateTag(parsed.data.name, parsed.data.color);
      setName("");
    } catch (err) {
      setError(getErrorMessage(err, "Unable to create tag."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (tagId: string) => {
    if (!onDeleteTag) return;
    setError(null);
    setDeletingTagId(tagId);
    try {
      await onDeleteTag(tagId);
    } catch (err) {
      setError(getErrorMessage(err, "Unable to delete tag."));
    } finally {
      setDeletingTagId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("nav.tags")}</DialogTitle>
          <DialogDescription>{t("dialog.tagsDescription")}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2 text-[12.5px] text-[#FDA4AF]"
            >
              {error}
            </div>
          ) : null}

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("dialog.tagNameLabel")}
            </span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("dialog.tagNamePlaceholder")}
              required
              disabled={submitting}
            />
          </label>

          <div className="space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("dialog.colorToneLabel")}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {TAG_TONES.map((tone) => (
                <button
                  key={tone}
                  type="button"
                  aria-pressed={color === tone}
                  onClick={() => setColor(tone)}
                >
                  <Badge
                    tone={tone}
                    size="sidebar"
                    className={cn(
                      "capitalize",
                      color === tone ? "ring-1 ring-current brightness-125" : "opacity-70",
                    )}
                  >
                    {tone}
                  </Badge>
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("dialog.creating")}
                </>
              ) : (
                t("dialog.createTag")
              )}
            </Button>
          </div>
        </form>

        {tags.length > 0 ? (
          <div className="mt-5 space-y-2 border-t border-[#222222] pt-4">
            <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
              {t("dialog.workspaceTagsCount", { count: tags.length })}
            </div>
            <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
              {tags.map((tag) => (
                <div
                  key={tag.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#222222] bg-[#121212] px-2.5 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge tone={tag.tone} size="sidebar">
                      {tag.name}
                    </Badge>
                    {tag.resourceCount !== undefined ? (
                      <span className="text-[11px] text-[#737373] tabular-nums">
                        {tag.resourceCount}
                      </span>
                    ) : null}
                  </div>
                  {onDeleteTag ? (
                    <button
                      type="button"
                      aria-label={`Delete tag ${tag.name}`}
                      disabled={deletingTagId === tag.id}
                      onClick={() => void handleDelete(tag.id)}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-[#737373] transition-colors hover:bg-[#32161E] hover:text-[#FB7185]"
                    >
                      {deletingTagId === tag.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <DialogFooter className="mt-4">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            {t("dialog.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface CreateWorkspaceDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreate: (name: string) => Promise<void>;
}

export function CreateWorkspaceDialog({
  open,
  onOpenChange,
  onCreate,
}: CreateWorkspaceDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setError(null);
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsed = createWorkspaceSchema.safeParse({ name: name.trim() });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Workspace name is required.");
      return;
    }

    setSubmitting(true);
    try {
      await onCreate(parsed.data.name);
      onOpenChange(false);
    } catch (err) {
      setError(getErrorMessage(err, "Unable to create workspace."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("nav.createTeamWorkspace")}</DialogTitle>
          <DialogDescription>{t("dialog.createWorkspaceDescription")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2 text-[12.5px] text-[#FDA4AF]"
            >
              {error}
            </div>
          ) : null}

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-[#D4D4D4]">
              {t("dialog.workspaceNameLabel")}
            </span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("dialog.workspaceNamePlaceholder")}
              required
              disabled={submitting}
            />
          </label>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {t("dialog.cancel")}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("dialog.creating")}
                </>
              ) : (
                t("dialog.createWorkspace")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface ResourceDetailDrawerProps {
  readonly resource: DashboardViewResource | null;
  readonly workspaceId?: string;
  readonly isLiveMode?: boolean;
  readonly onClose: () => void;
  readonly collections: readonly DashboardViewCollection[];
  readonly tagMap: ReadonlyMap<string, DashboardViewTag>;
  readonly canWrite?: boolean;
  readonly onEdit: (resource: DashboardViewResource) => void;
  readonly onToggleFavorite: (resourceId: string) => void;
  readonly onToggleArchive: (resourceId: string) => void;
  readonly onMoveToTrash: (resourceId: string) => void;
  readonly onRestoreFromTrash: (resourceId: string) => void;
  readonly onDeletePermanently: (resourceId: string) => void;
  readonly onSelectResource?: (resourceId: string) => void;
}

interface ParsedObsidianWikilinkMeta {
  readonly target: string;
  readonly heading: string | null;
  readonly alias: string | null;
  readonly embed: boolean;
  readonly resolved: boolean;
  readonly targetResourceId: string | null;
}

interface ParsedObsidianMetadata {
  readonly vaultPath?: string;
  readonly aliases: readonly string[];
  readonly wikilinks: readonly ParsedObsidianWikilinkMeta[];
}

function readObsidianMetadata(
  metadata: Record<string, unknown> | undefined,
): ParsedObsidianMetadata | null {
  if (!metadata || typeof metadata !== "object") return null;
  const obs = metadata.obsidian;
  if (!obs || typeof obs !== "object") return null;
  const record = obs as Record<string, unknown>;
  const vaultPath = typeof record.vaultPath === "string" ? record.vaultPath : undefined;
  const aliases = Array.isArray(record.aliases)
    ? record.aliases.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
  const wikilinks: ParsedObsidianWikilinkMeta[] = Array.isArray(record.wikilinks)
    ? record.wikilinks
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object"),
        )
        .map((item) => ({
          target: typeof item.target === "string" ? item.target : "",
          heading: typeof item.heading === "string" ? item.heading : null,
          alias: typeof item.alias === "string" ? item.alias : null,
          embed: item.embed === true,
          resolved: item.resolved === true,
          targetResourceId:
            typeof item.targetResourceId === "string" ? item.targetResourceId : null,
        }))
        .filter((item) => item.target.length > 0)
    : [];

  if (!vaultPath && aliases.length === 0 && wikilinks.length === 0) {
    return null;
  }
  return { vaultPath, aliases, wikilinks };
}

export function ResourceDetailDrawer({
  resource,
  workspaceId,
  isLiveMode = false,
  onClose,
  collections,
  tagMap,
  canWrite = true,
  onEdit,
  onToggleFavorite,
  onToggleArchive,
  onMoveToTrash,
  onRestoreFromTrash,
  onDeletePermanently,
  onSelectResource,
}: ResourceDetailDrawerProps) {
  const { t, locale } = useI18n();
  const [attachments, setAttachments] = useState<AttachmentDto[]>([]);
  const [loadingAttachments, setLoadingAttachments] = useState(false);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  useEffect(() => {
    if (!resource || !isLiveMode || !workspaceId) {
      setAttachments([]);
      setAttachmentError(null);
      return;
    }

    const controller = new AbortController();
    setLoadingAttachments(true);
    setAttachmentError(null);
    void apiClient
      .listAttachments(workspaceId, resource.id, controller.signal)
      .then((items) => setAttachments(items))
      .catch((err) => {
        if ((err as Error)?.name !== "AbortError") {
          setAttachmentError(getErrorMessage(err, "Unable to load attachments."));
        }
      })
      .finally(() => setLoadingAttachments(false));

    return () => controller.abort();
  }, [resource, isLiveMode, workspaceId]);

  const handleUploadFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !resource || !workspaceId) return;

    setUploadingAttachment(true);
    setAttachmentError(null);
    try {
      const uploaded = await apiClient.uploadAttachment(workspaceId, resource.id, file);
      setAttachments((prev) => [uploaded, ...prev]);
    } catch (err) {
      setAttachmentError(getErrorMessage(err, "Failed to upload attachment."));
    } finally {
      setUploadingAttachment(false);
    }
  };

  const handleDeleteAttachment = async (attachmentId: string) => {
    if (!workspaceId) return;
    setAttachmentError(null);
    try {
      await apiClient.deleteAttachment(workspaceId, attachmentId);
      setAttachments((prev) => prev.filter((item) => item.id !== attachmentId));
    } catch (err) {
      setAttachmentError(getErrorMessage(err, "Failed to delete attachment."));
    }
  };

  const collectionMap = new Map(collections.map((c) => [c.id, c]));
  const safeUrl = resource && isSafeHttpUrl(resource.url) ? resource.url : null;
  const obsidianMeta = resource ? readObsidianMetadata(resource.metadata) : null;
  const resolvedTags: readonly DashboardViewTag[] = resource
    ? resource.resolvedTags && resource.resolvedTags.length > 0
      ? resource.resolvedTags
      : resource.tagIds
          .map((id) => tagMap.get(id))
          .filter((tag): tag is DashboardViewTag => Boolean(tag))
    : [];

  return (
    <Dialog open={resource !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <SheetContent side="right" className="overflow-y-auto p-0">
        {resource ? (
          <div className="flex h-full flex-col">
            <div className="flex h-36 items-center justify-center border-b border-[#222222] bg-[#212121]">
              <ResourceEmblem emblemKey={resource.emblemKey} resourceType={resource.resourceType} />
            </div>

            <div className="flex-1 space-y-5 p-6">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral" size="card">
                    {resource.resourceTypeLabel}
                  </Badge>
                  {resource.isArchived ? (
                    <Badge tone="amber" size="card">
                      {t("resource.archivedBadge")}
                    </Badge>
                  ) : null}
                  {resource.isTrashed ? (
                    <Badge tone="rose" size="card">
                      {t("resource.trashedBadge")}
                    </Badge>
                  ) : null}
                  <span className="text-[11px] text-[#737373] tabular-nums">
                    v{resource.version}
                  </span>
                </div>
                <DialogTitle className="mt-2.5 text-lg">{resource.title}</DialogTitle>
                <DialogDescription className="mt-1.5 text-[13px] leading-relaxed text-[#A3A3A3]">
                  {resource.description || t("resource.noDescription")}
                </DialogDescription>
              </div>

              {safeUrl ? (
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#262626] bg-[#161616] px-3 py-2 text-[12.5px] text-[#60A5FA] transition-colors hover:border-[#3A3A3A]"
                >
                  <span className="truncate">{safeUrl}</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                </a>
              ) : null}

              {resource.notes ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                    {t("resource.notes")}
                  </div>
                  <div className="rounded-lg border border-[#242424] bg-[#161616] p-3">
                    <SafeMarkdown content={resource.notes} />
                  </div>
                </div>
              ) : null}

              {obsidianMeta ? (
                <div
                  data-testid="obsidian-note-metadata"
                  className="space-y-2.5 rounded-lg border border-[#242424] bg-[#141414] p-3"
                >
                  {obsidianMeta.vaultPath ? (
                    <div className="flex items-center justify-between gap-2 text-[11.5px]">
                      <span className="font-semibold tracking-wider text-[#737373] uppercase">
                        {t("resource.obsidianVaultPath")}
                      </span>
                      <span className="truncate font-mono text-[#A3A3A3]">
                        {obsidianMeta.vaultPath}
                      </span>
                    </div>
                  ) : null}
                  {obsidianMeta.aliases.length > 0 ? (
                    <div className="space-y-1">
                      <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                        {t("resource.obsidianAliases")}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {obsidianMeta.aliases.map((alias) => (
                          <Badge key={alias} tone="neutral" size="card">
                            {alias}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {obsidianMeta.wikilinks.length > 0 ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                        <Link2 className="h-3.5 w-3.5" />
                        <span>{t("resource.obsidianLinks")}</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {obsidianMeta.wikilinks.map((link, idx) => {
                          const label =
                            link.alias ??
                            (link.heading ? `${link.target}#${link.heading}` : link.target);
                          const displayRaw = `${link.embed ? "!" : ""}[[${label}]]`;
                          if (link.resolved && link.targetResourceId && onSelectResource) {
                            return (
                              <button
                                key={`${link.target}-${idx}`}
                                type="button"
                                onClick={() => onSelectResource(link.targetResourceId!)}
                                className="inline-flex items-center gap-1 rounded-md border border-[#3B82F6]/35 bg-[#172554]/50 px-2 py-0.5 text-[11.5px] font-medium text-[#93C5FD] transition-colors hover:border-[#60A5FA]/60 hover:bg-[#1E3A8A]/60"
                              >
                                <Link2 className="h-3 w-3 shrink-0" />
                                <span>{label}</span>
                              </button>
                            );
                          }
                          return (
                            <span
                              key={`${link.target}-${idx}`}
                              title={t("resource.obsidianUnresolvedHint")}
                              className="inline-flex items-center gap-1 rounded-md border border-[#2A2A2A] bg-[#1A1A1A] px-2 py-0.5 text-[11.5px] text-[#8C8C8C]"
                            >
                              <span>{displayRaw}</span>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="space-y-2">
                <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                  {t("nav.collections")}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {resource.collectionIds.length > 0 ? (
                    resource.collectionIds.map((id) => {
                      const col = collectionMap.get(id);
                      if (!col) return null;
                      return (
                        <span
                          key={id}
                          className="inline-flex items-center gap-1.5 rounded-md border border-[#2A2A2A] bg-[#171717] px-2.5 py-1 text-[12px] text-[#E5E5E5]"
                        >
                          <Folder className="h-3 w-3 text-[#8C8C8C]" />
                          {col.name}
                        </span>
                      );
                    })
                  ) : (
                    <span className="text-[12.5px] text-[#737373]">{t("resource.unassigned")}</span>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                  {t("nav.tags")}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {resolvedTags.length > 0 ? (
                    resolvedTags.map((tag) => (
                      <Badge key={tag.id} tone={tag.tone} size="sidebar">
                        {tag.name}
                      </Badge>
                    ))
                  ) : (
                    <span className="text-[12.5px] text-[#737373]">{t("resource.noTags")}</span>
                  )}
                </div>
              </div>

              {isLiveMode && workspaceId ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                      <Paperclip className="h-3.5 w-3.5" />
                      <span>{t("resource.attachments")}</span>
                    </div>
                    {canWrite ? (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#2A2A2A] bg-[#171717] px-2.5 py-1 text-[11.5px] font-medium text-[#E5E5E5] transition-colors hover:border-[#3A3A3A] hover:bg-[#222222]">
                        {uploadingAttachment ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Upload className="h-3 w-3" />
                        )}
                        <span>
                          {uploadingAttachment ? t("resource.uploading") : t("resource.uploadFile")}
                        </span>
                        <input
                          type="file"
                          className="sr-only"
                          disabled={uploadingAttachment}
                          onChange={(e) => void handleUploadFile(e)}
                        />
                      </label>
                    ) : null}
                  </div>
                  {attachmentError ? (
                    <p className="text-[12px] text-[#FDA4AF]">{attachmentError}</p>
                  ) : null}
                  {loadingAttachments ? (
                    <p className="text-[12px] text-[#737373]">{t("resource.loadingAttachments")}</p>
                  ) : attachments.length > 0 ? (
                    <div className="space-y-1.5">
                      {attachments.map((att) => (
                        <div
                          key={att.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[#262626] bg-[#161616] px-3 py-2 text-[12px]"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-[#E5E5E5]">
                              {att.originalFilename}
                            </div>
                            <div className="text-[11px] text-[#737373]">
                              {att.mimeType.split(";")[0]} ·{" "}
                              {att.sizeBytes >= 1024 * 1024
                                ? `${(att.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                                : `${Math.max(1, Math.round(att.sizeBytes / 1024))} KB`}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <a
                              href={att.downloadUrl}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#2A2A2A] bg-[#1C1C1C] text-[#D4D4D4] hover:text-white"
                              aria-label={`Download ${att.originalFilename}`}
                            >
                              <Download className="h-3.5 w-3.5" />
                            </a>
                            {canWrite ? (
                              <button
                                type="button"
                                onClick={() => void handleDeleteAttachment(att.id)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#2A2A2A] bg-[#1C1C1C] text-[#A3A3A3] hover:text-[#FB7185]"
                                aria-label={`Delete ${att.originalFilename}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12px] text-[#737373]">{t("resource.noFilesAttached")}</p>
                  )}
                </div>
              ) : null}

              <div className="flex items-center gap-2 text-[12px] text-[#737373]">
                <Calendar className="h-3.5 w-3.5" />
                <span>
                  {t("resource.updatedOn", {
                    date: new Date(resource.updatedAt).toLocaleDateString(
                      locale === "en" ? "en-US" : locale,
                    ),
                  })}
                </span>
              </div>
            </div>

            {canWrite ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#222222] bg-[#141414] px-6 py-4">
                {!resource.isTrashed ? (
                  <>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onToggleFavorite(resource.id)}
                      >
                        <Heart
                          className={
                            resource.isFavorite
                              ? "h-3.5 w-3.5 fill-[#F42C37] text-[#F42C37]"
                              : "h-3.5 w-3.5"
                          }
                        />
                        {resource.isFavorite ? t("resource.favorited") : t("resource.favorite")}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          onClose();
                          onEdit(resource);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        {t("resource.edit")}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onToggleArchive(resource.id)}
                      >
                        {resource.isArchived ? (
                          <>
                            <ArchiveRestore className="h-3.5 w-3.5" />
                            {t("resource.unarchive")}
                          </>
                        ) : (
                          <>
                            <Archive className="h-3.5 w-3.5" />
                            {t("resource.archive")}
                          </>
                        )}
                      </Button>
                    </div>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        onMoveToTrash(resource.id);
                        onClose();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t("resource.trash")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        onRestoreFromTrash(resource.id);
                        onClose();
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t("resource.restore")}
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        onDeletePermanently(resource.id);
                        onClose();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t("resource.deletePermanentlyTitle")}
                    </Button>
                  </>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </SheetContent>
    </Dialog>
  );
}

export interface BulkDeleteConfirmDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly selectedCount: number;
  readonly isPermanent: boolean;
  readonly onConfirm: () => Promise<void>;
}

export function BulkDeleteConfirmDialog({
  open,
  onOpenChange,
  selectedCount,
  isPermanent,
  onConfirm,
}: BulkDeleteConfirmDialogProps) {
  const { t } = useI18n();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
  }, [open]);

  const handleConfirm = async () => {
    if (submitting || selectedCount <= 0) return;
    setError(null);
    setSubmitting(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (err) {
      setError(getErrorMessage(err, t("bulk.deleteFailed")));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submitting) {
          onOpenChange(nextOpen);
        }
      }}
    >
      <DialogContent data-testid="bulk-delete-confirm-dialog" className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isPermanent ? t("bulk.confirmPermanentTitle") : t("bulk.confirmTitle")}
          </DialogTitle>
          <DialogDescription>
            {isPermanent
              ? selectedCount === 1
                ? t("bulk.confirmPermanentSingular", { count: selectedCount })
                : t("bulk.confirmPermanentPlural", { count: selectedCount })
              : selectedCount === 1
                ? t("bulk.confirmTrashSingular", { count: selectedCount })
                : t("bulk.confirmTrashPlural", { count: selectedCount })}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2 text-[12.5px] text-[#FDA4AF]"
          >
            {error}
          </div>
        ) : null}

        <DialogFooter className="mt-5">
          <Button
            type="button"
            variant="secondary"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {t("dialog.cancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid="confirm-bulk-delete-button"
            disabled={submitting || selectedCount <= 0}
            onClick={() => void handleConfirm()}
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t("bulk.deleting")}</span>
              </>
            ) : (
              <>
                <Trash2 className="h-3.5 w-3.5" />
                <span>
                  {isPermanent ? t("bulk.deletePermanentlySelected") : t("bulk.confirmAction")}
                </span>
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
