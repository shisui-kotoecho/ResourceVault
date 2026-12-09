import type { TagTone } from "@rv/types";

const SVG_NS = "http://www.w3.org/2000/svg";

const VALID_TAG_TONES = new Set<TagTone>([
  "neutral",
  "blue",
  "purple",
  "cyan",
  "emerald",
  "amber",
  "rose",
]);

export function normalizeTagTone(color: string | null | undefined): TagTone {
  if (color && VALID_TAG_TONES.has(color as TagTone)) {
    return color as TagTone;
  }
  return "neutral";
}

export function clearChildren(node: HTMLElement): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

/**
 * Executes a DOM re-render while preserving focus and text cursor selection on any
 * focused control with an `id` inside `root` (preventing background sync or async status
 * updates from interrupting user typing).
 */
export function preserveFocusAroundRender(root: HTMLElement, renderFn: () => void): void {
  const active =
    typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
  const activeId = active && root.contains(active) && active.id ? active.id : null;

  let selStart: number | null = null;
  let selEnd: number | null = null;
  let selDirection: "forward" | "backward" | "none" | undefined;

  if (activeId && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) {
    try {
      selStart = active.selectionStart;
      selEnd = active.selectionEnd;
      selDirection = active.selectionDirection ?? undefined;
    } catch {
      // Some input types (e.g. url in older engines) may not expose selectionStart.
    }
  }

  renderFn();

  if (!activeId) {
    return;
  }

  const nextActive = document.getElementById(activeId);
  if (!nextActive || !root.contains(nextActive)) {
    return;
  }

  nextActive.focus({ preventScroll: true });
  if (
    selStart !== null &&
    selEnd !== null &&
    (nextActive instanceof HTMLInputElement || nextActive instanceof HTMLTextAreaElement)
  ) {
    try {
      nextActive.setSelectionRange(selStart, selEnd, selDirection);
    } catch {
      // Ignore unsupported selection range restoration.
    }
  }
}

export function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: {
    readonly className?: string;
    readonly text?: string;
    readonly attrs?: Record<string, string>;
  } = {},
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (options.className) {
    el.className = options.className;
  }
  if (options.text !== undefined) {
    el.textContent = options.text;
  }
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      el.setAttribute(key, value);
    }
  }
  return el;
}

export type ExtensionIconName =
  | "vault"
  | "sync"
  | "external"
  | "settings"
  | "heart"
  | "heart-filled"
  | "check"
  | "alert"
  | "eye"
  | "eye-off"
  | "plus";

export function createSvgIcon(name: ExtensionIconName, size = 14): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const addPath = (d: string, extra: Record<string, string> = {}) => {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    for (const [k, v] of Object.entries(extra)) {
      path.setAttribute(k, v);
    }
    svg.appendChild(path);
  };

  const addCircle = (cx: string, cy: string, r: string) => {
    const circle = document.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", cx);
    circle.setAttribute("cy", cy);
    circle.setAttribute("r", r);
    svg.appendChild(circle);
  };

  switch (name) {
    case "vault":
      addPath("M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z");
      break;
    case "sync":
      addPath("M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8");
      addPath("M3 3v5h5");
      addPath("M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16");
      addPath("M16 16h5v5");
      break;
    case "external":
      addPath("M15 3h6v6");
      addPath("M10 14 21 3");
      addPath("M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6");
      break;
    case "settings":
      addCircle("12", "12", "3");
      addPath(
        "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
      );
      break;
    case "heart":
      addPath(
        "M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z",
      );
      break;
    case "heart-filled":
      addPath(
        "M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z",
        { fill: "currentColor" },
      );
      break;
    case "check":
      addPath("M20 6 9 17l-5-5");
      break;
    case "alert":
      addCircle("12", "12", "10");
      addPath("M12 8v4");
      addPath("M12 16h.01");
      break;
    case "eye":
      addPath("M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z");
      addCircle("12", "12", "3");
      break;
    case "eye-off":
      addPath("M9.88 9.88a3 3 0 1 0 4.24 4.24");
      addPath("M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68");
      addPath("M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61");
      addPath("m2 2 20 20");
      break;
    case "plus":
      addPath("M12 5v14");
      addPath("M5 12h14");
      break;
  }

  return svg;
}

export function formatSyncTimestamp(iso: string | null): string {
  if (!iso) {
    return "Never synced";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Synced";
  }
  try {
    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}
