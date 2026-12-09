"use client";

import {
  BUILT_IN_AVATAR_PRESETS,
  type AvatarType,
  type BuiltInAvatarId,
  type BuiltInAvatarPreset,
} from "@rv/types";
import { cn } from "@rv/ui";
import { User } from "lucide-react";
import { useEffect, useId, useState } from "react";

export type UserAvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

export interface UserAvatarProps {
  readonly name?: string | null;
  readonly email?: string | null;
  readonly avatarType?: AvatarType;
  readonly avatarPresetId?: BuiltInAvatarId | null;
  readonly avatarUrl?: string | null;
  readonly size?: UserAvatarSize;
  readonly className?: string;
}

const SIZE_CLASSES: Record<UserAvatarSize, string> = {
  xs: "h-6 w-6 text-[10px]",
  sm: "h-7 w-7 text-[11px]",
  md: "h-9 w-9 text-[12.5px]",
  lg: "h-14 w-14 text-[18px]",
  xl: "h-20 w-20 text-[24px]",
};

const PRESET_MAP = new Map<BuiltInAvatarId, BuiltInAvatarPreset>(
  BUILT_IN_AVATAR_PRESETS.map((preset) => [preset.id, preset]),
);

export function computeAvatarInitials(name?: string | null, email?: string | null): string {
  const source = (name || email || "").trim();
  if (!source) return "";
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function BuiltInAvatarArtwork({
  presetId,
  className,
}: {
  readonly presetId: BuiltInAvatarId;
  readonly className?: string;
}) {
  const uid = useId().replace(/:/g, "");
  const preset = PRESET_MAP.get(presetId) ?? BUILT_IN_AVATAR_PRESETS[0]!;
  const gradId = `rv-av-${preset.id}-${uid}`;

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={cn("h-full w-full", className)}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={preset.from} />
          <stop offset="100%" stopColor={preset.to} />
        </linearGradient>
      </defs>
      <rect width="64" height="64" fill={`url(#${gradId})`} />
      {preset.id === "indigo-orb" ? (
        <>
          <circle cx="32" cy="30" r="15" fill={preset.accent} fillOpacity="0.22" />
          <circle cx="32" cy="26" r="8" fill={preset.accent} fillOpacity="0.88" />
          <path d="M16 54c3-9 10-13 16-13s13 4 16 13" fill={preset.accent} fillOpacity="0.45" />
        </>
      ) : preset.id === "violet-prism" ? (
        <>
          <polygon points="32,12 50,46 14,46" fill={preset.accent} fillOpacity="0.24" />
          <polygon points="32,18 44,44 20,44" fill={preset.accent} fillOpacity="0.78" />
        </>
      ) : preset.id === "cyan-wave" ? (
        <>
          <path
            d="M8 38c8-10 16 10 24 0s16 10 24 0"
            stroke={preset.accent}
            strokeWidth="5"
            strokeLinecap="round"
            strokeOpacity="0.85"
          />
          <path
            d="M8 26c8-10 16 10 24 0s16 10 24 0"
            stroke={preset.accent}
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeOpacity="0.45"
          />
        </>
      ) : preset.id === "emerald-grid" ? (
        <>
          <rect
            x="16"
            y="16"
            width="13"
            height="13"
            rx="3"
            fill={preset.accent}
            fillOpacity="0.85"
          />
          <rect
            x="35"
            y="16"
            width="13"
            height="13"
            rx="3"
            fill={preset.accent}
            fillOpacity="0.42"
          />
          <rect
            x="16"
            y="35"
            width="13"
            height="13"
            rx="3"
            fill={preset.accent}
            fillOpacity="0.42"
          />
          <rect
            x="35"
            y="35"
            width="13"
            height="13"
            rx="3"
            fill={preset.accent}
            fillOpacity="0.85"
          />
        </>
      ) : preset.id === "amber-horizon" ? (
        <>
          <circle cx="32" cy="30" r="12" fill={preset.accent} fillOpacity="0.85" />
          <rect
            x="10"
            y="38"
            width="44"
            height="5"
            rx="2.5"
            fill={preset.accent}
            fillOpacity="0.55"
          />
          <rect
            x="18"
            y="46"
            width="28"
            height="4"
            rx="2"
            fill={preset.accent}
            fillOpacity="0.35"
          />
        </>
      ) : preset.id === "rose-pulse" ? (
        <>
          <circle
            cx="32"
            cy="32"
            r="20"
            stroke={preset.accent}
            strokeWidth="2.5"
            strokeOpacity="0.35"
          />
          <circle
            cx="32"
            cy="32"
            r="12"
            stroke={preset.accent}
            strokeWidth="3.5"
            strokeOpacity="0.7"
          />
          <circle cx="32" cy="32" r="5" fill={preset.accent} fillOpacity="0.92" />
        </>
      ) : preset.id === "slate-monolith" ? (
        <>
          <rect
            x="20"
            y="14"
            width="24"
            height="36"
            rx="6"
            fill={preset.accent}
            fillOpacity="0.24"
          />
          <rect
            x="26"
            y="20"
            width="12"
            height="24"
            rx="3"
            fill={preset.accent}
            fillOpacity="0.8"
          />
        </>
      ) : preset.id === "cobalt-rings" ? (
        <>
          <circle
            cx="26"
            cy="32"
            r="13"
            stroke={preset.accent}
            strokeWidth="4"
            strokeOpacity="0.82"
          />
          <circle
            cx="38"
            cy="32"
            r="13"
            stroke={preset.accent}
            strokeWidth="4"
            strokeOpacity="0.48"
          />
        </>
      ) : preset.id === "teal-compass" ? (
        <>
          <circle
            cx="32"
            cy="32"
            r="18"
            stroke={preset.accent}
            strokeWidth="2.5"
            strokeOpacity="0.4"
          />
          <polygon points="32,14 38,32 32,50 26,32" fill={preset.accent} fillOpacity="0.85" />
        </>
      ) : preset.id === "crimson-spark" ? (
        <path
          d="M32 12l4.8 14.2L51 31l-14.2 4.8L32 50l-4.8-14.2L13 31l14.2-4.8L32 12z"
          fill={preset.accent}
          fillOpacity="0.88"
        />
      ) : preset.id === "obsidian-hex" ? (
        <>
          <polygon
            points="32,12 49,22 49,42 32,52 15,42 15,22"
            stroke={preset.accent}
            strokeWidth="3.5"
            fill={preset.accent}
            fillOpacity="0.2"
          />
          <circle cx="32" cy="32" r="6" fill={preset.accent} fillOpacity="0.88" />
        </>
      ) : (
        <>
          <path d="M12 44L26 20l10 14 8-10 8 20H12z" fill={preset.accent} fillOpacity="0.84" />
          <circle cx="44" cy="18" r="4" fill={preset.accent} fillOpacity="0.7" />
        </>
      )}
    </svg>
  );
}

export function UserAvatar({
  name,
  email,
  avatarType = "none",
  avatarPresetId = null,
  avatarUrl = null,
  size = "sm",
  className,
}: UserAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl, avatarType]);

  const initials = computeAvatarInitials(name, email);
  const altLabel = name ? `${name} avatar` : "User avatar";

  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-[#323232] bg-gradient-to-br from-[#2B223C] to-[#1A1624] font-semibold text-[#D8B4FE] select-none",
        SIZE_CLASSES[size],
        className,
      )}
    >
      {avatarType === "upload" && avatarUrl && !imgFailed ? (
        <img
          src={avatarUrl}
          alt={altLabel}
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : avatarType === "preset" && avatarPresetId ? (
        <BuiltInAvatarArtwork presetId={avatarPresetId} />
      ) : initials ? (
        <span>{initials}</span>
      ) : (
        <User className="h-[55%] w-[55%]" />
      )}
    </span>
  );
}
