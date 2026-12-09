import { relations } from "drizzle-orm";
import { accounts, sessions, users } from "./auth";
import {
  attachments,
  auditLogs,
  collections,
  resourceCollections,
  resources,
  resourceTags,
  resourceTypes,
  syncChanges,
  tags,
} from "./resources";
import {
  apiTokens,
  userSettings,
  workspaceInvitations,
  workspaceMembers,
  workspaces,
} from "./workspaces";

export const usersRelations = relations(users, ({ one, many }) => ({
  settings: one(userSettings, {
    fields: [users.id],
    references: [userSettings.userId],
  }),
  sessions: many(sessions),
  accounts: many(accounts),
  memberships: many(workspaceMembers),
  ownedWorkspaces: many(workspaces),
  apiTokens: many(apiTokens),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
  activeWorkspace: one(workspaces, {
    fields: [sessions.activeWorkspaceId],
    references: [workspaces.id],
  }),
}));

export const workspacesRelations = relations(workspaces, ({ one, many }) => ({
  owner: one(users, {
    fields: [workspaces.ownerId],
    references: [users.id],
  }),
  members: many(workspaceMembers),
  invitations: many(workspaceInvitations),
  apiTokens: many(apiTokens),
  resourceTypes: many(resourceTypes),
  resources: many(resources),
  collections: many(collections),
  tags: many(tags),
  syncChanges: many(syncChanges),
  auditLogs: many(auditLogs),
}));

export const workspaceMembersRelations = relations(workspaceMembers, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [workspaceMembers.workspaceId],
    references: [workspaces.id],
  }),
  user: one(users, {
    fields: [workspaceMembers.userId],
    references: [users.id],
  }),
}));

export const resourcesRelations = relations(resources, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [resources.workspaceId],
    references: [workspaces.id],
  }),
  owner: one(users, {
    fields: [resources.ownerId],
    references: [users.id],
  }),
  resourceType: one(resourceTypes, {
    fields: [resources.resourceTypeId],
    references: [resourceTypes.id],
  }),
  collections: many(resourceCollections),
  tags: many(resourceTags),
  attachments: many(attachments),
}));

export const collectionsRelations = relations(collections, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [collections.workspaceId],
    references: [workspaces.id],
  }),
  parent: one(collections, {
    fields: [collections.parentId],
    references: [collections.id],
    relationName: "collection_hierarchy",
  }),
  children: many(collections, { relationName: "collection_hierarchy" }),
  resources: many(resourceCollections),
}));

export const resourceCollectionsRelations = relations(resourceCollections, ({ one }) => ({
  resource: one(resources, {
    fields: [resourceCollections.resourceId],
    references: [resources.id],
  }),
  collection: one(collections, {
    fields: [resourceCollections.collectionId],
    references: [collections.id],
  }),
}));

export const tagsRelations = relations(tags, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [tags.workspaceId],
    references: [workspaces.id],
  }),
  resources: many(resourceTags),
}));

export const resourceTagsRelations = relations(resourceTags, ({ one }) => ({
  resource: one(resources, {
    fields: [resourceTags.resourceId],
    references: [resources.id],
  }),
  tag: one(tags, {
    fields: [resourceTags.tagId],
    references: [tags.id],
  }),
}));

export const attachmentsRelations = relations(attachments, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [attachments.workspaceId],
    references: [workspaces.id],
  }),
  resource: one(resources, {
    fields: [attachments.resourceId],
    references: [resources.id],
  }),
}));
