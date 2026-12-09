import { describe, expect, it } from "vitest";
import {
  buildAttachmentDownloadHeaders,
  inspectFileMagicBytes,
  sanitizeAttachmentFilename,
} from "./magic-bytes";

describe("inspectFileMagicBytes", () => {
  it("accepts valid PNG, JPEG, GIF, WebP, PDF, ZIP, GZIP, and safe text files", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    expect(inspectFileMagicBytes(png, "diagram.png")).toEqual({
      mimeType: "image/png",
      extension: ".png",
      isSafeInlineImage: true,
    });

    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    expect(inspectFileMagicBytes(jpg, "photo.jpg").mimeType).toBe("image/jpeg");

    const gif = Buffer.from("GIF89a\x01\x00\x01\x00", "binary");
    expect(inspectFileMagicBytes(gif, "anim.gif").mimeType).toBe("image/gif");

    const webp = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "binary");
    expect(inspectFileMagicBytes(webp, "thumb.webp").mimeType).toBe("image/webp");

    const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n", "utf8");
    expect(inspectFileMagicBytes(pdf, "paper.pdf")).toEqual({
      mimeType: "application/pdf",
      extension: ".pdf",
      isSafeInlineImage: false,
    });

    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    expect(inspectFileMagicBytes(zip, "archive.zip").mimeType).toBe("application/zip");

    const md = Buffer.from("# Architecture Notes\n\n- Zero cost\n", "utf8");
    expect(inspectFileMagicBytes(md, "notes.md").mimeType).toBe("text/markdown; charset=utf-8");
  });

  it("rejects spoofed HTML, SVG, and executable files even when renamed to .png or .txt", () => {
    const spoofedHtmlAsPng = Buffer.from("<!DOCTYPE html><html><script>alert(1)</script></html>");
    expect(() => inspectFileMagicBytes(spoofedHtmlAsPng, "evil.png")).toThrow();
    expect(() => inspectFileMagicBytes(spoofedHtmlAsPng, "evil.txt")).toThrow();

    const spoofedSvgAsPng = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
    );
    expect(() => inspectFileMagicBytes(spoofedSvgAsPng, "icon.png")).toThrow();
    expect(() => inspectFileMagicBytes(spoofedSvgAsPng, "icon.txt")).toThrow();

    const exe = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
    expect(() => inspectFileMagicBytes(exe, "payload.png")).toThrow();

    const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]);
    expect(() => inspectFileMagicBytes(elf, "binary.pdf")).toThrow();

    const shebang = Buffer.from("#!/bin/sh\nrm -rf /\n", "utf8");
    expect(() => inspectFileMagicBytes(shebang, "readme.txt")).toThrow();
  });

  it("sanitizes dangerous filenames and builds hardened sandbox download headers", () => {
    expect(sanitizeAttachmentFilename('../../evil"<script>.png')).toBe("evil__script_.png");
    const headers = buildAttachmentDownloadHeaders({
      mimeType: "application/pdf",
      filename: "spec.pdf",
      sizeBytes: 1234,
      inline: true,
    });
    expect(headers["Content-Security-Policy"]).toBe("default-src 'none'; sandbox");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Cache-Control"]).toBe("private, no-store");
    expect(headers["Content-Disposition"]).toContain("attachment;");

    const inlineImgHeaders = buildAttachmentDownloadHeaders({
      mimeType: "image/png",
      filename: "ok.png",
      sizeBytes: 42,
      inline: true,
    });
    expect(inlineImgHeaders["Content-Disposition"]).toContain("inline;");
  });
});
