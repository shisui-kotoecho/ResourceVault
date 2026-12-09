"use client";

import type {
  DuplicatePolicy,
  ExportWorkspaceOptionsDto,
  ImportExecuteResultDto,
  ImportExportFormat,
  ImportFormat,
  ImportPreviewResultDto,
  ObsidianImportOptionsDto,
  ObsidianVaultFileInputDto,
  ResourceView,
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
  Textarea,
  cn,
} from "@rv/ui";
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  FileArchive,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Link2,
  Loader2,
  Paperclip,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useI18n, type MessageKey } from "@/i18n";
import { apiClient, getErrorMessage } from "../../lib/api-client";

export interface ActiveExportFilters {
  readonly view: ResourceView;
  readonly collectionId?: string;
  readonly tagIds?: readonly string[];
  readonly q?: string;
}

export interface ImportExportDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly canWrite: boolean;
  readonly isDemoMode: boolean;
  readonly initialTab?: "import" | "export";
  readonly activeFilters: ActiveExportFilters;
  readonly onImportComplete: (result: ImportExecuteResultDto) => void;
  readonly onExportComplete: (filename: string) => void;
  readonly onUnauthorized?: () => void;
}

const FORMAT_OPTIONS: readonly {
  readonly value: ImportFormat;
  readonly label: string;
  readonly hint: string;
  readonly placeholder: string;
}[] = [
  {
    value: "html",
    label: "Netscape HTML",
    hint: "Chrome, Firefox, Safari, Edge bookmarks.html",
    placeholder:
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n  <DT><H3>Development</H3>\n  <DL><p>\n    <DT><A HREF="https://react.dev">React Docs</A>\n  </DL><p>\n</DL><p>',
  },
  {
    value: "json",
    label: "ResourceVault JSON",
    hint: "Lossless v1 export with collections, tags, notes & metadata",
    placeholder:
      '{\n  "version": 1,\n  "resources": [\n    { "title": "React Docs", "url": "https://react.dev", "tags": ["React"] }\n  ]\n}',
  },
  {
    value: "csv",
    label: "CSV",
    hint: "title,url,description,resourceType,collections,tags,isFavorite,isArchived",
    placeholder:
      "title,url,description,resourceType,collections,tags,isFavorite,isArchived\nReact Docs,https://react.dev,UI library docs,documentation,Development,React;Docs,true,false",
  },
  {
    value: "markdown",
    label: "Markdown (.md)",
    hint: "Single or multiple .md notes with YAML frontmatter, #tags & wikilinks",
    placeholder:
      "---\ntitle: PostgreSQL Indexing Notes\ntags: [postgres, performance]\nurl: https://www.postgresql.org/docs/\n---\n\n# PostgreSQL Indexing\n\nKey takeaways on GIN and B-tree indexes. #database",
  },
  {
    value: "obsidian",
    label: "Obsidian Vault",
    hint: "Import an Obsidian folder, multiple .md notes, or a .zip vault archive",
    placeholder: "",
  },
];

const DUPLICATE_POLICY_OPTIONS: readonly {
  readonly value: DuplicatePolicy;
  readonly labelKey: MessageKey;
  readonly descKey: MessageKey;
}[] = [
  {
    value: "skip",
    labelKey: "importExport.policySkip",
    descKey: "importExport.policySkipDesc",
  },
  {
    value: "update",
    labelKey: "importExport.policyUpdate",
    descKey: "importExport.policyUpdateDesc",
  },
  {
    value: "create_duplicate",
    labelKey: "importExport.policyCreate",
    descKey: "importExport.policyCreateDesc",
  },
];

type ExportScopeChoice = "all" | "favorites" | "archive" | "current";

function detectFormatFromFilename(filename: string): ImportFormat | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".zip")) return "obsidian";
  return null;
}

const IGNORED_OBSIDIAN_SEGMENTS = new Set([
  ".obsidian",
  ".trash",
  ".git",
  ".stfolder",
  "node_modules",
  "__macosx",
]);

const SUPPORTED_VAULT_ATTACHMENT_EXTENSIONS = new Set([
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

function getLowerExtension(filePath: string): string {
  const clean = filePath.replaceAll("\\", "/");
  const base = clean.slice(clean.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot).toLowerCase();
}

function isIgnoredObsidianPath(relPath: string): boolean {
  const segments = relPath.replaceAll("\\", "/").split("/").filter(Boolean);
  return segments.some(
    (seg) => IGNORED_OBSIDIAN_SEGMENTS.has(seg.toLowerCase()) || seg.startsWith("."),
  );
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function actionBadgeTone(action: "create" | "update" | "skip" | "create_duplicate") {
  switch (action) {
    case "create":
      return "emerald" as const;
    case "update":
      return "blue" as const;
    case "create_duplicate":
      return "purple" as const;
    default:
      return "neutral" as const;
  }
}

export function ImportExportDialog({
  open,
  onOpenChange,
  workspaceId,
  workspaceName,
  canWrite,
  isDemoMode,
  initialTab = "import",
  activeFilters,
  onImportComplete,
  onExportComplete,
  onUnauthorized,
}: ImportExportDialogProps) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<"import" | "export">(initialTab);

  // Import state
  const [format, setFormat] = useState<ImportFormat>("html");
  const [duplicatePolicy, setDuplicatePolicy] = useState<DuplicatePolicy>("skip");
  const [content, setContent] = useState("");
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [vaultFiles, setVaultFiles] = useState<ObsidianVaultFileInputDto[]>([]);
  const [vaultMultipartFiles, setVaultMultipartFiles] = useState<
    readonly { readonly file: File; readonly relativePath: string }[]
  >([]);
  const [vaultSelectedCount, setVaultSelectedCount] = useState(0);
  const [vaultAttachmentCount, setVaultAttachmentCount] = useState(0);
  const [vaultSkippedCount, setVaultSkippedCount] = useState(0);
  const [vaultClientWarnings, setVaultClientWarnings] = useState<string[]>([]);
  const [vaultZipFile, setVaultZipFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [preserveFolders, setPreserveFolders] = useState(true);
  const [extractInlineTags, setExtractInlineTags] = useState(true);
  const [convertWikilinks, setConvertWikilinks] = useState(false);
  const [previewResult, setPreviewResult] = useState<ImportPreviewResultDto | null>(null);
  const [executeResult, setExecuteResult] = useState<ImportExecuteResultDto | null>(null);
  const [importBusy, setImportBusy] = useState<"preview" | "execute" | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  // Export state
  const [exportScope, setExportScope] = useState<ExportScopeChoice>("all");
  const [exportBusyFormat, setExportBusyFormat] = useState<ImportExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setImportError(null);
    setExportError(null);
    setPreviewResult(null);
    setExecuteResult(null);
  }, [open, initialTab]);

  const currentFormatConfig =
    FORMAT_OPTIONS.find((opt) => opt.value === format) ?? FORMAT_OPTIONS[0]!;
  const isMarkdownOrObsidian = format === "markdown" || format === "obsidian";
  const hasImportSource =
    format === "obsidian"
      ? vaultZipFile !== null || vaultMultipartFiles.length > 0 || vaultFiles.length > 0
      : format === "markdown"
        ? vaultMultipartFiles.length > 0 || vaultFiles.length > 0 || content.trim().length > 0
        : content.trim().length > 0;

  const obsidianOptions: ObsidianImportOptionsDto = {
    preserveFoldersAsCollections: preserveFolders,
    extractInlineTags,
    convertWikilinks,
  };

  const clearVaultSelection = () => {
    setVaultFiles([]);
    setVaultMultipartFiles([]);
    setVaultSelectedCount(0);
    setVaultAttachmentCount(0);
    setVaultSkippedCount(0);
    setVaultClientWarnings([]);
    setVaultZipFile(null);
    setUploadProgress(null);
    setSelectedFileName(null);
    setPreviewResult(null);
    setExecuteResult(null);
  };

  const loadMarkdownFileList = async (
    fileList: FileList,
    targetFormat: "markdown" | "obsidian",
  ) => {
    setImportError(null);
    setPreviewResult(null);
    setExecuteResult(null);
    setVaultZipFile(null);
    setUploadProgress(null);

    const collectedNotes: ObsidianVaultFileInputDto[] = [];
    const collectedMultipart: { file: File; relativePath: string }[] = [];
    const warnings: string[] = [];
    let selectedTotal = 0;
    let attachmentCount = 0;
    let skipped = 0;

    try {
      for (const file of Array.from(fileList)) {
        const relPath =
          (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        if (isIgnoredObsidianPath(relPath)) {
          skipped += 1;
          continue;
        }
        selectedTotal += 1;
        const ext = getLowerExtension(relPath);
        if (ext === ".md" || ext === ".markdown") {
          const text = await file.text();
          collectedNotes.push({
            path: relPath,
            content: text,
            lastModified: file.lastModified > 0 ? file.lastModified : undefined,
          });
          collectedMultipart.push({ file, relativePath: relPath });
          continue;
        }
        if (SUPPORTED_VAULT_ATTACHMENT_EXTENSIONS.has(ext)) {
          attachmentCount += 1;
          collectedMultipart.push({ file, relativePath: relPath });
          continue;
        }
        skipped += 1;
        if (warnings.length < 25) {
          warnings.push(`Skipped unsupported file "${relPath}".`);
        }
      }

      if (collectedNotes.length === 0) {
        setImportError(t("importExport.noMarkdownFound"));
        setVaultFiles([]);
        setVaultMultipartFiles([]);
        setVaultSelectedCount(selectedTotal);
        setVaultAttachmentCount(0);
        setVaultSkippedCount(skipped);
        setVaultClientWarnings(warnings);
        return;
      }

      const resolvedFormat: "markdown" | "obsidian" =
        targetFormat === "obsidian" || attachmentCount > 0 || collectedNotes.length > 1
          ? "obsidian"
          : "markdown";

      setFormat(resolvedFormat);
      setVaultFiles(collectedNotes);
      setVaultMultipartFiles(collectedMultipart);
      setVaultSelectedCount(selectedTotal);
      setVaultAttachmentCount(attachmentCount);
      setVaultSkippedCount(skipped);
      setVaultClientWarnings(warnings);
      if (resolvedFormat === "markdown" && collectedNotes.length === 1 && attachmentCount === 0) {
        setContent(collectedNotes[0]!.content);
        setSelectedFileName(collectedNotes[0]!.path);
      } else {
        setSelectedFileName(
          attachmentCount > 0
            ? `${collectedNotes.length} notes · ${attachmentCount} attachments`
            : `${collectedNotes.length} Markdown notes`,
        );
      }
    } catch {
      setImportError(t("validation.fileReadFailed"));
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;

    const firstFile = fileList[0]!;
    const lower = firstFile.name.toLowerCase();

    try {
      if (lower.endsWith(".zip")) {
        setFormat("obsidian");
        setVaultFiles([]);
        setVaultMultipartFiles([]);
        setVaultSelectedCount(1);
        setVaultAttachmentCount(0);
        setVaultSkippedCount(0);
        setVaultClientWarnings([]);
        setVaultZipFile(firstFile);
        setSelectedFileName(
          `${firstFile.name} (${Math.max(1, Math.round(firstFile.size / 1024))} KB)`,
        );
        setImportError(null);
        setPreviewResult(null);
        setExecuteResult(null);
        return;
      }

      if (
        fileList.length > 1 ||
        format === "obsidian" ||
        lower.endsWith(".md") ||
        lower.endsWith(".markdown")
      ) {
        await loadMarkdownFileList(
          fileList,
          fileList.length > 1 || format === "obsidian" ? "obsidian" : "markdown",
        );
        return;
      }

      setImportError(null);
      setPreviewResult(null);
      setExecuteResult(null);
      setVaultFiles([]);
      setVaultMultipartFiles([]);
      setVaultSelectedCount(0);
      setVaultAttachmentCount(0);
      setVaultClientWarnings([]);
      setVaultZipFile(null);

      const detected = detectFormatFromFilename(firstFile.name);
      if (detected) {
        setFormat(detected);
      }

      const text = await firstFile.text();
      setContent(text);
      setSelectedFileName(
        `${firstFile.name} (${Math.max(1, Math.round(firstFile.size / 1024))} KB)`,
      );
    } catch {
      setImportError(t("validation.fileReadFailed"));
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleFolderChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;
    await loadMarkdownFileList(fileList, "obsidian");
    if (folderInputRef.current) {
      folderInputRef.current.value = "";
    }
  };

  const handleZipChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFormat("obsidian");
    setVaultFiles([]);
    setVaultMultipartFiles([]);
    setVaultSelectedCount(1);
    setVaultAttachmentCount(0);
    setVaultSkippedCount(0);
    setVaultClientWarnings([]);
    setVaultZipFile(file);
    setSelectedFileName(`${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`);
    setImportError(null);
    setPreviewResult(null);
    setExecuteResult(null);
    if (zipInputRef.current) {
      zipInputRef.current.value = "";
    }
  };

  const handlePreviewImport = async () => {
    if (isDemoMode) {
      setImportError("Sign in to a live workspace to run server-side imports.");
      return;
    }
    if (!hasImportSource) {
      setImportError(t("validation.uploadOrPasteFirst"));
      return;
    }

    setImportError(null);
    setExecuteResult(null);
    setImportBusy("preview");
    setUploadProgress(vaultZipFile || vaultMultipartFiles.length > 0 ? 0 : null);
    try {
      let result: ImportPreviewResultDto;
      if (format === "obsidian" && vaultZipFile) {
        result = (await apiClient.importObsidianZip(workspaceId, vaultZipFile, {
          mode: "preview",
          duplicatePolicy,
          options: obsidianOptions,
          onProgress: setUploadProgress,
        })) as ImportPreviewResultDto;
      } else if (
        isMarkdownOrObsidian &&
        vaultMultipartFiles.length > 0 &&
        (vaultAttachmentCount > 0 || format === "obsidian")
      ) {
        result = (await apiClient.importObsidianVaultFiles(workspaceId, vaultMultipartFiles, {
          mode: "preview",
          duplicatePolicy,
          options: obsidianOptions,
          selectedFilesCount: vaultSelectedCount,
          warnings: vaultClientWarnings,
          onProgress: setUploadProgress,
        })) as ImportPreviewResultDto;
      } else {
        result = await apiClient.previewImport(workspaceId, {
          format,
          ...(vaultFiles.length > 0
            ? { files: vaultFiles }
            : { content, filename: selectedFileName ?? undefined }),
          ...(isMarkdownOrObsidian ? { options: obsidianOptions } : {}),
          duplicatePolicy,
        });
      }
      setPreviewResult(result);
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        (error as { status?: number }).status === 401
      ) {
        onUnauthorized?.();
        return;
      }
      setImportError(getErrorMessage(error, "Unable to preview import."));
    } finally {
      setImportBusy(null);
      setUploadProgress(null);
    }
  };

  const handleExecuteImport = async () => {
    if (isDemoMode) {
      setImportError("Sign in to a live workspace to run server-side imports.");
      return;
    }
    if (!hasImportSource) {
      setImportError(t("validation.uploadOrPasteFirst"));
      return;
    }

    setImportError(null);
    setImportBusy("execute");
    setUploadProgress(vaultZipFile || vaultMultipartFiles.length > 0 ? 0 : null);
    try {
      let result: ImportExecuteResultDto;
      if (format === "obsidian" && vaultZipFile) {
        result = (await apiClient.importObsidianZip(workspaceId, vaultZipFile, {
          mode: "execute",
          duplicatePolicy,
          options: obsidianOptions,
          onProgress: setUploadProgress,
        })) as ImportExecuteResultDto;
      } else if (
        isMarkdownOrObsidian &&
        vaultMultipartFiles.length > 0 &&
        (vaultAttachmentCount > 0 || format === "obsidian")
      ) {
        result = (await apiClient.importObsidianVaultFiles(workspaceId, vaultMultipartFiles, {
          mode: "execute",
          duplicatePolicy,
          options: obsidianOptions,
          selectedFilesCount: vaultSelectedCount,
          warnings: vaultClientWarnings,
          onProgress: setUploadProgress,
        })) as ImportExecuteResultDto;
      } else {
        result = await apiClient.executeImport(workspaceId, {
          format,
          ...(vaultFiles.length > 0
            ? { files: vaultFiles }
            : { content, filename: selectedFileName ?? undefined }),
          ...(isMarkdownOrObsidian ? { options: obsidianOptions } : {}),
          duplicatePolicy,
        });
      }
      setExecuteResult(result);
      setPreviewResult(null);
      onImportComplete(result);
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        (error as { status?: number }).status === 401
      ) {
        onUnauthorized?.();
        return;
      }
      setImportError(getErrorMessage(error, "Unable to complete import."));
    } finally {
      setImportBusy(null);
      setUploadProgress(null);
    }
  };

  const handleExport = async (exportFormat: ImportExportFormat) => {
    setExportError(null);

    if (isDemoMode) {
      setExportError("Sign in to a live workspace to export workspace data.");
      return;
    }

    const options: ExportWorkspaceOptionsDto =
      exportScope === "current"
        ? {
            format: exportFormat,
            view: activeFilters.view,
            collectionId: activeFilters.collectionId,
            tagIds: activeFilters.tagIds,
            q: activeFilters.q,
          }
        : {
            format: exportFormat,
            view: exportScope,
          };

    setExportBusyFormat(exportFormat);
    try {
      const result = await apiClient.exportWorkspace(workspaceId, options);
      triggerBlobDownload(result.blob, result.filename);
      onExportComplete(result.filename);
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        (error as { status?: number }).status === 401
      ) {
        onUnauthorized?.();
        return;
      }
      setExportError(getErrorMessage(error, "Unable to export workspace."));
    } finally {
      setExportBusyFormat(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("importExport.title")}</DialogTitle>
          <DialogDescription>
            {t("importExport.description", { workspace: workspaceName })}
          </DialogDescription>
        </DialogHeader>

        {/* Segmented Tab Switcher */}
        <div
          role="tablist"
          aria-label="Import or export mode"
          className="mt-4 grid grid-cols-2 rounded-lg border border-[#262626] bg-[#121212] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "import"}
            onClick={() => setActiveTab("import")}
            className={cn(
              "flex h-8 items-center justify-center gap-1.5 rounded-md text-[12.5px] font-medium transition-colors",
              activeTab === "import"
                ? "bg-[#262626] text-[#FAFAFA]"
                : "text-[#8C8C8C] hover:text-[#FAFAFA]",
            )}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{t("importExport.tabImport")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "export"}
            onClick={() => setActiveTab("export")}
            className={cn(
              "flex h-8 items-center justify-center gap-1.5 rounded-md text-[12.5px] font-medium transition-colors",
              activeTab === "export"
                ? "bg-[#262626] text-[#FAFAFA]"
                : "text-[#8C8C8C] hover:text-[#FAFAFA]",
            )}
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t("importExport.tabExport")}</span>
          </button>
        </div>

        {activeTab === "import" ? (
          <div className="mt-4 space-y-4">
            {!canWrite ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[#F59E0B]/30 bg-[#2C1E10] px-3 py-2.5 text-[12.5px] text-[#FCD34D]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{t("importExport.viewerWarning")}</span>
              </div>
            ) : null}

            {importError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2.5 text-[12.5px] text-[#FDA4AF]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FB7185]" />
                <span>{importError}</span>
              </div>
            ) : null}

            {/* Format Selector */}
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[#D4D4D4]">
                {t("importExport.sourceFormat")}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                {FORMAT_OPTIONS.map((opt) => {
                  const selected = format === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setFormat(opt.value);
                        setPreviewResult(null);
                        setExecuteResult(null);
                        if (opt.value !== "obsidian" && opt.value !== "markdown") {
                          setVaultFiles([]);
                          setVaultMultipartFiles([]);
                          setVaultSelectedCount(0);
                          setVaultAttachmentCount(0);
                          setVaultClientWarnings([]);
                          setVaultZipFile(null);
                        }
                      }}
                      className={cn(
                        "rounded-lg border px-2.5 py-2 text-left transition-colors",
                        selected
                          ? "border-[#FAFAFA]/40 bg-[#262626] text-[#FAFAFA]"
                          : "border-[#262626] bg-[#121212] text-[#A3A3A3] hover:border-[#363636] hover:text-[#FAFAFA]",
                      )}
                    >
                      <div className="truncate text-[12px] font-medium">{opt.label}</div>
                    </button>
                  );
                })}
              </div>
              <p className="text-[11.5px] text-[#737373]">{currentFormatConfig.hint}</p>
            </div>

            {/* File Upload + Obsidian Vault Picker / Paste Content */}
            {format === "obsidian" ? (
              <div className="space-y-3 rounded-xl border border-[#262626] bg-[#121212] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[12.5px] font-medium text-[#FAFAFA]">
                    <BookOpen className="h-4 w-4 text-[#A78BFA]" />
                    <span>{t("importExport.obsidianPickerTitle")}</span>
                  </div>
                  {vaultFiles.length > 0 || vaultZipFile ? (
                    <button
                      type="button"
                      onClick={clearVaultSelection}
                      className="inline-flex items-center gap-1 text-[11.5px] text-[#A3A3A3] hover:text-[#FAFAFA]"
                    >
                      <X className="h-3 w-3" />
                      <span>{t("importExport.clearSelection")}</span>
                    </button>
                  ) : null}
                </div>

                <div className="flex flex-wrap gap-2">
                  <input
                    ref={folderInputRef}
                    type="file"
                    aria-label={t("importExport.selectVaultFolder")}
                    multiple
                    {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                    onChange={handleFolderChange}
                    className="sr-only"
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    aria-label={t("importExport.selectMarkdownFiles")}
                    accept=".md,.markdown,text/markdown,text/plain"
                    multiple
                    onChange={handleFileChange}
                    className="sr-only"
                  />
                  <input
                    ref={zipInputRef}
                    type="file"
                    aria-label={t("importExport.selectVaultZip")}
                    accept=".zip,application/zip"
                    onChange={handleZipChange}
                    className="sr-only"
                  />

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => folderInputRef.current?.click()}
                    disabled={!canWrite || importBusy !== null}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>{t("importExport.selectVaultFolder")}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!canWrite || importBusy !== null}
                  >
                    <FileText className="h-3.5 w-3.5" />
                    <span>{t("importExport.selectMarkdownFiles")}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => zipInputRef.current?.click()}
                    disabled={!canWrite || importBusy !== null}
                  >
                    <FileArchive className="h-3.5 w-3.5" />
                    <span>{t("importExport.selectVaultZip")}</span>
                  </Button>
                </div>

                {vaultZipFile ? (
                  <div className="rounded-lg border border-[#34D399]/30 bg-[#112820]/50 px-3 py-2 text-[12px] text-[#A7F3D0]">
                    {t("importExport.obsidianZipSelected", {
                      name: vaultZipFile.name,
                      kb: Math.max(1, Math.round(vaultZipFile.size / 1024)),
                    })}
                  </div>
                ) : vaultFiles.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="rounded-lg border border-[#34D399]/30 bg-[#112820]/50 px-3 py-2 text-[12px] text-[#A7F3D0]">
                      {vaultAttachmentCount > 0
                        ? t("importExport.obsidianFilesAndAttachmentsSelected", {
                            count: vaultFiles.length,
                            attachments: vaultAttachmentCount,
                            skipped: vaultSkippedCount,
                          })
                        : t("importExport.obsidianFilesSelected", {
                            count: vaultFiles.length,
                            skipped: vaultSkippedCount,
                          })}
                    </div>
                    {vaultClientWarnings.length > 0 ? (
                      <div className="rounded-lg border border-[#F59E0B]/30 bg-[#2C1E10]/60 px-3 py-2 text-[11.5px] text-[#FDE68A]">
                        {vaultClientWarnings.slice(0, 3).map((warn, idx) => (
                          <div key={`${warn}-${idx}`}>{warn}</div>
                        ))}
                        {vaultClientWarnings.length > 3 ? (
                          <div className="text-[#FBBF24]">
                            +{vaultClientWarnings.length - 3} more unsupported files skipped
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-[11.5px] text-[#737373]">{t("importExport.obsidianHelper")}</p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="import-content-input"
                    className="text-[12px] font-medium text-[#D4D4D4]"
                  >
                    {t("importExport.uploadOrPaste")}
                  </label>
                  <div className="flex items-center gap-2">
                    {selectedFileName ? (
                      <span className="max-w-[200px] truncate text-[11.5px] text-[#34D399]">
                        {selectedFileName}
                      </span>
                    ) : null}
                    <input
                      ref={fileInputRef}
                      type="file"
                      aria-label="Upload import file"
                      accept=".html,.htm,.json,.csv,.md,.markdown,.zip,text/html,application/json,text/csv,text/markdown,application/zip"
                      multiple={format === "markdown"}
                      onChange={handleFileChange}
                      className="sr-only"
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={!canWrite || importBusy !== null}
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {t("importExport.chooseFile")}
                    </Button>
                  </div>
                </div>

                <Textarea
                  id="import-content-input"
                  aria-label="Import content"
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value);
                    setVaultFiles([]);
                    setVaultMultipartFiles([]);
                    setVaultAttachmentCount(0);
                    setPreviewResult(null);
                    setExecuteResult(null);
                  }}
                  placeholder={currentFormatConfig.placeholder}
                  rows={6}
                  disabled={!canWrite || importBusy !== null}
                  className="font-mono text-[12px]"
                />
              </div>
            )}

            {/* Markdown & Obsidian Import Options */}
            {isMarkdownOrObsidian ? (
              <div className="space-y-2 rounded-lg border border-[#222222] bg-[#121212] p-3 text-[12px]">
                <label className="flex items-center gap-2.5 text-[#D4D4D4]">
                  <input
                    type="checkbox"
                    checked={preserveFolders}
                    onChange={(e) => {
                      setPreserveFolders(e.target.checked);
                      setPreviewResult(null);
                    }}
                    className="h-3.5 w-3.5 rounded border-[#3A3A3A] bg-[#0A0A0A]"
                  />
                  <span>{t("importExport.optionPreserveFolders")}</span>
                </label>
                <label className="flex items-center gap-2.5 text-[#D4D4D4]">
                  <input
                    type="checkbox"
                    checked={extractInlineTags}
                    onChange={(e) => {
                      setExtractInlineTags(e.target.checked);
                      setPreviewResult(null);
                    }}
                    className="h-3.5 w-3.5 rounded border-[#3A3A3A] bg-[#0A0A0A]"
                  />
                  <span>{t("importExport.optionExtractTags")}</span>
                </label>
                <label className="flex items-center gap-2.5 text-[#D4D4D4]">
                  <input
                    type="checkbox"
                    checked={convertWikilinks}
                    onChange={(e) => {
                      setConvertWikilinks(e.target.checked);
                      setPreviewResult(null);
                    }}
                    className="h-3.5 w-3.5 rounded border-[#3A3A3A] bg-[#0A0A0A]"
                  />
                  <span>{t("importExport.optionConvertWikilinks")}</span>
                </label>
              </div>
            ) : null}

            {/* Duplicate Policy */}
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[#D4D4D4]">
                {t("importExport.duplicatePolicy")}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {DUPLICATE_POLICY_OPTIONS.map((policy) => {
                  const selected = duplicatePolicy === policy.value;
                  return (
                    <button
                      key={policy.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setDuplicatePolicy(policy.value);
                        setPreviewResult(null);
                      }}
                      className={cn(
                        "rounded-lg border px-3 py-2 text-left transition-colors",
                        selected
                          ? "border-[#FAFAFA]/40 bg-[#262626] text-[#FAFAFA]"
                          : "border-[#262626] bg-[#121212] text-[#A3A3A3] hover:border-[#363636] hover:text-[#FAFAFA]",
                      )}
                    >
                      <div className="text-[12px] font-medium">{t(policy.labelKey)}</div>
                      <div className="mt-0.5 text-[11px] leading-snug text-[#737373]">
                        {t(policy.descKey)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Upload / Import Progress */}
            {importBusy !== null && uploadProgress !== null ? (
              <div
                data-testid="import-progress"
                role="status"
                className="space-y-1.5 rounded-lg border border-[#262626] bg-[#121212] px-3 py-2.5"
              >
                <div className="flex items-center justify-between text-[11.5px] text-[#D4D4D4]">
                  <span>
                    {uploadProgress < 100
                      ? t("importExport.uploadingVault", { percent: uploadProgress })
                      : importBusy === "preview"
                        ? t("importExport.analyzingVault")
                        : t("importExport.importingVault")}
                  </span>
                  <span className="tabular-nums text-[#8C8C8C]">{uploadProgress}%</span>
                </div>
                <progress
                  value={uploadProgress}
                  max={100}
                  aria-label="Import upload progress"
                  className="h-1.5 w-full overflow-hidden rounded-full bg-[#222222] [&::-moz-progress-bar]:bg-[#60A5FA] [&::-webkit-progress-bar]:bg-[#222222] [&::-webkit-progress-value]:bg-[#60A5FA]"
                />
              </div>
            ) : null}

            {/* Dry-Run Preview Results */}
            {previewResult ? (
              <div
                data-testid="import-preview-summary"
                className="space-y-3 rounded-xl border border-[#2A2A2A] bg-[#111111] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[#FAFAFA]">
                    <Sparkles className="h-4 w-4 text-[#60A5FA]" />
                    <span>{t("importExport.importPreview")}</span>
                  </div>
                  <Badge tone="neutral" size="card">
                    Policy: {previewResult.duplicatePolicy}
                  </Badge>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border border-[#222222] bg-[#161616] px-2.5 py-2">
                    <div className="text-[16px] font-bold text-[#FAFAFA] tabular-nums">
                      {previewResult.total}
                    </div>
                    <div className="text-[11px] text-[#8C8C8C]">{t("importExport.total")}</div>
                  </div>
                  <div className="rounded-lg border border-[#222222] bg-[#161616] px-2.5 py-2">
                    <div className="text-[16px] font-bold text-[#34D399] tabular-nums">
                      {previewResult.valid}
                    </div>
                    <div className="text-[11px] text-[#8C8C8C]">{t("importExport.valid")}</div>
                  </div>
                  <div className="rounded-lg border border-[#222222] bg-[#161616] px-2.5 py-2">
                    <div className="text-[16px] font-bold text-[#FBBF24] tabular-nums">
                      {previewResult.duplicates}
                    </div>
                    <div className="text-[11px] text-[#8C8C8C]">{t("importExport.duplicates")}</div>
                  </div>
                  <div className="rounded-lg border border-[#222222] bg-[#161616] px-2.5 py-2">
                    <div className="text-[16px] font-bold text-[#FB7185] tabular-nums">
                      {previewResult.invalid}
                    </div>
                    <div className="text-[11px] text-[#8C8C8C]">{t("importExport.invalid")}</div>
                  </div>
                </div>

                {previewResult.selectedFilesCount !== undefined ||
                previewResult.detectedAttachmentCount !== undefined ||
                (previewResult.resolvedLinksCount ?? 0) +
                  (previewResult.unresolvedLinksCount ?? 0) >
                  0 ? (
                  <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#A3A3A3]">
                    {previewResult.selectedFilesCount !== undefined ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#262626] bg-[#161616] px-2 py-1">
                        <FileText className="h-3 w-3 text-[#8C8C8C]" />
                        {t("importExport.previewSelectedFiles", {
                          selected: previewResult.selectedFilesCount,
                          markdown: previewResult.detectedMarkdownCount ?? previewResult.total,
                        })}
                      </span>
                    ) : null}
                    {(previewResult.detectedAttachmentCount ?? 0) > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#262626] bg-[#161616] px-2 py-1 text-[#A7F3D0]">
                        <Paperclip className="h-3 w-3" />
                        {t("importExport.previewAttachments", {
                          count: previewResult.detectedAttachmentCount ?? 0,
                        })}
                      </span>
                    ) : null}
                    {(previewResult.resolvedLinksCount ?? 0) +
                      (previewResult.unresolvedLinksCount ?? 0) >
                    0 ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#262626] bg-[#161616] px-2 py-1 text-[#93C5FD]">
                        <Link2 className="h-3 w-3" />
                        {t("importExport.previewLinks", {
                          resolved: previewResult.resolvedLinksCount ?? 0,
                          unresolved: previewResult.unresolvedLinksCount ?? 0,
                        })}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {previewResult.folderStructure && previewResult.folderStructure.length > 0 ? (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                      {t("importExport.folderStructure")} ({previewResult.folderStructure.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {previewResult.folderStructure.slice(0, 12).map((folder) => (
                        <Badge key={folder} tone="neutral" size="card">
                          {folder}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {previewResult.newCollections.length > 0 ? (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                      New Collections ({previewResult.newCollections.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {previewResult.newCollections.slice(0, 12).map((col) => (
                        <Badge key={col} tone="purple" size="card">
                          {col}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {previewResult.newTags.length > 0 ? (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                      New Tags ({previewResult.newTags.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {previewResult.newTags.slice(0, 12).map((tag) => (
                        <Badge key={tag} tone="cyan" size="card">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}

                {previewResult.sampleItems.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                      Sample Items
                    </div>
                    <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                      {previewResult.sampleItems.slice(0, 10).map((item) => (
                        <div
                          key={`${item.index}-${item.title}`}
                          className="flex items-center justify-between gap-2 rounded-md border border-[#222222] bg-[#161616] px-2.5 py-1.5 text-[12px]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-[#FAFAFA]">{item.title}</div>
                            {item.url ? (
                              <div className="truncate text-[11px] text-[#737373]">{item.url}</div>
                            ) : item.sourcePath ? (
                              <div className="truncate text-[11px] text-[#737373]">
                                {item.sourcePath}
                                {item.wikilinksCount ? ` · ${item.wikilinksCount} links` : ""}
                                {item.attachmentsCount
                                  ? ` · ${item.attachmentsCount} attachments`
                                  : ""}
                              </div>
                            ) : null}
                          </div>
                          <Badge tone={actionBadgeTone(item.action)} size="card">
                            {item.action}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {previewResult.warnings && previewResult.warnings.length > 0 ? (
                  <div className="space-y-1 rounded-lg border border-[#F59E0B]/30 bg-[#2C1E10]/60 p-2.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#FCD34D]">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {t("importExport.warningsTitle")} ({previewResult.warnings.length})
                      </span>
                    </div>
                    <ul className="max-h-24 space-y-0.5 overflow-y-auto text-[11.5px] text-[#FDE68A]">
                      {previewResult.warnings.slice(0, 8).map((warn, idx) => (
                        <li key={`${warn}-${idx}`}>{warn}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {previewResult.errors.length > 0 ? (
                  <div className="space-y-1 rounded-lg border border-[#FB7185]/30 bg-[#32161E]/60 p-2.5">
                    <div className="text-[11px] font-semibold text-[#FDA4AF]">
                      Rejected / Invalid Entries ({previewResult.errors.length})
                    </div>
                    <ul className="max-h-24 space-y-0.5 overflow-y-auto text-[11.5px] text-[#FECDD3]">
                      {previewResult.errors.slice(0, 8).map((err) => (
                        <li key={`${err.index}-${err.message}`}>
                          Row {err.index + 1}: {err.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Execute Import Result */}
            {executeResult ? (
              <div
                data-testid="import-execute-summary"
                role="status"
                className="space-y-2 rounded-xl border border-[#34D399]/30 bg-[#112820]/60 p-4"
              >
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[#6EE7B7]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{t("importExport.importCompleted")}</span>
                </div>
                <p className="text-[12.5px] text-[#D1FAE5]">
                  Created <strong>{executeResult.created}</strong>, updated{" "}
                  <strong>{executeResult.updated}</strong>, skipped{" "}
                  <strong>{executeResult.skipped}</strong>
                  {executeResult.failed > 0 ? (
                    <>
                      , rejected <strong>{executeResult.failed}</strong>
                    </>
                  ) : null}
                  . Added {executeResult.collectionsCreated} collections and{" "}
                  {executeResult.tagsCreated} tags.
                </p>
                {(executeResult.attachmentsImported ?? 0) > 0 ||
                (executeResult.attachmentsDeduplicated ?? 0) > 0 ||
                (executeResult.linksResolved ?? 0) > 0 ||
                (executeResult.unresolvedLinks ?? 0) > 0 ? (
                  <div className="flex flex-wrap gap-2 text-[11.5px] text-[#A7F3D0]">
                    {(executeResult.attachmentsImported ?? 0) > 0 ? (
                      <span>
                        Attachments imported: <strong>{executeResult.attachmentsImported}</strong>
                      </span>
                    ) : null}
                    {(executeResult.attachmentsDeduplicated ?? 0) > 0 ? (
                      <span>
                        Attachments deduplicated:{" "}
                        <strong>{executeResult.attachmentsDeduplicated}</strong>
                      </span>
                    ) : null}
                    {(executeResult.linksResolved ?? 0) > 0 ? (
                      <span>
                        Internal links resolved: <strong>{executeResult.linksResolved}</strong>
                      </span>
                    ) : null}
                    {(executeResult.unresolvedLinks ?? 0) > 0 ? (
                      <span>
                        Unresolved links preserved: <strong>{executeResult.unresolvedLinks}</strong>
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {executeResult.warnings && executeResult.warnings.length > 0 ? (
                  <ul className="max-h-24 space-y-0.5 overflow-y-auto pt-1 text-[11.5px] text-[#FDE68A]">
                    {executeResult.warnings.slice(0, 6).map((warn, idx) => (
                      <li key={`${warn}-${idx}`}>{warn}</li>
                    ))}
                  </ul>
                ) : null}
                {executeResult.errors.length > 0 ? (
                  <ul className="max-h-24 space-y-0.5 overflow-y-auto pt-1 text-[11.5px] text-[#FECDD3]">
                    {executeResult.errors.slice(0, 6).map((err) => (
                      <li key={`${err.index}-${err.message}`}>
                        Row {err.index + 1}: {err.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                {t("dialog.close")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={handlePreviewImport}
                disabled={!canWrite || !hasImportSource || importBusy !== null}
              >
                {importBusy === "preview" ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t("importExport.previewing")}
                  </>
                ) : (
                  t("importExport.previewImport")
                )}
              </Button>
              <Button
                type="button"
                onClick={handleExecuteImport}
                disabled={!canWrite || !hasImportSource || importBusy !== null}
              >
                {importBusy === "execute" ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t("importExport.importing")}
                  </>
                ) : (
                  t("importExport.executeImport")
                )}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {exportError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[#FB7185]/30 bg-[#32161E] px-3 py-2.5 text-[12.5px] text-[#FDA4AF]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FB7185]" />
                <span>{exportError}</span>
              </div>
            ) : null}

            {/* Export Scope */}
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[#D4D4D4]">
                {t("importExport.exportScope")}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(
                  [
                    { value: "all", label: t("nav.allResources") },
                    { value: "favorites", label: t("nav.favorites") },
                    { value: "archive", label: t("nav.archive") },
                    { value: "current", label: t("importExport.currentFilters") },
                  ] as const
                ).map((item) => {
                  const selected = exportScope === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setExportScope(item.value)}
                      className={cn(
                        "rounded-lg border px-3 py-2 text-[12px] font-medium transition-colors",
                        selected
                          ? "border-[#FAFAFA]/40 bg-[#262626] text-[#FAFAFA]"
                          : "border-[#262626] bg-[#121212] text-[#A3A3A3] hover:border-[#363636] hover:text-[#FAFAFA]",
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Format Download Cards */}
            <div className="space-y-2.5">
              {(
                [
                  {
                    format: "json" as const,
                    title: "ResourceVault JSON",
                    description: t("importExport.jsonDesc"),
                    icon: FileJson,
                    buttonLabel: t("importExport.exportJson"),
                  },
                  {
                    format: "html" as const,
                    title: "Netscape Bookmarks HTML",
                    description: t("importExport.htmlDesc"),
                    icon: FileCode2,
                    buttonLabel: t("importExport.exportHtml"),
                  },
                  {
                    format: "csv" as const,
                    title: "CSV Spreadsheet",
                    description: t("importExport.csvDesc"),
                    icon: FileSpreadsheet,
                    buttonLabel: t("importExport.exportCsv"),
                  },
                ] as const
              ).map((entry) => {
                const Icon = entry.icon;
                const busy = exportBusyFormat === entry.format;
                return (
                  <div
                    key={entry.format}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-[#242424] bg-[#121212] p-3.5 sm:flex-row sm:items-center"
                  >
                    <div className="flex items-start gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#2A2A2A] bg-[#1A1A1A] text-[#D4D4D4]">
                        <Icon className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-[13px] font-semibold text-[#FAFAFA]">
                          {entry.title}
                        </div>
                        <p className="mt-0.5 text-[12px] leading-snug text-[#8C8C8C]">
                          {entry.description}
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={exportBusyFormat !== null}
                      onClick={() => handleExport(entry.format)}
                      className="shrink-0"
                    >
                      {busy ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {t("importExport.exporting")}
                        </>
                      ) : (
                        <>
                          <Download className="h-3.5 w-3.5" />
                          {entry.buttonLabel}
                        </>
                      )}
                    </Button>
                  </div>
                );
              })}
            </div>

            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                {t("dialog.close")}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
