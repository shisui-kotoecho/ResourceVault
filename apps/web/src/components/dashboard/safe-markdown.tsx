"use client";

import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { SAFE_MARKDOWN_SCHEMA, transformSafeMarkdownUrl } from "@/lib/safe-markdown-config";

interface SafeMarkdownProps {
  readonly content: string;
}

export function SafeMarkdown({ content }: SafeMarkdownProps) {
  return (
    <div
      data-testid="safe-markdown"
      className="space-y-2.5 text-[13px] leading-relaxed text-[#D4D4D4] [&_a]:text-[#60A5FA] [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:border-l-2 [&_blockquote]:border-[#3A3A3A] [&_blockquote]:pl-3 [&_blockquote]:text-[#A3A3A3] [&_code]:rounded [&_code]:bg-[#0B0B0B] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] [&_code]:text-[#FAFAFA] [&_h1]:text-[16px] [&_h1]:font-semibold [&_h1]:text-[#FAFAFA] [&_h2]:text-[15px] [&_h2]:font-semibold [&_h2]:text-[#FAFAFA] [&_h3]:text-[14px] [&_h3]:font-semibold [&_h3]:text-[#FAFAFA] [&_li]:ml-4 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-[#262626] [&_pre]:bg-[#0B0B0B] [&_pre]:p-3 [&_strong]:font-semibold [&_strong]:text-[#FAFAFA] [&_table]:w-full [&_table]:border-collapse [&_table]:text-[12px] [&_td]:border [&_td]:border-[#262626] [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-[#262626] [&_th]:bg-[#121212] [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th]:text-[#FAFAFA] [&_ul]:list-disc"
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeSanitize, SAFE_MARKDOWN_SCHEMA]]}
        urlTransform={transformSafeMarkdownUrl}
        components={{
          a: ({ href, children }) =>
            href ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ src, alt }) =>
            typeof src === "string" && src.length > 0 ? (
              <img
                src={src}
                alt={alt ?? ""}
                loading="lazy"
                className="my-2 max-h-72 max-w-full rounded-lg border border-[#262626] bg-[#0B0B0B] object-contain"
              />
            ) : null,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
