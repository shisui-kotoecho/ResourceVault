import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { generateId } from "../id";
import { users } from "./auth";

export const workspaceTypeEnum = pgEnum("workspace_type", ["personal", "team"]);
export const workspaceRoleEnum = pgEnum("workspace_role", ["owner", "admin", "editor", "viewer"]);
export const tokenChannelHintEnum = pgEnum("token_channel_hint", ["mcp", "extension", "api"]);
export const viewModeEnum = pgEnum("view_mode", ["grid", "list"]);

export const workspaces = pgTable(
  "workspaces",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    type: workspaceTypeEnum("type").notNull().default("personal"),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_workspaces_owner_id").on(table.ownerId),
    check("chk_workspaces_name_nonempty", sql`length(trim(${table.name})) > 0`),
    check("chk_workspaces_slug_nonempty", sql`length(trim(${table.slug})) > 0`),
  ],
);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: workspaceRoleEnum("role").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("uq_workspace_members_ws_user").on(table.workspaceId, table.userId),
    index("idx_workspace_members_user_id").on(table.userId),
  ],
);

export const workspaceInvitations = pgTable(
  "workspace_invitations",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: workspaceRoleEnum("role").notNull(),
    invitedById: text("invited_by_id").references(() => users.id, { onDelete: "set null" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_workspace_invitations_ws_email").on(table.workspaceId, table.email),
    check("chk_workspace_invitations_non_owner", sql`${table.role} <> 'owner'`),
  ],
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey().$defaultFn(generateId),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    scopes: text("scopes").array().notNull(),
    channelHint: tokenChannelHintEnum("channel_hint").notNull().default("api"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_api_tokens_user_workspace").on(table.userId, table.workspaceId),
    check("chk_api_tokens_name_nonempty", sql`length(trim(${table.name})) > 0`),
    check("chk_api_tokens_scopes_nonempty", sql`cardinality(${table.scopes}) > 0`),
  ],
);

export const userSettings = pgTable("user_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  defaultWorkspaceId: text("default_workspace_id").references(() => workspaces.id, {
    onDelete: "set null",
  }),
  defaultViewMode: viewModeEnum("default_view_mode").notNull().default("grid"),
  defaultSort: text("default_sort").notNull().default("updated_desc"),
  locale: text("locale").notNull().default("en"),
  fetchMetadataEnabled: boolean("fetch_metadata_enabled").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type WorkspaceRow = typeof workspaces.$inferSelect;
export type WorkspaceMemberRow = typeof workspaceMembers.$inferSelect;
export type WorkspaceInvitationRow = typeof workspaceInvitations.$inferSelect;
export type ApiTokenRow = typeof apiTokens.$inferSelect;
export type UserSettingsRow = typeof userSettings.$inferSelect;
