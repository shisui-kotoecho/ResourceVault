import type { BuiltInResourceTypeSlug } from "@rv/types";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "./schema";
import { resourceTypes } from "./schema";

export type SeedDatabase = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface SystemResourceTypeSeed {
  readonly slug: BuiltInResourceTypeSlug;
  readonly label: string;
  readonly icon: string;
  readonly color: string;
  readonly schemaHint: Record<string, unknown>;
}

export const SYSTEM_RESOURCE_TYPES: readonly SystemResourceTypeSeed[] = [
  {
    slug: "website",
    label: "Website",
    icon: "Globe",
    color: "blue",
    schemaHint: { fields: ["siteName", "language"] },
  },
  {
    slug: "bookmark",
    label: "Bookmark",
    icon: "Bookmark",
    color: "blue",
    schemaHint: { fields: ["readingStatus", "referrer"] },
  },
  {
    slug: "video",
    label: "Video",
    icon: "PlayCircle",
    color: "rose",
    schemaHint: { fields: ["channel", "durationSeconds", "platform"] },
  },
  {
    slug: "course",
    label: "Course",
    icon: "GraduationCap",
    color: "purple",
    schemaHint: { fields: ["provider", "instructor", "progressPercent", "completed"] },
  },
  {
    slug: "tutorial",
    label: "Tutorial",
    icon: "BookOpenCheck",
    color: "emerald",
    schemaHint: { fields: ["difficulty", "estimatedMinutes", "stack"] },
  },
  {
    slug: "article",
    label: "Article",
    icon: "Newspaper",
    color: "amber",
    schemaHint: { fields: ["author", "publishedAt", "readTimeMinutes"] },
  },
  {
    slug: "documentation",
    label: "Documentation",
    icon: "FileCode2",
    color: "amber",
    schemaHint: { fields: ["project", "version", "section"] },
  },
  {
    slug: "github_repository",
    label: "GitHub Repository",
    icon: "GitBranch",
    color: "neutral",
    schemaHint: { fields: ["ownerRepo", "primaryLanguage", "license", "starsSnapshot"] },
  },
  {
    slug: "software_tool",
    label: "Software Tool",
    icon: "Wrench",
    color: "cyan",
    schemaHint: { fields: ["pricingModel", "platforms", "selfHostable"] },
  },
  {
    slug: "ai_tool",
    label: "AI Tool",
    icon: "Sparkles",
    color: "purple",
    schemaHint: { fields: ["category", "openWeights", "localCapable"] },
  },
  {
    slug: "pdf",
    label: "PDF Document",
    icon: "FileText",
    color: "rose",
    schemaHint: { fields: ["pageCount", "author", "documentYear"] },
  },
  {
    slug: "file",
    label: "File",
    icon: "File",
    color: "neutral",
    schemaHint: { fields: ["category", "checksumNote"] },
  },
  {
    slug: "image",
    label: "Image",
    icon: "Image",
    color: "cyan",
    schemaHint: { fields: ["width", "height", "sourceCredit"] },
  },
  {
    slug: "note",
    label: "Note",
    icon: "StickyNote",
    color: "amber",
    schemaHint: { fields: ["pinned", "format"] },
  },
  {
    slug: "idea",
    label: "Idea",
    icon: "Lightbulb",
    color: "emerald",
    schemaHint: { fields: ["status", "priority"] },
  },
  {
    slug: "job",
    label: "Job",
    icon: "Briefcase",
    color: "blue",
    schemaHint: {
      fields: ["company", "location", "remote", "salaryRange", "applicationStatus", "deadline"],
    },
  },
  {
    slug: "opportunity",
    label: "Opportunity",
    icon: "Compass",
    color: "emerald",
    schemaHint: { fields: ["organization", "kind", "deadline", "status"] },
  },
] as const;

/**
 * Idempotently seeds all 17 built-in system resource types.
 * Pure module with zero client/PGlite dependencies so standalone Node bundles stay self-contained.
 */
export async function seedSystemResourceTypes(db: SeedDatabase): Promise<number> {
  const inserted = await db
    .insert(resourceTypes)
    .values(
      SYSTEM_RESOURCE_TYPES.map((item) => ({
        workspaceId: null,
        slug: item.slug,
        label: item.label,
        icon: item.icon,
        color: item.color,
        isSystem: true,
        schemaHint: item.schemaHint,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: resourceTypes.id });

  return inserted.length;
}
