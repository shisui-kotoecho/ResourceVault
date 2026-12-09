import type { BuiltInResourceTypeSlug } from "@rv/types";
import {
  Bookmark,
  BookOpenCheck,
  Briefcase,
  Compass,
  File,
  FileCode2,
  FileText,
  GitBranch,
  Globe,
  GraduationCap,
  Image as ImageIcon,
  Lightbulb,
  Newspaper,
  PlayCircle,
  Sparkles,
  StickyNote,
  Wrench,
} from "lucide-react";

interface ResourceEmblemProps {
  readonly emblemKey: string;
  readonly resourceType: BuiltInResourceTypeSlug;
  readonly size?: "card" | "list";
}

function renderCustomGlyph(emblemKey: string) {
  switch (emblemKey) {
    case "shadcn":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-white text-[#0A0A0A]">
          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
          >
            <line x1="18" y1="9" x2="9" y2="18" />
            <line x1="15" y1="6" x2="6" y2="15" />
          </svg>
        </div>
      );
    case "vercel":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-white text-[#0A0A0A]">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor">
            <path d="M12 4L21 19H3L12 4Z" />
          </svg>
        </div>
      );
    case "tailwind":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-white">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="#38BDF8">
            <path d="M12 6C9.33 6 7.67 7.33 7 10c1-1.33 2.17-1.83 3.5-1.5.76.19 1.3.74 1.9 1.35C13.38 10.85 14.53 12 17 12c2.67 0 4.33-1.33 5-4-1 1.33-2.17 1.83-3.5 1.5-.76-.19-1.3-.74-1.9-1.35C15.62 7.15 14.47 6 12 6zM7 12c-2.67 0-4.33 1.33-5 4 1-1.33 2.17-1.83 3.5-1.5.76.19 1.3.74 1.9 1.35C8.38 16.85 9.53 18 12 18c2.67 0 4.33-1.33 5-4-1 1.33-2.17 1.83-3.5 1.5-.76-.19-1.3-.74-1.9-1.35C10.62 13.15 9.47 12 7 12z" />
          </svg>
        </div>
      );
    case "figma":
      return (
        <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none">
          <path d="M8.5 3h3.5v6H8.5a3 3 0 0 1 0-6Z" fill="#F24E1E" />
          <path d="M12 3h3.5a3 3 0 0 1 0 6H12V3Z" fill="#FF7262" />
          <path d="M12 9h3.5a3 3 0 1 1 0 6H12V9Z" fill="#1ABCFE" />
          <path d="M8.5 9H12v6H8.5a3 3 0 0 1 0-6Z" fill="#A259FF" />
          <path d="M8.5 15H12v3a3 3 0 1 1-3.5-3Z" fill="#0ACF83" />
        </svg>
      );
    case "dribbble":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[#EA4C89]/90 text-[#220B15]">
          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M8.6 3.7c3.6 4.7 6 9.5 7.4 16.4" />
            <path d="M3.4 10.6c5.8.1 11.4-.9 16.1-3.6" />
            <path d="M20.6 13.5c-4.7-.7-9.6.8-13.2 5.4" />
          </svg>
        </div>
      );
    case "react":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-white">
          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5"
            fill="none"
            stroke="#06B6D4"
            strokeWidth="1.6"
          >
            <circle cx="12" cy="12" r="2" fill="#06B6D4" />
            <ellipse cx="12" cy="12" rx="9" ry="3.8" />
            <ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(60 12 12)" />
            <ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(120 12 12)" />
          </svg>
        </div>
      );
    case "typescript":
      return (
        <div className="flex h-7 w-7 items-end justify-end rounded-[6px] bg-[#3178C6] pr-1 pb-0.5 text-[11px] font-extrabold tracking-tight text-white">
          TS
        </div>
      );
    case "nextjs":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-[13px] font-black text-[#0A0A0A]">
          N
        </div>
      );
    case "raycast":
      return (
        <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none">
          <circle cx="12" cy="12" r="7" stroke="#FF6363" strokeWidth="2.2" strokeDasharray="16 6" />
          <circle cx="12" cy="12" r="3" fill="#FF6363" />
        </svg>
      );
    case "radix":
      return (
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="#FAFAFA">
          <circle cx="15" cy="7" r="2.5" />
          <rect x="7" y="4.5" width="5" height="5" rx="0.5" />
          <path d="M12 11.5v8a4 4 0 0 1 0-8Z" />
        </svg>
      );
    case "linear":
      return (
        <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none">
          <circle cx="12" cy="12" r="8" fill="#5E6AD2" />
          <path
            d="M6.5 14.5L9.5 17.5M5.5 11.5L12.5 18.5M7 8.5L15.5 17"
            stroke="#0B0B0B"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </svg>
      );
    case "notion":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-white/80 bg-[#111111] font-serif text-[14px] font-bold text-white">
          N
        </div>
      );
    case "drizzle":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[#C5F74F] text-[#0A0A0A]">
          <svg
            viewBox="0 0 24 24"
            className="h-4 w-4"
            stroke="currentColor"
            strokeWidth="2.8"
            strokeLinecap="round"
          >
            <line x1="7" y1="16" x2="11" y2="8" />
            <line x1="13" y1="16" x2="17" y2="8" />
          </svg>
        </div>
      );
    case "postgres":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[#1E3A5F] text-[11px] font-bold text-[#93C5FD]">
          PG
        </div>
      );
    case "playwright":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[#143025] text-[11px] font-bold text-[#34D399]">
          PW
        </div>
      );
    case "mcp":
      return (
        <div className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[#241634] text-[10px] font-bold text-[#C084FC]">
          MCP
        </div>
      );
    default:
      return null;
  }
}

function renderTypeFallbackIcon(resourceType: BuiltInResourceTypeSlug) {
  const iconClass = "h-5 w-5 text-[#D4D4D4]";
  switch (resourceType) {
    case "website":
      return <Globe className={iconClass} />;
    case "bookmark":
      return <Bookmark className={iconClass} />;
    case "video":
      return <PlayCircle className="h-5 w-5 text-[#FB7185]" />;
    case "course":
      return <GraduationCap className="h-5 w-5 text-[#C084FC]" />;
    case "tutorial":
      return <BookOpenCheck className="h-5 w-5 text-[#34D399]" />;
    case "article":
      return <Newspaper className="h-5 w-5 text-[#FBBF24]" />;
    case "documentation":
      return <FileCode2 className="h-5 w-5 text-[#FBBF24]" />;
    case "github_repository":
      return <GitBranch className="h-5 w-5 text-[#FAFAFA]" />;
    case "software_tool":
      return <Wrench className="h-5 w-5 text-[#22D3EE]" />;
    case "ai_tool":
      return <Sparkles className="h-5 w-5 text-[#C084FC]" />;
    case "pdf":
      return <FileText className="h-5 w-5 text-[#FB7185]" />;
    case "image":
      return <ImageIcon className="h-5 w-5 text-[#22D3EE]" />;
    case "note":
      return <StickyNote className="h-5 w-5 text-[#FBBF24]" />;
    case "idea":
      return <Lightbulb className="h-5 w-5 text-[#34D399]" />;
    case "job":
      return <Briefcase className="h-5 w-5 text-[#60A5FA]" />;
    case "opportunity":
      return <Compass className="h-5 w-5 text-[#34D399]" />;
    default:
      return <File className={iconClass} />;
  }
}

export function ResourceEmblem({ emblemKey, resourceType, size = "card" }: ResourceEmblemProps) {
  const glyph = renderCustomGlyph(emblemKey) ?? renderTypeFallbackIcon(resourceType);

  return (
    <div
      className={
        size === "list"
          ? "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#2C2C2C] bg-[#0B0B0B]"
          : "flex h-[46px] w-[46px] items-center justify-center rounded-[10px] border border-[#2C2C2C] bg-[#0B0B0B] shadow-sm"
      }
    >
      {glyph}
    </div>
  );
}
