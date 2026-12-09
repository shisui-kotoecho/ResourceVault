import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { generateId } from "../id";
import { users } from "./auth";
import { apiTokens, workspaces } from "./workspaces";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const attachmentKindEnum = pgEnum("attachment_kind", [
  "file",
  "thumbnail",
  "favicon",
  "preview",
]);

export const syncEntityTypeEnum = pgEnum("sync_entity_type", [
  "resource",
  "collection",
  "tag",
  "attachment",
]);

export const syncOperationEnum = pgEnum("sync_operation", ["upsert", "delete"]);

export const auditActorTypeEnum = pgEnum("audit_actor_type", [
  "web",
  "api_token",
  "mcp",
  "extension",
  "system",
]);

export const resourceTypes = pgTable(
  "resource_types",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
    icon: text("icon").notNull().default("Bookmark"),
    color: text("color").notNull().default("neutral"),
    isSystem: boolean("is_system").notNull().default(false),
    schemaHint: jsonb("schema_hint").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("uq_resource_types_system_slug")
      .on(table.slug)
      .where(sql`${table.workspaceId} IS NULL`),
    uniqueIndex("uq_resource_types_workspace_slug")
      .on(table.workspaceId, table.slug)
      .where(sql`${table.workspaceId} IS NOT NULL`),
    check(
      "chk_resource_types_system_scope",
      sql`(${table.isSystem} = true AND ${table.workspaceId} IS NULL) OR (${table.isSystem} = false AND ${table.workspaceId} IS NOT NULL)`,
    ),
  ],
);

export const resources = pgTable(
  "resources",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    updatedById: text("updated_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    resourceTypeId: text("resource_type_id")
      .notNull()
      .references(() => resourceTypes.id, { onDelete: "restrict" }),
    title: text("title").notNull(),
    url: text("url"),
    normalizedUrl: text("normalized_url"),
    domain: text("domain"),
    description: text("description"),
    content: text("content"),
    faviconUrl: text("favicon_url"),
    thumbnailAttachmentId: text("thumbnail_attachment_id").references(
      (): AnyPgColumn => attachments.id,
      { onDelete: "set null" },
    ),
    isFavorite: boolean("is_favorite").notNull().default(false),
    isArchived: boolean("is_archived").notNull().default(false),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    isTrashed: boolean("is_trashed").notNull().default(false),
    trashedAt: timestamp("trashed_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    searchVector: tsvector("search_vector"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_resources_ws_state_updated").on(
      table.workspaceId,
      table.isTrashed,
      table.isArchived,
      table.updatedAt,
    ),
    index("idx_resources_ws_favorites")
      .on(table.workspaceId, table.updatedAt)
      .where(sql`${table.isFavorite} = true AND ${table.isTrashed} = false`),
    index("idx_resources_ws_type").on(table.workspaceId, table.resourceTypeId),
    index("idx_resources_ws_domain").on(table.workspaceId, table.domain),
    index("idx_resources_ws_normalized_url").on(table.workspaceId, table.normalizedUrl),
    index("idx_resources_ws_owner").on(table.workspaceId, table.ownerId),
    check("chk_resources_title_nonempty", sql`length(trim(${table.title})) > 0`),
    check("chk_resources_version_positive", sql`${table.version} >= 1`),
  ],
);

export const collections = pgTable(
  "collections",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    parentId: text("parent_id").references((): AnyPgColumn => collections.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description"),
    icon: text("icon").notNull().default("Folder"),
    color: text("color").notNull().default("neutral"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdById: text("created_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("uq_collections_ws_root_slug")
      .on(table.workspaceId, table.slug)
      .where(sql`${table.parentId} IS NULL`),
    uniqueIndex("uq_collections_ws_child_slug")
      .on(table.workspaceId, table.parentId, table.slug)
      .where(sql`${table.parentId} IS NOT NULL`),
    index("idx_collections_workspace_id").on(table.workspaceId, table.sortOrder),
    check("chk_collections_name_nonempty", sql`length(trim(${table.name})) > 0`),
    check("chk_collections_version_positive", sql`${table.version} >= 1`),
  ],
);

export const resourceCollections = pgTable(
  "resource_collections",
  {
    resourceId: text("resource_id")
      .notNull()
      .references(() => resources.id, { onDelete: "cascade" }),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    addedById: text("added_by_id").references(() => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "pk_resource_collections",
      columns: [table.resourceId, table.collectionId],
    }),
    index("idx_resource_collections_collection_id").on(table.collectionId),
  ],
);

export const tags = pgTable(
  "tags",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    color: text("color").notNull().default("neutral"),
    createdById: text("created_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("uq_tags_workspace_slug").on(table.workspaceId, table.slug),
    check("chk_tags_name_nonempty", sql`length(trim(${table.name})) > 0`),
  ],
);

export const resourceTags = pgTable(
  "resource_tags",
  {
    resourceId: text("resource_id")
      .notNull()
      .references(() => resources.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "pk_resource_tags", columns: [table.resourceId, table.tagId] }),
    index("idx_resource_tags_tag_id").on(table.tagId),
  ],
);

export const attachments = pgTable(
  "attachments",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => resources.id, { onDelete: "cascade" }),
    uploadedById: text("uploaded_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    storageProvider: text("storage_provider").notNull().default("local"),
    storageKey: text("storage_key").notNull().unique(),
    originalFilename: text("original_filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    kind: attachmentKindEnum("kind").notNull().default("file"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_attachments_workspace_resource").on(table.workspaceId, table.resourceId),
    check("chk_attachments_size_nonnegative", sql`${table.sizeBytes} >= 0`),
  ],
);

export const syncChanges = pgTable(
  "sync_changes",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    entityType: syncEntityTypeEnum("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    operation: syncOperationEnum("operation").notNull(),
    entityVersion: integer("entity_version"),
    actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_sync_changes_ws_seq").on(table.workspaceId, table.seq)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    actorUserId: text("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    actorType: auditActorTypeEnum("actor_type").notNull(),
    apiTokenId: text("api_token_id").references(() => apiTokens.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_audit_logs_ws_created").on(table.workspaceId, table.createdAt),
    index("idx_audit_logs_actor_created").on(table.actorUserId, table.createdAt),
  ],
);

export type ResourceTypeRow = typeof resourceTypes.$inferSelect;
export type ResourceRow = typeof resources.$inferSelect;
export type CollectionRow = typeof collections.$inferSelect;
export type TagRow = typeof tags.$inferSelect;
export type AttachmentRow = typeof attachments.$inferSelect;
export type SyncChangeRow = typeof syncChanges.$inferSelect;
export type AuditLogRow = typeof auditLogs.$inferSelect;
