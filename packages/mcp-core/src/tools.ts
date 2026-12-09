import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { TagDto } from "@rv/types";
import {
  contentSchema,
  descriptionSchema,
  importExportFormatSchema,
  metadataRecordSchema,
  resourceSortSchema,
  resourceTypeSlugSchema,
  resourceViewSchema,
  safeHttpUrlSchema,
  slugSchema,
  titleSchema,
  uuidSchema,
} from "@rv/validation";
import { z } from "zod";
import { redactSecret } from "./config";
import { ResourceVaultApiError, type ResourceVaultHttpClient } from "./http-client";

export const MCP_TOOL_NAMES = [
  "search_resources",
  "get_resource",
  "list_collections",
  "list_tags",
  "create_resource",
  "create_note",
  "update_resource",
  "tag_resource",
  "manage_favorite",
  "manage_collections",
  "archive_resource",
  "restore_resource",
  "trash_resource",
  "export_resources",
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

type ConfirmationResult =
  | { readonly confirmed: true; readonly via: "explicit_flag" | "elicitation" }
  | { readonly confirmed: false; readonly message: string };

function toToolSuccessResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function toToolErrorPayload(options: {
  readonly code: string;
  readonly message: string;
  readonly statusCode?: number;
  readonly requestId?: string;
  readonly details?: unknown;
}): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            error: {
              code: options.code,
              ...(options.statusCode !== undefined ? { statusCode: options.statusCode } : {}),
              message: options.message,
              ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
              ...(options.details !== undefined ? { details: options.details } : {}),
            },
          },
          null,
          2,
        ),
      },
    ],
  };
}

function toToolErrorResult(error: unknown, apiToken: string): CallToolResult {
  if (error instanceof ResourceVaultApiError) {
    return toToolErrorPayload({
      code: error.code,
      statusCode: error.statusCode,
      message: redactSecret(error.message, apiToken),
      requestId: error.requestId,
      details: error.details,
    });
  }

  if (error instanceof z.ZodError) {
    return toToolErrorPayload({
      code: "VALIDATION_ERROR",
      statusCode: 400,
      message: "Invalid tool arguments.",
      details: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }

  const rawMessage =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : "An unexpected error occurred while executing the tool.";
  return toToolErrorPayload({
    code: "INTERNAL_ERROR",
    message: redactSecret(rawMessage, apiToken),
  });
}

function normalizeTagSlugKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function findMatchingTag(
  tags: readonly { readonly id: string; readonly name: string; readonly slug: string }[],
  rawName: string,
) {
  const lower = rawName.trim().toLowerCase();
  const slugKey = normalizeTagSlugKey(rawName);
  return tags.find(
    (tag) =>
      tag.name.trim().toLowerCase() === lower || (slugKey.length > 0 && tag.slug === slugKey),
  );
}

async function confirmDestructiveAction(
  server: McpServer,
  options: {
    readonly confirm?: boolean;
    readonly actionDescription: string;
    readonly retryInstruction: string;
  },
): Promise<ConfirmationResult> {
  if (options.confirm === true) {
    return { confirmed: true, via: "explicit_flag" };
  }

  const capabilities = server.server.getClientCapabilities();
  const supportsFormElicitation = Boolean(capabilities?.elicitation?.form);

  if (supportsFormElicitation) {
    try {
      const elicitation = await server.server.elicitInput({
        message: `Confirm destructive action: ${options.actionDescription}.`,
        requestedSchema: {
          type: "object",
          properties: {
            confirm: {
              type: "boolean",
              title: "Confirm destructive action",
              description: "Set to true to confirm and proceed with this destructive action.",
            },
          },
          required: ["confirm"],
        },
      });

      if (elicitation.action === "accept" && elicitation.content?.confirm === true) {
        return { confirmed: true, via: "elicitation" };
      }

      return {
        confirmed: false,
        message: `Confirmation required: destructive action (${options.actionDescription}) was ${elicitation.action === "accept" ? "not confirmed" : elicitation.action}. No changes were made.`,
      };
    } catch {
      return {
        confirmed: false,
        message: `Confirmation required: interactive confirmation could not be completed for "${options.actionDescription}". ${options.retryInstruction}`,
      };
    }
  }

  return {
    confirmed: false,
    message: `Confirmation required: "${options.actionDescription}" is a destructive operation. ${options.retryInstruction}`,
  };
}

/**
 * Registers all 14 ResourceVault MCP tools on the provided McpServer instance.
 */
export function registerResourceVaultTools(
  server: McpServer,
  client: ResourceVaultHttpClient,
  apiToken: string,
): void {
  const runSafely = async (fn: () => Promise<CallToolResult>): Promise<CallToolResult> => {
    try {
      return await fn();
    } catch (error) {
      return toToolErrorResult(error, apiToken);
    }
  };

  // 1. search_resources
  server.registerTool(
    "search_resources",
    {
      title: "Search Resources",
      description:
        "Search and filter resources in a ResourceVault workspace using full-text search, view filters, collections, tags, resource types, domains, sorting, and cursor pagination.",
      inputSchema: {
        q: z.string().max(300).optional().describe("Full-text and substring search query."),
        view: resourceViewSchema
          .optional()
          .describe("Resource view filter: all, favorites, archive, or trash."),
        collectionId: uuidSchema.optional().describe("Filter by collection UUID."),
        tagIds: z
          .array(uuidSchema)
          .max(30)
          .optional()
          .describe("Filter by tag UUIDs (resources must match all listed tags)."),
        resourceTypes: z
          .array(z.string().trim().min(1).max(80))
          .max(30)
          .optional()
          .describe("Filter by resource type slugs (e.g. bookmark, note, article, documentation)."),
        domain: z
          .string()
          .max(255)
          .optional()
          .describe("Filter by normalized domain (e.g. github.com)."),
        sort: resourceSortSchema
          .optional()
          .describe(
            "Sort order: date_desc, date_asc, title_asc, favorites_first, type_asc, or relevance.",
          ),
        cursor: z.string().max(256).optional().describe("Pagination cursor from a prior search."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Maximum number of results to return (1-100, default 24)."),
        workspaceId: uuidSchema
          .optional()
          .describe("Optional workspace UUID override (defaults to the PAT-pinned workspace)."),
      },
      annotations: {
        title: "Search Resources",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const result = await client.searchResources(wsId, {
          ...(args.q !== undefined ? { q: args.q } : {}),
          ...(args.view !== undefined ? { view: args.view } : {}),
          ...(args.collectionId !== undefined ? { collectionId: args.collectionId } : {}),
          ...(args.tagIds !== undefined ? { tagIds: args.tagIds } : {}),
          ...(args.resourceTypes !== undefined ? { resourceTypes: args.resourceTypes } : {}),
          ...(args.domain !== undefined ? { domain: args.domain } : {}),
          ...(args.sort !== undefined ? { sort: args.sort } : {}),
          ...(args.cursor !== undefined ? { cursor: args.cursor } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        });
        return toToolSuccessResult({
          workspaceId: wsId,
          items: result.items,
          nextCursor: result.nextCursor,
          totalCount: result.totalCount,
        });
      }),
  );

  // 2. get_resource
  server.registerTool(
    "get_resource",
    {
      title: "Get Resource",
      description:
        "Retrieve full details of a single ResourceVault resource by UUID, including notes/content, metadata, collections, tags, and optimistic concurrency version.",
      inputSchema: {
        resourceId: uuidSchema.describe("UUID of the resource to retrieve."),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Get Resource",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const resource = await client.getResource(wsId, args.resourceId);
        return toToolSuccessResult({ resource });
      }),
  );

  // 3. list_collections
  server.registerTool(
    "list_collections",
    {
      title: "List Collections",
      description:
        "List all collections in the workspace along with their hierarchy parentId, icons, colors, and active resource counts.",
      inputSchema: {
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "List Collections",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const collections = await client.listCollections(wsId);
        return toToolSuccessResult({ workspaceId: wsId, collections });
      }),
  );

  // 4. list_tags
  server.registerTool(
    "list_tags",
    {
      title: "List Tags",
      description:
        "List all tags defined in the workspace along with their slugs, colors, and resource counts.",
      inputSchema: {
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "List Tags",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const tags = await client.listTags(wsId);
        return toToolSuccessResult({ workspaceId: wsId, tags });
      }),
  );

  // 5. create_resource
  server.registerTool(
    "create_resource",
    {
      title: "Create Resource",
      description:
        "Create a new resource (bookmark, article, repository, tool, note, etc.) in ResourceVault.",
      inputSchema: {
        title: titleSchema.describe("Title of the resource (1-300 characters)."),
        resourceTypeSlug: resourceTypeSlugSchema
          .optional()
          .describe(
            "Resource type slug (e.g. bookmark, website, article, documentation, github_repository, software_tool, ai_tool, note, video, course).",
          ),
        url: safeHttpUrlSchema
          .optional()
          .describe("Valid http:// or https:// URL for the resource."),
        description: descriptionSchema
          .optional()
          .describe("Short description or summary (up to 4,000 characters)."),
        notes: contentSchema
          .optional()
          .describe("Detailed notes or Markdown content (up to 100,000 characters)."),
        collectionIds: z
          .array(uuidSchema)
          .max(50)
          .optional()
          .describe("Collection UUIDs to assign the resource to."),
        tagIds: z
          .array(uuidSchema)
          .max(50)
          .optional()
          .describe("Tag UUIDs to attach to the resource."),
        isFavorite: z.boolean().optional().describe("Mark resource as favorite on creation."),
        metadata: metadataRecordSchema
          .optional()
          .describe("Optional structured metadata object (up to 64 keys)."),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Create Resource",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const resource = await client.createResource(wsId, {
          title: args.title,
          ...(args.resourceTypeSlug !== undefined
            ? { resourceTypeSlug: args.resourceTypeSlug }
            : {}),
          ...(args.url !== undefined ? { url: args.url } : {}),
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.notes !== undefined ? { notes: args.notes } : {}),
          ...(args.collectionIds !== undefined ? { collectionIds: args.collectionIds } : {}),
          ...(args.tagIds !== undefined ? { tagIds: args.tagIds } : {}),
          ...(args.isFavorite !== undefined ? { isFavorite: args.isFavorite } : {}),
          ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
        });
        return toToolSuccessResult({ resource });
      }),
  );

  // 6. create_note
  server.registerTool(
    "create_note",
    {
      title: "Create Note",
      description:
        "Create a standalone Markdown or plain-text note resource (resourceTypeSlug: 'note') in ResourceVault.",
      inputSchema: {
        title: titleSchema.describe("Title of the note (1-300 characters)."),
        content: contentSchema.describe(
          "Markdown or plain-text body of the note (stored in notes).",
        ),
        description: descriptionSchema.optional().describe("Optional brief summary for the note."),
        collectionIds: z
          .array(uuidSchema)
          .max(50)
          .optional()
          .describe("Collection UUIDs to assign the note to."),
        tagIds: z.array(uuidSchema).max(50).optional().describe("Tag UUIDs to attach to the note."),
        isFavorite: z.boolean().optional().describe("Mark note as favorite on creation."),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Create Note",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const resource = await client.createResource(wsId, {
          title: args.title,
          resourceTypeSlug: "note",
          notes: args.content,
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.collectionIds !== undefined ? { collectionIds: args.collectionIds } : {}),
          ...(args.tagIds !== undefined ? { tagIds: args.tagIds } : {}),
          ...(args.isFavorite !== undefined ? { isFavorite: args.isFavorite } : {}),
        });
        return toToolSuccessResult({ resource });
      }),
  );

  // 7. update_resource
  server.registerTool(
    "update_resource",
    {
      title: "Update Resource",
      description:
        "Update fields on an existing resource with optimistic concurrency protection. Pass expectedVersion to enforce version checking directly, or omit it to fetch the latest version before patching.",
      inputSchema: {
        resourceId: uuidSchema.describe("UUID of the resource to update."),
        expectedVersion: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "Expected optimistic concurrency version. Passed directly if provided; fetched first if omitted.",
          ),
        title: titleSchema.optional().describe("Updated title."),
        url: z
          .union([safeHttpUrlSchema, z.null()])
          .optional()
          .describe("Updated http:// or https:// URL, or null to clear."),
        description: z
          .union([descriptionSchema, z.null()])
          .optional()
          .describe("Updated description, or null to clear."),
        notes: z
          .union([contentSchema, z.null()])
          .optional()
          .describe("Updated notes/Markdown content, or null to clear."),
        resourceTypeSlug: resourceTypeSlugSchema.optional().describe("Updated resource type slug."),
        collectionIds: z
          .array(uuidSchema)
          .max(50)
          .optional()
          .describe("Replacement list of collection UUIDs."),
        tagIds: z.array(uuidSchema).max(50).optional().describe("Replacement list of tag UUIDs."),
        isFavorite: z.boolean().optional().describe("Updated favorite flag."),
        metadata: metadataRecordSchema.optional().describe("Updated metadata JSON object."),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Update Resource",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const hasUpdatableField =
          args.title !== undefined ||
          args.url !== undefined ||
          args.description !== undefined ||
          args.notes !== undefined ||
          args.resourceTypeSlug !== undefined ||
          args.collectionIds !== undefined ||
          args.tagIds !== undefined ||
          args.isFavorite !== undefined ||
          args.metadata !== undefined;

        if (!hasUpdatableField) {
          return toToolErrorPayload({
            code: "VALIDATION_ERROR",
            statusCode: 400,
            message: "At least one updatable resource field must be provided.",
          });
        }

        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const expectedVersion =
          args.expectedVersion !== undefined
            ? args.expectedVersion
            : (await client.getResource(wsId, args.resourceId)).version;

        const resource = await client.updateResource(wsId, args.resourceId, {
          expectedVersion,
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.url !== undefined ? { url: args.url } : {}),
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.notes !== undefined ? { notes: args.notes } : {}),
          ...(args.resourceTypeSlug !== undefined
            ? { resourceTypeSlug: args.resourceTypeSlug }
            : {}),
          ...(args.collectionIds !== undefined ? { collectionIds: args.collectionIds } : {}),
          ...(args.tagIds !== undefined ? { tagIds: args.tagIds } : {}),
          ...(args.isFavorite !== undefined ? { isFavorite: args.isFavorite } : {}),
          ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
        });

        return toToolSuccessResult({ resource });
      }),
  );

  // 8. tag_resource
  server.registerTool(
    "tag_resource",
    {
      title: "Tag Resource",
      description:
        "Add or remove tags on a resource by tag UUIDs or tag names. Using only tag IDs avoids calling tag endpoints so resources:write-only tokens continue to work.",
      inputSchema: {
        resourceId: uuidSchema.describe("UUID of the resource to tag or untag."),
        addTagIds: z.array(uuidSchema).max(50).optional().describe("Tag UUIDs to add."),
        removeTagIds: z.array(uuidSchema).max(50).optional().describe("Tag UUIDs to remove."),
        addTagNames: z
          .array(z.string().trim().min(1).max(60))
          .max(50)
          .optional()
          .describe(
            "Tag names to add (resolved by name/slug; missing tags created when createMissingTags is true).",
          ),
        removeTagNames: z
          .array(z.string().trim().min(1).max(60))
          .max(50)
          .optional()
          .describe("Tag names to remove (matched case-insensitively by name or slug)."),
        createMissingTags: z
          .boolean()
          .optional()
          .describe("Create any addTagNames not yet present in the workspace (default true)."),
        expectedVersion: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Optional optimistic concurrency version."),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Tag Resource",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const addTagIds = args.addTagIds ?? [];
        const removeTagIds = args.removeTagIds ?? [];
        const addTagNames = args.addTagNames ?? [];
        const removeTagNames = args.removeTagNames ?? [];

        if (
          addTagIds.length === 0 &&
          removeTagIds.length === 0 &&
          addTagNames.length === 0 &&
          removeTagNames.length === 0
        ) {
          return toToolErrorPayload({
            code: "VALIDATION_ERROR",
            statusCode: 400,
            message:
              "Provide at least one of addTagIds, removeTagIds, addTagNames, or removeTagNames.",
          });
        }

        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const current = await client.getResource(wsId, args.resourceId);
        const tagIdSet = new Set<string>(current.tags.map((tag) => tag.id));
        const createdTags: TagDto[] = [];

        for (const tagId of addTagIds) {
          tagIdSet.add(tagId);
        }

        if (addTagNames.length > 0 || removeTagNames.length > 0) {
          const createMissingTags = args.createMissingTags ?? true;
          let workspaceTags = await client.listTags(wsId);

          for (const rawName of addTagNames) {
            const trimmedName = rawName.trim();
            let matched = findMatchingTag(workspaceTags, trimmedName);
            if (!matched) {
              if (!createMissingTags) {
                throw new ResourceVaultApiError({
                  statusCode: 404,
                  code: "NOT_FOUND",
                  message: `Tag "${trimmedName}" does not exist in this workspace and createMissingTags is false.`,
                });
              }
              try {
                const created = await client.createTag(wsId, { name: trimmedName });
                workspaceTags = [...workspaceTags, created];
                createdTags.push(created);
                matched = created;
              } catch (error) {
                if (error instanceof ResourceVaultApiError && error.statusCode === 409) {
                  workspaceTags = await client.listTags(wsId);
                  matched = findMatchingTag(workspaceTags, trimmedName);
                  if (!matched) {
                    throw error;
                  }
                } else {
                  throw error;
                }
              }
            }
            tagIdSet.add(matched.id);
          }

          for (const rawName of removeTagNames) {
            const matchedFromWorkspace = findMatchingTag(workspaceTags, rawName);
            if (matchedFromWorkspace) {
              tagIdSet.delete(matchedFromWorkspace.id);
            }
            const matchedFromCurrent = findMatchingTag(current.tags, rawName);
            if (matchedFromCurrent) {
              tagIdSet.delete(matchedFromCurrent.id);
            }
          }
        }

        for (const tagId of removeTagIds) {
          tagIdSet.delete(tagId);
        }

        const expectedVersion = args.expectedVersion ?? current.version;
        const updated = await client.updateResource(wsId, args.resourceId, {
          expectedVersion,
          tagIds: Array.from(tagIdSet),
        });

        return toToolSuccessResult({
          resource: updated,
          ...(createdTags.length > 0 ? { createdTags } : {}),
        });
      }),
  );

  // 9. manage_favorite
  server.registerTool(
    "manage_favorite",
    {
      title: "Manage Favorite",
      description:
        "Mark or unmark a resource as favorite. Omit isFavorite to toggle the current favorite state.",
      inputSchema: {
        resourceId: uuidSchema.describe("UUID of the resource."),
        isFavorite: z
          .boolean()
          .optional()
          .describe("Set true to favorite or false to unfavorite. Toggles if omitted."),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Manage Favorite",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const resource = await client.toggleFavorite(wsId, args.resourceId, args.isFavorite);
        return toToolSuccessResult({ resource });
      }),
  );

  // 10. manage_collections
  server.registerTool(
    "manage_collections",
    {
      title: "Manage Collections",
      description:
        "Create, update, or delete collections, or manage a resource's collection memberships (add_resource, remove_resource, set_resource_collections). Deleting a collection requires explicit confirmation.",
      inputSchema: {
        action: z
          .enum([
            "create",
            "update",
            "delete",
            "add_resource",
            "remove_resource",
            "set_resource_collections",
          ])
          .describe("Action to execute on collections or resource-collection memberships."),
        collectionId: uuidSchema
          .optional()
          .describe(
            "Collection UUID (required for update, delete, add_resource, remove_resource).",
          ),
        resourceId: uuidSchema
          .optional()
          .describe(
            "Resource UUID (required for add_resource, remove_resource, set_resource_collections).",
          ),
        collectionIds: z
          .array(uuidSchema)
          .max(50)
          .optional()
          .describe("Replacement list of collection UUIDs for set_resource_collections."),
        name: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .optional()
          .describe("Collection name (required for create, optional for update)."),
        slug: slugSchema.optional().describe("Optional URL-safe slug (create/update)."),
        description: z
          .union([z.string().trim().max(1000), z.null()])
          .optional()
          .describe("Optional collection description (create/update)."),
        parentId: z
          .union([uuidSchema, z.null()])
          .optional()
          .describe("Optional parent collection UUID for nesting, or null for root."),
        icon: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .regex(/^[A-Za-z0-9_-]+$/, "Icon must be a valid icon identifier")
          .optional()
          .describe("Optional Lucide icon name (create/update)."),
        color: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .optional()
          .describe("Optional color token (create/update)."),
        sortOrder: z
          .number()
          .int()
          .min(0)
          .max(10_000)
          .optional()
          .describe("Optional sort order integer (0-10000)."),
        expectedVersion: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Optional optimistic concurrency version."),
        confirm: z
          .boolean()
          .optional()
          .describe(
            "Set true to confirm destructive 'delete' action when client elicitation is unavailable.",
          ),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Manage Collections",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        switch (args.action) {
          case "create": {
            if (!args.name) {
              return toToolErrorPayload({
                code: "VALIDATION_ERROR",
                statusCode: 400,
                message: "Field 'name' is required when action is 'create'.",
              });
            }
            const wsId = await client.resolveWorkspaceId(args.workspaceId);
            const collection = await client.createCollection(wsId, {
              name: args.name,
              ...(args.slug !== undefined ? { slug: args.slug } : {}),
              ...(args.description !== undefined ? { description: args.description } : {}),
              ...(args.parentId !== undefined ? { parentId: args.parentId } : {}),
              ...(args.icon !== undefined ? { icon: args.icon } : {}),
              ...(args.color !== undefined ? { color: args.color } : {}),
              ...(args.sortOrder !== undefined ? { sortOrder: args.sortOrder } : {}),
            });
            return toToolSuccessResult({ action: args.action, collection });
          }

          case "update": {
            if (!args.collectionId) {
              return toToolErrorPayload({
                code: "VALIDATION_ERROR",
                statusCode: 400,
                message: "Field 'collectionId' is required when action is 'update'.",
              });
            }
            const hasField =
              args.name !== undefined ||
              args.slug !== undefined ||
              args.description !== undefined ||
              args.parentId !== undefined ||
              args.icon !== undefined ||
              args.color !== undefined ||
              args.sortOrder !== undefined;
            if (!hasField) {
              return toToolErrorPayload({
                code: "VALIDATION_ERROR",
                statusCode: 400,
                message:
                  "Provide at least one updatable field (name, slug, description, parentId, icon, color, or sortOrder) when action is 'update'.",
              });
            }
            const wsId = await client.resolveWorkspaceId(args.workspaceId);
            const collection = await client.updateCollection(wsId, args.collectionId, {
              ...(args.name !== undefined ? { name: args.name } : {}),
              ...(args.slug !== undefined ? { slug: args.slug } : {}),
              ...(args.description !== undefined ? { description: args.description } : {}),
              ...(args.parentId !== undefined ? { parentId: args.parentId } : {}),
              ...(args.icon !== undefined ? { icon: args.icon } : {}),
              ...(args.color !== undefined ? { color: args.color } : {}),
              ...(args.sortOrder !== undefined ? { sortOrder: args.sortOrder } : {}),
              ...(args.expectedVersion !== undefined
                ? { expectedVersion: args.expectedVersion }
                : {}),
            });
            return toToolSuccessResult({ action: args.action, collection });
          }

          case "delete": {
            if (!args.collectionId) {
              return toToolErrorPayload({
                code: "VALIDATION_ERROR",
                statusCode: 400,
                message: "Field 'collectionId' is required when action is 'delete'.",
              });
            }
            const confirmation = await confirmDestructiveAction(server, {
              confirm: args.confirm,
              actionDescription: `permanently delete collection ${args.collectionId}`,
              retryInstruction:
                "Re-run manage_collections with action: 'delete', collectionId, and confirm: true after obtaining explicit user consent.",
            });
            if (!confirmation.confirmed) {
              return toToolErrorPayload({
                code: "CONFIRMATION_REQUIRED",
                message: confirmation.message,
              });
            }
            const wsId = await client.resolveWorkspaceId(args.workspaceId);
            const deleted = await client.deleteCollection(wsId, args.collectionId);
            return toToolSuccessResult({
              action: args.action,
              deletedId: deleted.deletedId,
              confirmedVia: confirmation.via,
            });
          }

          case "add_resource": {
            if (!args.collectionId || !args.resourceId) {
              return toToolErrorPayload({
                code: "VALIDATION_ERROR",
                statusCode: 400,
                message:
                  "Fields 'collectionId' and 'resourceId' are required when action is 'add_resource'.",
              });
            }
            const wsId = await client.resolveWorkspaceId(args.workspaceId);
            const current = await client.getResource(wsId, args.resourceId);
            const nextCollectionIds = Array.from(
              new Set([...current.collections.map((c) => c.id), args.collectionId]),
            );
            const resource = await client.updateResource(wsId, args.resourceId, {
              expectedVersion: args.expectedVersion ?? current.version,
              collectionIds: nextCollectionIds,
            });
            return toToolSuccessResult({ action: args.action, resource });
          }

          case "remove_resource": {
            if (!args.collectionId || !args.resourceId) {
              return toToolErrorPayload({
                code: "VALIDATION_ERROR",
                statusCode: 400,
                message:
                  "Fields 'collectionId' and 'resourceId' are required when action is 'remove_resource'.",
              });
            }
            const wsId = await client.resolveWorkspaceId(args.workspaceId);
            const current = await client.getResource(wsId, args.resourceId);
            const nextCollectionIds = current.collections
              .map((c) => c.id)
              .filter((id) => id !== args.collectionId);
            const resource = await client.updateResource(wsId, args.resourceId, {
              expectedVersion: args.expectedVersion ?? current.version,
              collectionIds: nextCollectionIds,
            });
            return toToolSuccessResult({ action: args.action, resource });
          }

          case "set_resource_collections": {
            if (!args.resourceId || args.collectionIds === undefined) {
              return toToolErrorPayload({
                code: "VALIDATION_ERROR",
                statusCode: 400,
                message:
                  "Fields 'resourceId' and 'collectionIds' are required when action is 'set_resource_collections'.",
              });
            }
            const wsId = await client.resolveWorkspaceId(args.workspaceId);
            const expectedVersion =
              args.expectedVersion !== undefined
                ? args.expectedVersion
                : (await client.getResource(wsId, args.resourceId)).version;
            const resource = await client.updateResource(wsId, args.resourceId, {
              expectedVersion,
              collectionIds: Array.from(new Set(args.collectionIds)),
            });
            return toToolSuccessResult({ action: args.action, resource });
          }
        }
      }),
  );

  // 11. archive_resource
  server.registerTool(
    "archive_resource",
    {
      title: "Archive Resource",
      description:
        "Archive or unarchive a resource in ResourceVault (defaults to isArchived: true).",
      inputSchema: {
        resourceId: uuidSchema.describe("UUID of the resource to archive or unarchive."),
        isArchived: z
          .boolean()
          .optional()
          .describe("Set true to archive (default true), or false to unarchive."),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Archive Resource",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const isArchived = args.isArchived ?? true;
        const resource = await client.toggleArchive(wsId, args.resourceId, isArchived);
        return toToolSuccessResult({ resource });
      }),
  );

  // 12. restore_resource
  server.registerTool(
    "restore_resource",
    {
      title: "Restore Resource",
      description:
        "Restore a resource from Trash (or unarchive an archived resource) via POST /resources/:id/restore.",
      inputSchema: {
        resourceId: uuidSchema.describe("UUID of the trashed or archived resource to restore."),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Restore Resource",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const resource = await client.restoreResource(wsId, args.resourceId);
        return toToolSuccessResult({ resource });
      }),
  );

  // 13. trash_resource
  server.registerTool(
    "trash_resource",
    {
      title: "Trash or Delete Resource",
      description:
        "Move a resource to Trash (default, reversible) or permanently delete it (permanent: true, irreversible, requires resources:delete scope). Always requires explicit confirmation via MCP elicitation or confirm: true.",
      inputSchema: {
        resourceId: uuidSchema.describe("UUID of the resource to move to Trash or delete."),
        permanent: z
          .boolean()
          .optional()
          .describe(
            "If false (default), moves the resource to Trash. If true, permanently deletes it (requires resources:delete scope).",
          ),
        confirm: z
          .boolean()
          .optional()
          .describe(
            "Explicit confirmation flag. Must be true when the MCP client does not support interactive elicitation.",
          ),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Trash or Delete Resource",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const permanent = args.permanent ?? false;
        const actionDescription = permanent
          ? `permanently delete resource ${args.resourceId} (irreversible)`
          : `move resource ${args.resourceId} to Trash`;

        const confirmation = await confirmDestructiveAction(server, {
          confirm: args.confirm,
          actionDescription,
          retryInstruction: `Re-run trash_resource with resourceId, permanent: ${permanent}, and confirm: true after obtaining explicit user consent.`,
        });

        if (!confirmation.confirmed) {
          return toToolErrorPayload({
            code: "CONFIRMATION_REQUIRED",
            message: confirmation.message,
          });
        }

        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        if (permanent) {
          const deleted = await client.deleteResourcePermanently(wsId, args.resourceId);
          return toToolSuccessResult({
            permanent: true,
            deletedId: deleted.deletedId,
            confirmedVia: confirmation.via,
          });
        }

        const resource = await client.moveToTrash(wsId, args.resourceId);
        return toToolSuccessResult({
          permanent: false,
          resource,
          confirmedVia: confirmation.via,
        });
      }),
  );

  // 14. export_resources
  server.registerTool(
    "export_resources",
    {
      title: "Export Resources",
      description:
        "Export workspace resources in JSON (default), CSV, or Netscape HTML bookmarks format with optional view, collection, tag, or search filters.",
      inputSchema: {
        format: importExportFormatSchema
          .optional()
          .describe("Export format: json (default), csv, or html."),
        view: resourceViewSchema
          .optional()
          .describe("Optional view filter: all, favorites, archive, or trash."),
        collectionId: uuidSchema.optional().describe("Optional collection UUID filter."),
        tagIds: z.array(uuidSchema).max(30).optional().describe("Optional tag UUID filters."),
        q: z.string().max(300).optional().describe("Optional search query filter."),
        workspaceId: uuidSchema.optional().describe("Optional workspace UUID override."),
      },
      annotations: {
        title: "Export Resources",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) =>
      runSafely(async () => {
        const format = args.format ?? "json";
        const wsId = await client.resolveWorkspaceId(args.workspaceId);
        const exported = await client.exportResources(wsId, {
          format,
          ...(args.view !== undefined ? { view: args.view } : {}),
          ...(args.collectionId !== undefined ? { collectionId: args.collectionId } : {}),
          ...(args.tagIds !== undefined ? { tagIds: args.tagIds } : {}),
          ...(args.q !== undefined ? { q: args.q } : {}),
        });
        return toToolSuccessResult({
          workspaceId: wsId,
          format: exported.format,
          filename: exported.filename,
          contentType: exported.contentType,
          resourceCount: exported.resourceCount,
          content: exported.content,
        });
      }),
  );
}
