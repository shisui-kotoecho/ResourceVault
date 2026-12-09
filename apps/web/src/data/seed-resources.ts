import type { BuiltInResourceTypeSlug } from "@rv/types";
import type { TagTone } from "@rv/ui";

export type ViewScope = "all" | "favorites" | "archive" | "trash";
export type ViewMode = "grid" | "list";
export type SortOption = "date_desc" | "date_asc" | "title_asc" | "favorites_first" | "type_asc";
export type CollectionIconName =
  | "Palette"
  | "Code2"
  | "Wrench"
  | "BookOpen"
  | "Sparkles"
  | "Folder"
  | "Briefcase"
  | "GraduationCap";

export interface DashboardWorkspace {
  readonly id: string;
  readonly name: string;
  readonly type: "personal" | "team";
  readonly hostLabel: string;
}

export interface DashboardCollection {
  readonly id: string;
  readonly name: string;
  readonly icon: CollectionIconName;
}

export interface DashboardTag {
  readonly id: string;
  readonly name: string;
  readonly tone: TagTone;
}

export interface DashboardResource {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly url?: string;
  readonly domain?: string;
  readonly description: string;
  readonly notes?: string;
  readonly resourceType: BuiltInResourceTypeSlug;
  readonly emblemKey: string;
  readonly collectionIds: readonly string[];
  readonly tagIds: readonly string[];
  readonly isFavorite: boolean;
  readonly isArchived: boolean;
  readonly isTrashed: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const RESOURCE_TYPE_LABELS: Record<BuiltInResourceTypeSlug, string> = {
  website: "Website",
  bookmark: "Bookmark",
  video: "Video",
  course: "Course",
  tutorial: "Tutorial",
  article: "Article",
  documentation: "Documentation",
  github_repository: "GitHub Repo",
  software_tool: "Software Tool",
  ai_tool: "AI Tool",
  pdf: "PDF",
  file: "File",
  image: "Image",
  note: "Note",
  idea: "Idea",
  job: "Job",
  opportunity: "Opportunity",
};

export const SEED_WORKSPACES: readonly DashboardWorkspace[] = [
  {
    id: "ws-personal",
    name: "ResourceVault",
    type: "personal",
    hostLabel: "resourcevault.local",
  },
  {
    id: "ws-team",
    name: "Core Engineering",
    type: "team",
    hostLabel: "team.resourcevault.local",
  },
];

export const SEED_COLLECTIONS: readonly DashboardCollection[] = [
  { id: "col-design", name: "Design Resources", icon: "Palette" },
  { id: "col-dev", name: "Development", icon: "Code2" },
  { id: "col-tools", name: "Tools", icon: "Wrench" },
  { id: "col-reading", name: "Reading List", icon: "BookOpen" },
  { id: "col-inspiration", name: "Inspiration", icon: "Sparkles" },
];

export const SEED_TAGS: readonly DashboardTag[] = [
  { id: "tag-react", name: "React", tone: "blue" },
  { id: "tag-ts", name: "TypeScript", tone: "blue" },
  { id: "tag-uiux", name: "UI/UX", tone: "purple" },
  { id: "tag-nextjs", name: "Next.js", tone: "neutral" },
  { id: "tag-tailwind", name: "Tailwind", tone: "cyan" },
  { id: "tag-tutorial", name: "Tutorial", tone: "emerald" },
  { id: "tag-docs", name: "Documentation", tone: "amber" },
  { id: "tag-free", name: "Free", tone: "emerald" },
];

export const SEED_RESOURCES: readonly DashboardResource[] = [
  {
    id: "res-01",
    workspaceId: "ws-personal",
    title: "Shadcn UI",
    url: "https://ui.shadcn.com",
    domain: "ui.shadcn.com",
    description: "Beautifully designed components built with Radix UI and Tailwind CSS.",
    notes: "Use New York style tokens with dark surface variables for ResourceVault.",
    resourceType: "software_tool",
    emblemKey: "shadcn",
    collectionIds: ["col-design", "col-dev"],
    tagIds: ["tag-react", "tag-uiux", "tag-tailwind"],
    isFavorite: true,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-29T14:20:00Z",
    updatedAt: "2026-12-02T10:15:00Z",
  },
  {
    id: "res-02",
    workspaceId: "ws-personal",
    title: "Vercel",
    url: "https://vercel.com",
    domain: "vercel.com",
    description: "Develop. Preview. Ship. The best frontend developer experience.",
    resourceType: "website",
    emblemKey: "vercel",
    collectionIds: ["col-dev", "col-tools"],
    tagIds: ["tag-nextjs"],
    isFavorite: true,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-28T09:00:00Z",
    updatedAt: "2026-12-01T18:30:00Z",
  },
  {
    id: "res-03",
    workspaceId: "ws-personal",
    title: "Tailwind CSS",
    url: "https://tailwindcss.com",
    domain: "tailwindcss.com",
    description: "A utility-first CSS framework for rapid UI development.",
    resourceType: "documentation",
    emblemKey: "tailwind",
    collectionIds: ["col-design", "col-dev"],
    tagIds: ["tag-tailwind", "tag-docs"],
    isFavorite: false,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-27T11:45:00Z",
    updatedAt: "2026-11-30T16:00:00Z",
  },
  {
    id: "res-04",
    workspaceId: "ws-personal",
    title: "Figma",
    url: "https://figma.com",
    domain: "figma.com",
    description: "The collaborative interface design tool.",
    resourceType: "software_tool",
    emblemKey: "figma",
    collectionIds: ["col-design", "col-tools"],
    tagIds: ["tag-uiux", "tag-free"],
    isFavorite: true,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-26T16:10:00Z",
    updatedAt: "2026-11-29T12:00:00Z",
  },
  {
    id: "res-05",
    workspaceId: "ws-personal",
    title: "Dribbble",
    url: "https://dribbble.com",
    domain: "dribbble.com",
    description: "Discover the world's top designers & creatives.",
    resourceType: "website",
    emblemKey: "dribbble",
    collectionIds: ["col-design", "col-inspiration"],
    tagIds: ["tag-uiux"],
    isFavorite: false,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-25T13:05:00Z",
    updatedAt: "2026-11-28T15:20:00Z",
  },
  {
    id: "res-06",
    workspaceId: "ws-personal",
    title: "React Documentation",
    url: "https://react.dev",
    domain: "react.dev",
    description: "The library for web and native user interfaces.",
    resourceType: "documentation",
    emblemKey: "react",
    collectionIds: ["col-dev", "col-reading"],
    tagIds: ["tag-react", "tag-tutorial", "tag-docs"],
    isFavorite: true,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-24T10:30:00Z",
    updatedAt: "2026-11-27T09:10:00Z",
  },
  {
    id: "res-07",
    workspaceId: "ws-personal",
    title: "TypeScript Handbook",
    url: "https://www.typescriptlang.org/docs/handbook/intro.html",
    domain: "typescriptlang.org",
    description: "TypeScript is JavaScript with syntax for types.",
    resourceType: "documentation",
    emblemKey: "typescript",
    collectionIds: ["col-dev", "col-reading"],
    tagIds: ["tag-ts", "tag-docs"],
    isFavorite: false,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-23T08:15:00Z",
    updatedAt: "2026-11-26T14:40:00Z",
  },
  {
    id: "res-08",
    workspaceId: "ws-personal",
    title: "Next.js Documentation",
    url: "https://nextjs.org/docs",
    domain: "nextjs.org",
    description: "The React Framework for the Web.",
    resourceType: "documentation",
    emblemKey: "nextjs",
    collectionIds: ["col-dev", "col-reading"],
    tagIds: ["tag-react", "tag-nextjs", "tag-docs"],
    isFavorite: true,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-22T17:00:00Z",
    updatedAt: "2026-11-25T19:00:00Z",
  },
  {
    id: "res-09",
    workspaceId: "ws-personal",
    title: "Raycast",
    url: "https://www.raycast.com",
    domain: "raycast.com",
    description: "Blazingly fast, totally extensible launcher for productive developers.",
    resourceType: "software_tool",
    emblemKey: "raycast",
    collectionIds: ["col-tools", "col-inspiration"],
    tagIds: ["tag-free"],
    isFavorite: false,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-21T12:00:00Z",
    updatedAt: "2026-11-24T11:30:00Z",
  },
  {
    id: "res-10",
    workspaceId: "ws-personal",
    title: "Radix Primitives",
    url: "https://www.radix-ui.com/primitives",
    domain: "radix-ui.com",
    description: "Unstyled, accessible UI components for building high-quality design systems.",
    resourceType: "github_repository",
    emblemKey: "radix",
    collectionIds: ["col-design", "col-dev"],
    tagIds: ["tag-react", "tag-uiux", "tag-free"],
    isFavorite: false,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-20T09:45:00Z",
    updatedAt: "2026-11-23T16:10:00Z",
  },
  {
    id: "res-11",
    workspaceId: "ws-personal",
    title: "Linear",
    url: "https://linear.app",
    domain: "linear.app",
    description: "Purpose-built tool for planning and building modern software products.",
    resourceType: "software_tool",
    emblemKey: "linear",
    collectionIds: ["col-tools", "col-inspiration"],
    tagIds: ["tag-uiux"],
    isFavorite: true,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-19T14:20:00Z",
    updatedAt: "2026-11-22T10:05:00Z",
  },
  {
    id: "res-12",
    workspaceId: "ws-personal",
    title: "Notion",
    url: "https://www.notion.so",
    domain: "notion.so",
    description: "Connected workspace for docs, wikis, notes, and lightweight project tracking.",
    resourceType: "software_tool",
    emblemKey: "notion",
    collectionIds: ["col-tools", "col-inspiration"],
    tagIds: ["tag-free"],
    isFavorite: false,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-18T11:10:00Z",
    updatedAt: "2026-11-21T08:50:00Z",
  },
  {
    id: "res-13",
    workspaceId: "ws-personal",
    title: "Drizzle ORM",
    url: "https://orm.drizzle.team",
    domain: "orm.drizzle.team",
    description:
      "Headless TypeScript ORM with zero dependencies and SQL-first PostgreSQL migrations.",
    resourceType: "github_repository",
    emblemKey: "drizzle",
    collectionIds: ["col-dev"],
    tagIds: ["tag-ts", "tag-docs", "tag-free"],
    isFavorite: true,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-17T15:30:00Z",
    updatedAt: "2026-11-20T17:15:00Z",
  },
  {
    id: "res-14",
    workspaceId: "ws-personal",
    title: "PostgreSQL 17 Full-Text Search",
    url: "https://www.postgresql.org/docs/17/textsearch.html",
    domain: "postgresql.org",
    description:
      "Weighted tsvector triggers, GIN indexes, and pg_trgm similarity search reference.",
    resourceType: "article",
    emblemKey: "postgres",
    collectionIds: ["col-dev", "col-reading"],
    tagIds: ["tag-docs", "tag-free"],
    isFavorite: false,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-16T09:00:00Z",
    updatedAt: "2026-11-19T12:40:00Z",
  },
  {
    id: "res-15",
    workspaceId: "ws-personal",
    title: "Playwright Testing Guide",
    url: "https://playwright.dev/docs/intro",
    domain: "playwright.dev",
    description: "Reliable cross-browser end-to-end testing for modern web applications.",
    resourceType: "tutorial",
    emblemKey: "playwright",
    collectionIds: ["col-dev", "col-tools"],
    tagIds: ["tag-ts", "tag-tutorial", "tag-free"],
    isFavorite: false,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-15T10:00:00Z",
    updatedAt: "2026-11-18T14:25:00Z",
  },
  {
    id: "res-16",
    workspaceId: "ws-personal",
    title: "Model Context Protocol Spec",
    url: "https://modelcontextprotocol.io",
    domain: "modelcontextprotocol.io",
    description: "Open standard for connecting AI agents cleanly to local and self-hosted tools.",
    resourceType: "ai_tool",
    emblemKey: "mcp",
    collectionIds: ["col-dev", "col-inspiration"],
    tagIds: ["tag-ts", "tag-docs", "tag-free"],
    isFavorite: false,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-14T16:40:00Z",
    updatedAt: "2026-11-17T09:00:00Z",
  },
  // Archived items (shown in Archive view)
  {
    id: "res-17",
    workspaceId: "ws-personal",
    title: "CSS Grid Garden",
    url: "https://cssgridgarden.com",
    domain: "cssgridgarden.com",
    description: "Interactive visual game for mastering CSS Grid layout tracks and alignment.",
    resourceType: "course",
    emblemKey: "gridgarden",
    collectionIds: ["col-design"],
    tagIds: ["tag-tutorial", "tag-free"],
    isFavorite: false,
    isArchived: true,
    isTrashed: false,
    createdAt: "2026-10-12T10:00:00Z",
    updatedAt: "2026-11-01T08:00:00Z",
  },
  {
    id: "res-18",
    workspaceId: "ws-personal",
    title: "Self-Hosting Architecture Notes",
    description:
      "Checklist for Caddy reverse proxy, automated pg_dump backups, and volume permissions.",
    notes:
      "Verify `docker compose up -d` starts both PostgreSQL 17 and ResourceVault with persistent volumes.",
    resourceType: "note",
    emblemKey: "note",
    collectionIds: ["col-reading"],
    tagIds: ["tag-docs"],
    isFavorite: false,
    isArchived: true,
    isTrashed: false,
    createdAt: "2026-10-08T14:00:00Z",
    updatedAt: "2026-10-20T14:00:00Z",
  },
  // Trashed item (shown in Trash view)
  {
    id: "res-19",
    workspaceId: "ws-personal",
    title: "Legacy Webpack 4 Config Guide",
    url: "https://webpack.js.org",
    domain: "webpack.js.org",
    description: "Archived bundler notes superseded by Next.js Turbopack and Vite.",
    resourceType: "bookmark",
    emblemKey: "bookmark",
    collectionIds: ["col-dev"],
    tagIds: ["tag-docs"],
    isFavorite: false,
    isArchived: false,
    isTrashed: true,
    createdAt: "2026-09-10T11:00:00Z",
    updatedAt: "2026-11-05T11:00:00Z",
  },
  // Team workspace seed resources
  {
    id: "res-20",
    workspaceId: "ws-team",
    title: "ResourceVault Architecture RFC",
    description: "Modular monolith boundaries, 18-table schema, and MCP HTTP-only isolation rules.",
    resourceType: "note",
    emblemKey: "note",
    collectionIds: ["col-dev"],
    tagIds: ["tag-ts", "tag-docs"],
    isFavorite: true,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-03T09:00:00Z",
  },
  {
    id: "res-21",
    workspaceId: "ws-team",
    title: "OWASP ASVS Security Checklist",
    url: "https://owasp.org/www-project-application-security-verification-standard/",
    domain: "owasp.org",
    description:
      "Verification standard for authentication, access control, SSRF, and upload security.",
    resourceType: "documentation",
    emblemKey: "postgres",
    collectionIds: ["col-reading"],
    tagIds: ["tag-docs", "tag-free"],
    isFavorite: true,
    isArchived: false,
    isTrashed: false,
    createdAt: "2026-11-28T11:00:00Z",
    updatedAt: "2026-12-02T14:00:00Z",
  },
];
