import {
  BUILT_IN_RESOURCE_TYPE_SLUGS,
  TAG_TONES,
  type AvatarType,
  type BuiltInAvatarId,
  type BuiltInResourceTypeSlug,
  type CollectionDto,
  type ResourceDto,
  type ResourceSortOption,
  type ResourceTypeDto,
  type TagDto,
  type TagSummaryDto,
  type WorkspaceDto,
  type WorkspaceRole,
} from "@rv/types";
import type { TagTone } from "@rv/ui";
import {
  RESOURCE_TYPE_LABELS,
  type CollectionIconName,
  type DashboardCollection,
  type DashboardResource,
  type DashboardTag,
  type DashboardWorkspace,
  type ViewMode,
  type ViewScope,
} from "../../data/seed-resources";

export type { CollectionIconName, ViewMode, ViewScope };
export type DashboardSortOption = ResourceSortOption;

export interface AuthenticatedUserInfo {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly avatarType?: AvatarType;
  readonly avatarPresetId?: BuiltInAvatarId | null;
  readonly avatarUrl?: string | null;
}

export interface DashboardViewWorkspace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: "personal" | "team";
  readonly role: WorkspaceRole;
  readonly hostLabel: string;
}

export interface DashboardViewCollection {
  readonly id: string;
  readonly name: string;
  readonly slug?: string;
  readonly description?: string | null;
  readonly icon: CollectionIconName;
  readonly resourceCount?: number;
  readonly version?: number;
}

export interface DashboardViewTag {
  readonly id: string;
  readonly name: string;
  readonly slug?: string;
  readonly tone: TagTone;
  readonly resourceCount?: number;
}

export interface DashboardViewResource {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly url?: string;
  readonly domain?: string;
  readonly description: string;
  readonly notes?: string;
  readonly resourceType: BuiltInResourceTypeSlug;
  readonly resourceTypeLabel: string;
  readonly emblemKey: string;
  readonly collectionIds: readonly string[];
  readonly tagIds: readonly string[];
  readonly resolvedTags?: readonly DashboardViewTag[];
  readonly isFavorite: boolean;
  readonly isArchived: boolean;
  readonly isTrashed: boolean;
  readonly metadata?: Record<string, unknown>;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const TAG_TONE_SET = new Set<string>(TAG_TONES);
const RESOURCE_TYPE_SLUG_SET = new Set<string>(BUILT_IN_RESOURCE_TYPE_SLUGS);
const COLLECTION_ICON_SET = new Set<string>([
  "Palette",
  "Code2",
  "Wrench",
  "BookOpen",
  "Sparkles",
  "Folder",
  "Briefcase",
  "GraduationCap",
]);

export function normalizeTagTone(color: string | null | undefined): TagTone {
  if (color && TAG_TONE_SET.has(color)) {
    return color as TagTone;
  }
  return "neutral";
}

export function normalizeCollectionIcon(icon: string | null | undefined): CollectionIconName {
  if (icon && COLLECTION_ICON_SET.has(icon)) {
    return icon as CollectionIconName;
  }
  return "Folder";
}

export function normalizeResourceTypeSlug(
  slug: string | null | undefined,
): BuiltInResourceTypeSlug {
  if (slug && RESOURCE_TYPE_SLUG_SET.has(slug)) {
    return slug as BuiltInResourceTypeSlug;
  }
  return "bookmark";
}

export function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function deriveEmblemKey(
  domain: string | null | undefined,
  resourceTypeSlug: string,
): string {
  const normalized = (domain ?? "").toLowerCase().replace(/^www\./, "");
  if (normalized.includes("shadcn.com")) return "shadcn";
  if (normalized === "vercel.com" || normalized.endsWith(".vercel.com")) return "vercel";
  if (normalized.includes("tailwindcss.com")) return "tailwind";
  if (normalized === "figma.com" || normalized.endsWith(".figma.com")) return "figma";
  if (normalized.includes("dribbble.com")) return "dribbble";
  if (normalized === "react.dev" || normalized.endsWith(".react.dev")) return "react";
  if (normalized.includes("typescriptlang.org")) return "typescript";
  if (normalized === "nextjs.org" || normalized.endsWith(".nextjs.org")) return "nextjs";
  if (normalized.includes("raycast.com")) return "raycast";
  if (normalized.includes("radix-ui.com")) return "radix";
  if (normalized === "linear.app" || normalized.endsWith(".linear.app")) return "linear";
  if (normalized.includes("notion.so") || normalized.includes("notion.site")) return "notion";
  if (normalized.includes("drizzle.team")) return "drizzle";
  if (normalized.includes("postgresql.org")) return "postgres";
  if (normalized.includes("playwright.dev")) return "playwright";
  if (normalized.includes("modelcontextprotocol.io")) return "mcp";
  return resourceTypeSlug;
}

export function mapWorkspaceDtoToView(
  dto: WorkspaceDto,
  hostLabel = "resourcevault.local",
): DashboardViewWorkspace {
  return {
    id: dto.id,
    name: dto.name,
    slug: dto.slug,
    type: dto.type,
    role: dto.role,
    hostLabel,
  };
}

export function mapSeedWorkspaceToView(ws: DashboardWorkspace): DashboardViewWorkspace {
  return {
    id: ws.id,
    name: ws.name,
    slug: ws.id,
    type: ws.type,
    role: "owner",
    hostLabel: ws.hostLabel,
  };
}

export function mapCollectionDtoToView(dto: CollectionDto): DashboardViewCollection {
  return {
    id: dto.id,
    name: dto.name,
    slug: dto.slug,
    description: dto.description,
    icon: normalizeCollectionIcon(dto.icon),
    resourceCount: dto.resourceCount,
    version: dto.version,
  };
}

export function mapSeedCollectionToView(col: DashboardCollection): DashboardViewCollection {
  return {
    id: col.id,
    name: col.name,
    icon: col.icon,
  };
}

export function mapTagDtoToView(dto: TagDto | TagSummaryDto): DashboardViewTag {
  return {
    id: dto.id,
    name: dto.name,
    slug: dto.slug,
    tone: normalizeTagTone(dto.color),
    resourceCount: "resourceCount" in dto ? dto.resourceCount : undefined,
  };
}

export function mapSeedTagToView(tag: DashboardTag): DashboardViewTag {
  return {
    id: tag.id,
    name: tag.name,
    tone: tag.tone,
  };
}

export function mapResourceDtoToView(dto: ResourceDto): DashboardViewResource {
  const slug = normalizeResourceTypeSlug(dto.resourceType?.slug);
  const label = dto.resourceType?.label || RESOURCE_TYPE_LABELS[slug];
  return {
    id: dto.id,
    workspaceId: dto.workspaceId,
    title: dto.title,
    url: dto.url ?? undefined,
    domain: dto.domain ?? undefined,
    description: dto.description ?? "",
    notes: dto.content ?? undefined,
    resourceType: slug,
    resourceTypeLabel: label,
    emblemKey: deriveEmblemKey(dto.domain, slug),
    collectionIds: dto.collections.map((col) => col.id),
    tagIds: dto.tags.map((tag) => tag.id),
    resolvedTags: dto.tags.map((tag) => mapTagDtoToView(tag)),
    isFavorite: dto.isFavorite,
    isArchived: dto.isArchived,
    isTrashed: dto.isTrashed,
    metadata: dto.metadata,
    version: dto.version,
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
  };
}

export function mapSeedResourceToView(res: DashboardResource): DashboardViewResource {
  return {
    id: res.id,
    workspaceId: res.workspaceId,
    title: res.title,
    url: res.url,
    domain: res.domain,
    description: res.description,
    notes: res.notes,
    resourceType: res.resourceType,
    resourceTypeLabel: RESOURCE_TYPE_LABELS[res.resourceType],
    emblemKey: res.emblemKey,
    collectionIds: res.collectionIds,
    tagIds: res.tagIds,
    isFavorite: res.isFavorite,
    isArchived: res.isArchived,
    isTrashed: res.isTrashed,
    version: 1,
    createdAt: res.createdAt,
    updatedAt: res.updatedAt,
  };
}

export function buildResourceTypeOptions(
  apiResourceTypes: readonly ResourceTypeDto[],
): readonly { readonly slug: BuiltInResourceTypeSlug; readonly label: string }[] {
  const labelBySlug = new Map<string, string>();
  for (const rt of apiResourceTypes) {
    labelBySlug.set(rt.slug, rt.label);
  }
  return BUILT_IN_RESOURCE_TYPE_SLUGS.map((slug) => ({
    slug,
    label: labelBySlug.get(slug) ?? RESOURCE_TYPE_LABELS[slug],
  }));
}

export function getUserInitials(name?: string | null, email?: string | null): string {
  const source = (name ?? "").trim();
  if (source.length > 0) {
    const parts = source.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
    }
    return source.slice(0, 2).toUpperCase();
  }
  const emailPart = (email ?? "").split("@")[0]?.trim() ?? "";
  if (emailPart.length > 0) {
    return emailPart.slice(0, 2).toUpperCase();
  }
  return "RV";
}
