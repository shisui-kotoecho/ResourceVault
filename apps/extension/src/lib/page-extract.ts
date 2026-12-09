import type { BuiltInResourceTypeSlug, ResourceDto } from "@rv/types";
import type { ExtensionBrowserAdapter } from "./browser-api";

const TRACKING_PARAM_NAMES = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "ref_url",
]);

export interface ExtensionResourceTypeOption {
  readonly slug: BuiltInResourceTypeSlug;
  readonly label: string;
}

export const EXTENSION_RESOURCE_TYPE_OPTIONS: readonly ExtensionResourceTypeOption[] = [
  { slug: "bookmark", label: "Bookmark" },
  { slug: "website", label: "Website" },
  { slug: "article", label: "Article" },
  { slug: "documentation", label: "Documentation" },
  { slug: "video", label: "Video" },
  { slug: "course", label: "Course" },
  { slug: "tutorial", label: "Tutorial" },
  { slug: "github_repository", label: "GitHub Repository" },
  { slug: "software_tool", label: "Software Tool" },
  { slug: "ai_tool", label: "AI Tool" },
  { slug: "note", label: "Note" },
  { slug: "idea", label: "Idea" },
  { slug: "job", label: "Job" },
  { slug: "opportunity", label: "Opportunity" },
] as const;

export interface SelectionNoteInput {
  readonly selectedText: string;
  readonly pageTitle?: string | null;
  readonly pageUrl?: string | null;
}

export interface SelectionNotePayload {
  readonly title: string;
  readonly url: string | null;
  readonly description: string;
  readonly notes: string;
  readonly resourceTypeSlug: "note";
  readonly metadata: {
    readonly captureSource: "extension_selection";
    readonly sourceUrl?: string;
    readonly sourceTitle?: string;
  };
}

export interface ExtractedTabMetadata {
  readonly tabId?: number;
  readonly title: string;
  readonly url: string;
  readonly description: string;
  readonly selectedText: string;
  readonly faviconUrl: string | null;
  readonly isCapturable: boolean;
}

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_PARAM_NAMES.has(lower);
}

/**
 * Returns true strictly for `http:` and `https:` URLs with a valid hostname.
 * Rejects internal browser pages (`chrome://`, `about:`, `edge://`, `moz-extension://`),
 * `file://`, `javascript:`, and malformed strings.
 */
export function isCapturablePageUrl(url: string | null | undefined): boolean {
  if (typeof url !== "string") {
    return false;
  }
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname.trim().length > 0
    );
  } catch {
    return false;
  }
}

/**
 * Normalizes an HTTP(S) URL for duplicate detection against saved ResourceVault items.
 * Strips `utm_*`, `fbclid`, `gclid`, `ref`, etc., lowercases host, strips leading `www.`,
 * drops default ports (`:80` / `:443`), removes trailing path slashes and hash fragments,
 * and sorts remaining query parameters deterministically.
 */
export function normalizePageUrlForComparison(rawUrl: string | null | undefined): string | null {
  if (!isCapturablePageUrl(rawUrl)) {
    return null;
  }

  const parsed = new URL((rawUrl as string).trim());
  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");

  let port = parsed.port;
  if ((protocol === "http:" && port === "80") || (protocol === "https:" && port === "443")) {
    port = "";
  }

  const normalizedPathname = parsed.pathname.replace(/\/+$/, "");

  const keptParams: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!isTrackingParam(key)) {
      keptParams.push([key, value]);
    }
  }
  keptParams.sort(([aKey, aVal], [bKey, bVal]) =>
    aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
  );

  const queryStr = keptParams.length > 0 ? `?${new URLSearchParams(keptParams).toString()}` : "";
  const hostPort = port ? `${hostname}:${port}` : hostname;
  return `${protocol}//${hostPort}${normalizedPathname}${queryStr}`;
}

/**
 * Finds the first active (non-trashed) saved resource matching `pageUrl` by normalized URL.
 * Prefers non-archived active items when multiple matches exist.
 */
export function findMatchingSavedResource(
  pageUrl: string | null | undefined,
  candidates: readonly ResourceDto[],
): ResourceDto | null {
  const target = normalizePageUrlForComparison(pageUrl);
  if (!target || candidates.length === 0) {
    return null;
  }

  let archivedFallback: ResourceDto | null = null;

  for (const candidate of candidates) {
    if (candidate.isTrashed) {
      continue;
    }

    const candidateNormalized =
      normalizePageUrlForComparison(candidate.normalizedUrl) ??
      normalizePageUrlForComparison(candidate.url);

    if (candidateNormalized !== target) {
      continue;
    }

    if (!candidate.isArchived) {
      return candidate;
    }

    if (!archivedFallback) {
      archivedFallback = candidate;
    }
  }

  return archivedFallback;
}

function clampText(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

/**
 * Builds a clean, ready-to-save `note` resource payload from highlighted text on a web page.
 * Prefills title, concise summary description, and Markdown blockquote + source link in `notes`.
 */
export function buildSelectionNotePayload(input: SelectionNoteInput): SelectionNotePayload {
  const normalizedSelection = input.selectedText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();

  if (normalizedSelection.length === 0) {
    throw new Error("Selected text must not be empty.");
  }

  const cleanPageTitle = typeof input.pageTitle === "string" ? input.pageTitle.trim() : "";
  const validPageUrl = isCapturablePageUrl(input.pageUrl) ? (input.pageUrl as string).trim() : null;

  const singleLineExcerpt = normalizedSelection.replace(/\s+/g, " ").trim();
  const title = cleanPageTitle
    ? clampText(`Note: ${cleanPageTitle}`, 300)
    : clampText(singleLineExcerpt, 90);

  const description = clampText(singleLineExcerpt, 240);

  const quotedLines = normalizedSelection
    .split("\n")
    .map((line) => (line.trim().length > 0 ? `> ${line}` : ">"))
    .join("\n");

  let sourceLine = "";
  if (validPageUrl) {
    if (cleanPageTitle) {
      const safeLabel = cleanPageTitle.replace(/[[\]]/g, "");
      sourceLine = `\n\nSource: [${safeLabel}](${validPageUrl})`;
    } else {
      sourceLine = `\n\nSource: ${validPageUrl}`;
    }
  } else if (cleanPageTitle) {
    sourceLine = `\n\nSource: ${cleanPageTitle}`;
  }

  const notes = `${quotedLines}${sourceLine}`;

  return {
    title,
    url: validPageUrl,
    description,
    notes,
    resourceTypeSlug: "note",
    metadata: {
      captureSource: "extension_selection",
      ...(validPageUrl ? { sourceUrl: validPageUrl } : {}),
      ...(cleanPageTitle ? { sourceTitle: cleanPageTitle } : {}),
    },
  };
}

/**
 * Self-contained DOM extractor injected on demand via `scripting.executeScript`.
 * Intentionally has zero external closures so browsers can serialize it cleanly.
 */
function readPageMetadataFromDom(): {
  readonly title: string;
  readonly url: string;
  readonly description: string;
  readonly selectedText: string;
} {
  const getMetaContent = (selector: string): string => {
    const el = document.querySelector(selector);
    const content = el?.getAttribute("content");
    return typeof content === "string" ? content.trim() : "";
  };

  const description =
    getMetaContent('meta[name="description"]') ||
    getMetaContent('meta[property="og:description"]') ||
    getMetaContent('meta[name="twitter:description"]');

  const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
  const selectedText = selection ? selection.toString().trim() : "";

  return {
    title: (document.title || "").trim(),
    url: window.location?.href || "",
    description,
    selectedText,
  };
}

/**
 * Extracts active tab title, URL, meta description, and selected text.
 * Uses `activeTab` + on-demand `scripting.executeScript` only for capturable HTTP(S) pages,
 * gracefully falling back to tab properties if injection is restricted (e.g. web stores or PDFs).
 */
export async function extractActiveTabMetadata(
  adapter: Pick<ExtensionBrowserAdapter, "tabs" | "scripting">,
): Promise<ExtractedTabMetadata | null> {
  const tabs = await adapter.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs[0];
  if (!activeTab) {
    return null;
  }

  const tabUrl = typeof activeTab.url === "string" ? activeTab.url.trim() : "";
  const tabTitle = typeof activeTab.title === "string" ? activeTab.title.trim() : "";
  const faviconUrl = isCapturablePageUrl(activeTab.favIconUrl)
    ? (activeTab.favIconUrl as string).trim()
    : null;
  const capturable = isCapturablePageUrl(tabUrl);

  const fallback: ExtractedTabMetadata = {
    tabId: activeTab.id,
    title: tabTitle,
    url: tabUrl,
    description: "",
    selectedText: "",
    faviconUrl,
    isCapturable: capturable,
  };

  if (!capturable || activeTab.id === undefined) {
    return fallback;
  }

  try {
    const results = await adapter.scripting.executeScript({
      target: { tabId: activeTab.id },
      func: readPageMetadataFromDom,
    });
    const extracted = results[0]?.result;
    if (!extracted) {
      return fallback;
    }

    const resolvedUrl = isCapturablePageUrl(extracted.url) ? extracted.url.trim() : tabUrl;
    return {
      tabId: activeTab.id,
      title: extracted.title || tabTitle,
      url: resolvedUrl,
      description: extracted.description || "",
      selectedText: extracted.selectedText || "",
      faviconUrl,
      isCapturable: isCapturablePageUrl(resolvedUrl),
    };
  } catch {
    // Gracefully fall back on browser-protected pages (e.g. Chrome Web Store, AMO, PDF viewer).
    return fallback;
  }
}
