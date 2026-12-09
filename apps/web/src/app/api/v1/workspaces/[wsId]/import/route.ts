import {
  ApiServiceError,
  extractMarkdownFilesFromZipBuffer,
  ImportExportService,
  type VaultAttachmentInput,
} from "@rv/api";
import type {
  DuplicatePolicy,
  ObsidianImportOptionsDto,
  ObsidianVaultFileInputDto,
} from "@rv/types";
import {
  duplicatePolicySchema,
  importModeSchema,
  importRequestSchema,
  obsidianImportOptionsSchema,
} from "@rv/validation";
import type { NextRequest } from "next/server";
import {
  assertSameOriginMutation,
  createRequestId,
  handleApiError,
  jsonOk,
  parseJsonBody,
  parseUuidParam,
  requireAuthenticatedActor,
} from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const MAX_MULTIPART_UPLOAD_BYTES = 40 * 1024 * 1024; // 40 MiB total vault upload
const MAX_SINGLE_MD_BYTES = 512 * 1024;
const MAX_SINGLE_ATT_BYTES = 10 * 1024 * 1024;
const MAX_VAULT_NOTES = 2_000;
const MAX_VAULT_ATTACHMENTS = 500;

const ALLOWED_ATT_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".pdf",
  ".txt",
  ".json",
  ".csv",
]);

function isUnsafeRelativePath(rawPath: string): boolean {
  const normalized = rawPath.replaceAll("\\", "/");
  return (
    !normalized ||
    normalized.includes("\0") ||
    normalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.split("/").includes("..")
  );
}

function getLowerExt(filePath: string): string {
  const leaf = filePath.replaceAll("\\", "/").split("/").pop() ?? "";
  const dot = leaf.lastIndexOf(".");
  return dot > 0 && dot < leaf.length - 1 ? leaf.slice(dot).toLowerCase() : "";
}

type WorkspaceRouteContext = {
  params: Promise<{ wsId: string }>;
};

export async function POST(request: NextRequest, context: WorkspaceRouteContext) {
  const requestId = createRequestId();
  try {
    const actor = await requireAuthenticatedActor(request, { rateLimitPolicy: "importExport" });
    assertSameOriginMutation(request, actor);

    const { wsId } = await context.params;
    const workspaceId = parseUuidParam(wsId, "wsId");

    const service = new ImportExportService();
    const contentType = (request.headers.get("content-type") ?? "").toLowerCase();

    if (contentType.includes("multipart/form-data")) {
      const declaredLengthRaw = request.headers.get("content-length");
      if (declaredLengthRaw !== null) {
        const declaredLength = Number.parseInt(declaredLengthRaw, 10);
        if (
          Number.isFinite(declaredLength) &&
          declaredLength > MAX_MULTIPART_UPLOAD_BYTES + 256 * 1024
        ) {
          throw new ApiServiceError(
            "PAYLOAD_TOO_LARGE",
            "Uploaded vault payload exceeds maximum allowed size of 40 MB.",
          );
        }
      }

      const formData = await request.formData();
      const mode = importModeSchema.parse(formData.get("mode") ?? "preview");
      const duplicatePolicy: DuplicatePolicy = duplicatePolicySchema.parse(
        formData.get("duplicatePolicy") ?? "skip",
      );

      let options: ObsidianImportOptionsDto | undefined;
      const rawOptions = formData.get("options");
      if (typeof rawOptions === "string" && rawOptions.trim().length > 0) {
        try {
          options = obsidianImportOptionsSchema.parse(JSON.parse(rawOptions));
        } catch {
          throw new ApiServiceError("VALIDATION_ERROR", "Invalid import options JSON.");
        }
      }

      // Case 1: Multi-file / folder vault upload (`files` entries + optional `relativePaths` JSON)
      const multiEntries = formData
        .getAll("files")
        .filter((entry): entry is File => typeof entry !== "string");

      if (multiEntries.length > 0) {
        let relativePaths: string[] = [];
        const rawPaths = formData.get("relativePaths");
        if (typeof rawPaths === "string" && rawPaths.trim().length > 0) {
          try {
            const parsedPaths = JSON.parse(rawPaths) as unknown;
            if (Array.isArray(parsedPaths)) {
              relativePaths = parsedPaths.map((p) => String(p ?? ""));
            }
          } catch {
            throw new ApiServiceError("VALIDATION_ERROR", "Invalid relativePaths metadata.");
          }
        }

        const clientWarnings: string[] = [];
        const rawWarnings = formData.get("warnings");
        if (typeof rawWarnings === "string" && rawWarnings.trim().length > 0) {
          try {
            const parsedWarnings = JSON.parse(rawWarnings) as unknown;
            if (Array.isArray(parsedWarnings)) {
              for (const w of parsedWarnings.slice(0, 50)) {
                if (typeof w === "string" && w.trim()) clientWarnings.push(w.trim());
              }
            }
          } catch {
            // Ignore malformed optional warnings
          }
        }

        const rawSelectedCount = formData.get("selectedFilesCount");
        const parsedSelectedCount =
          typeof rawSelectedCount === "string" ? Number.parseInt(rawSelectedCount, 10) : NaN;

        const notes: ObsidianVaultFileInputDto[] = [];
        const attachments: VaultAttachmentInput[] = [];
        const warnings: string[] = [...clientWarnings];
        let totalBytes = 0;
        const decoder = new TextDecoder("utf-8", { fatal: true });

        for (let i = 0; i < multiEntries.length; i += 1) {
          const entry = multiEntries[i]!;
          const relPath = (relativePaths[i] || entry.name || "").trim();
          if (isUnsafeRelativePath(relPath)) {
            throw new ApiServiceError(
              "VALIDATION_ERROR",
              `Uploaded vault contains an unsafe path '${relPath}'.`,
            );
          }

          totalBytes += entry.size;
          if (totalBytes > MAX_MULTIPART_UPLOAD_BYTES) {
            throw new ApiServiceError(
              "PAYLOAD_TOO_LARGE",
              "Uploaded vault payload exceeds maximum allowed size of 40 MB.",
            );
          }

          const ext = getLowerExt(relPath);
          const isMd = ext === ".md" || ext === ".markdown";
          if (isMd) {
            if (notes.length >= MAX_VAULT_NOTES) {
              throw new ApiServiceError(
                "BAD_REQUEST",
                `Vault upload exceeds maximum limit of ${MAX_VAULT_NOTES} Markdown notes.`,
              );
            }
            if (entry.size > MAX_SINGLE_MD_BYTES) {
              if (warnings.length < 50) {
                warnings.push(`Skipped oversized Markdown file '${relPath}' (> 512 KB).`);
              }
              continue;
            }
            const buf = Buffer.from(await entry.arrayBuffer());
            if (buf.includes(0x00)) {
              if (warnings.length < 50) {
                warnings.push(`Skipped binary file masquerading as Markdown '${relPath}'.`);
              }
              continue;
            }
            try {
              notes.push({
                path: relPath,
                content: decoder.decode(buf),
                lastModified: entry.lastModified > 0 ? entry.lastModified : undefined,
              });
            } catch {
              if (warnings.length < 50) {
                warnings.push(`Skipped non-UTF-8 Markdown file '${relPath}'.`);
              }
            }
          } else if (ALLOWED_ATT_EXTS.has(ext)) {
            if (attachments.length >= MAX_VAULT_ATTACHMENTS) {
              if (warnings.length < 50) {
                warnings.push(`Skipped attachment '${relPath}': exceeded 500 attachment limit.`);
              }
              continue;
            }
            if (entry.size > MAX_SINGLE_ATT_BYTES) {
              if (warnings.length < 50) {
                warnings.push(`Skipped oversized attachment '${relPath}' (> 10 MB).`);
              }
              continue;
            }
            attachments.push({
              path: relPath,
              payload: Buffer.from(await entry.arrayBuffer()),
              mimeType: entry.type || null,
            });
          } else if (warnings.length < 50) {
            warnings.push(`Skipped unsupported file '${relPath}'.`);
          }
        }

        const payload = {
          format: "obsidian" as const,
          files: notes,
          attachments,
          selectedFilesCount: Number.isFinite(parsedSelectedCount)
            ? parsedSelectedCount
            : multiEntries.length,
          warnings,
          options,
          duplicatePolicy,
        };

        if (mode === "preview") {
          const preview = await service.previewImport(actor, workspaceId, payload);
          return jsonOk(preview);
        }
        const result = await service.executeImport(actor, workspaceId, payload);
        return jsonOk(result);
      }

      // Case 2: Single `.zip` Obsidian vault archive or single `.md` file upload (`file`)
      const fileEntry = formData.get("file");
      if (!fileEntry || typeof fileEntry === "string") {
        throw new ApiServiceError("VALIDATION_ERROR", "Missing uploaded file field ('file').");
      }
      if (fileEntry.size > MAX_MULTIPART_UPLOAD_BYTES) {
        throw new ApiServiceError(
          "PAYLOAD_TOO_LARGE",
          "Uploaded Obsidian archive exceeds maximum allowed size of 40 MB.",
        );
      }

      const rawName = (fileEntry.name || "").toLowerCase();
      const buffer = Buffer.from(await fileEntry.arrayBuffer());
      let payload;

      if (rawName.endsWith(".zip") || (buffer[0] === 0x50 && buffer[1] === 0x4b)) {
        const extracted = extractMarkdownFilesFromZipBuffer(buffer);
        payload = {
          format: "obsidian" as const,
          files: extracted.files,
          attachments: extracted.attachments,
          selectedFilesCount: extracted.selectedFilesCount,
          warnings: extracted.warnings,
          options,
          duplicatePolicy,
        };
      } else if (rawName.endsWith(".md") || rawName.endsWith(".markdown")) {
        payload = {
          format: "markdown" as const,
          filename: fileEntry.name,
          content: buffer.toString("utf8"),
          selectedFilesCount: 1,
          options,
          duplicatePolicy,
        };
      } else {
        throw new ApiServiceError(
          "VALIDATION_ERROR",
          "Unsupported uploaded file type. Upload a .zip Obsidian vault archive or .md Markdown note.",
        );
      }

      if (mode === "preview") {
        const preview = await service.previewImport(actor, workspaceId, payload);
        return jsonOk(preview);
      }
      const result = await service.executeImport(actor, workspaceId, payload);
      return jsonOk(result);
    }

    const body = await parseJsonBody(request);
    const input = importRequestSchema.parse(body);

    const payload = {
      format: input.format,
      content: input.content,
      filename: input.filename,
      files: input.files,
      options: input.options,
      duplicatePolicy: input.duplicatePolicy,
    };

    if (input.mode === "preview") {
      const preview = await service.previewImport(actor, workspaceId, payload);
      return jsonOk(preview);
    }

    const result = await service.executeImport(actor, workspaceId, payload);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
