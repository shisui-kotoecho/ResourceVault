import { randomBytes } from "node:crypto";

let lastTimestampMs = 0;
let sequenceCounter = 0;

/**
 * Generates an RFC 9562 monotonic UUIDv7 string (time-ordered, globally unique, stable across sync).
 * Format: xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx
 */
export function generateId(): string {
  let nowMs = Date.now();
  if (nowMs <= lastTimestampMs) {
    sequenceCounter = (sequenceCounter + 1) & 0x0fff;
    if (sequenceCounter === 0) {
      nowMs = lastTimestampMs + 1;
    } else {
      nowMs = lastTimestampMs;
    }
  } else {
    sequenceCounter = randomBytes(2).readUInt16BE(0) & 0x03ff;
  }
  lastTimestampMs = nowMs;

  const bytes = randomBytes(16);

  // 48-bit big-endian Unix timestamp in milliseconds
  bytes[0] = Math.floor(nowMs / 0x10000000000) & 0xff;
  bytes[1] = Math.floor(nowMs / 0x100000000) & 0xff;
  bytes[2] = (nowMs >>> 24) & 0xff;
  bytes[3] = (nowMs >>> 16) & 0xff;
  bytes[4] = (nowMs >>> 8) & 0xff;
  bytes[5] = nowMs & 0xff;

  // Version 7 (0111) + 12-bit monotonic sequence
  bytes[6] = 0x70 | ((sequenceCounter >>> 8) & 0x0f);
  bytes[7] = sequenceCounter & 0xff;

  // Variant RFC 4122/9562 (10xx)
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const UUID_V7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidV7(value: string): boolean {
  return UUID_V7_REGEX.test(value);
}
