import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { SAFE_MARKDOWN_SCHEMA, transformSafeMarkdownUrl } from "../../lib/safe-markdown-config";

function renderSafeMarkdown(content: string): string {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkGfm],
        rehypePlugins: [[rehypeSanitize, SAFE_MARKDOWN_SCHEMA]],
        urlTransform: transformSafeMarkdownUrl,
        components: {
          a: ({ href, children }) =>
            href
              ? createElement("a", { href, target: "_blank", rel: "noopener noreferrer" }, children)
              : createElement("span", null, children),
          img: ({ src, alt }) =>
            typeof src === "string" && src.length > 0
              ? createElement("img", { src, alt: alt ?? "" })
              : null,
        },
      },
      content,
    ),
  );
}

describe("SafeMarkdown (rehype-sanitize XSS regression)", () => {
  it("renders standard GFM headings, emphasis, lists, code, and safe https links", () => {
    const html = renderSafeMarkdown(
      "# Title\n\n**Bold** and `inline` with [Docs](https://example.org/docs)\n\n- item 1\n- item 2",
    );
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>Bold</strong>");
    expect(html).toContain("<code>inline</code>");
    expect(html).toContain('href="https://example.org/docs"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("<li>item 1</li>");
  });

  it("strips script, iframe, svg, inline event handlers, and javascript: URLs", () => {
    const xssPayload = [
      '<script>alert("xss")</script>',
      '<img src="https://evil.test/x.png" onerror="alert(1)" />',
      '<svg onload="alert(1)"><circle r="10"/></svg>',
      '<iframe src="https://evil.test"></iframe>',
      "[Click me](javascript:alert(1))",
      "[Data link](data:text/html,<script>alert(1)</script>)",
    ].join("\n\n");

    const html = renderSafeMarkdown(xssPayload);

    expect(html.toLowerCase()).not.toContain("<script");
    expect(html.toLowerCase()).not.toContain("<iframe");
    expect(html.toLowerCase()).not.toContain("<svg");
    expect(html.toLowerCase()).not.toContain("onerror=");
    expect(html.toLowerCase()).not.toContain("onload=");
    expect(html.toLowerCase()).not.toContain("javascript:");
    expect(html.toLowerCase()).not.toContain("data:text/html");
  });

  it("permits strictly validated same-origin workspace attachment URLs and blocks arbitrary relative or traversal paths", () => {
    const validInline =
      "/api/v1/workspaces/11111111-1111-4111-8111-111111111111/attachments/22222222-2222-4222-8222-222222222222/download?inline=1";
    const validDownload =
      "/api/v1/workspaces/11111111-1111-4111-8111-111111111111/attachments/22222222-2222-4222-8222-222222222222/download";

    expect(transformSafeMarkdownUrl(validInline)).toBe(validInline);
    expect(transformSafeMarkdownUrl(validDownload)).toBe(validDownload);

    // Reject arbitrary relative paths, path traversal, and non-UUID attachment paths
    expect(transformSafeMarkdownUrl("/api/v1/workspaces/../../etc/passwd")).toBe("");
    expect(transformSafeMarkdownUrl("/admin/settings")).toBe("");
    expect(transformSafeMarkdownUrl("./assets/local.png")).toBe("");
    expect(transformSafeMarkdownUrl(`${validDownload}?inline=1&evil=1`)).toBe("");
    expect(transformSafeMarkdownUrl("vbscript:msgbox(1)")).toBe("");

    const html = renderSafeMarkdown(
      `![Architecture](${validInline})\n\n[Spec PDF](${validDownload})\n\n![Blocked](./relative.png)`,
    );
    expect(html).toContain(`src="${validInline}"`);
    expect(html).toContain(`href="${validDownload}"`);
    expect(html).not.toContain("./relative.png");
  });
});
