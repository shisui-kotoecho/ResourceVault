import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { WorkspaceAuthorizationService } from "@rv/auth";
import { getServerEnv } from "@rv/config";
import { eq, getDatabase, schema, type Database } from "@rv/database";
import type { ActorContext, FetchedUrlMetadataDto } from "@rv/types";
import { safeHttpUrlSchema } from "@rv/validation";
import { ApiServiceError } from "./errors";
import { decodeHtmlEntities } from "./import-export-parsers";

const MAX_REDIRECTS = 3;
const BLOCKED_HOSTNAMES = new Set(["localhost", "localhost.localdomain", "ip6-localhost"]);

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface MetadataServiceOptions {
  readonly db?: Database;
  readonly authz?: WorkspaceAuthorizationService;
  readonly enabled?: boolean;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly resolveHost?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
  readonly httpRequest?: (options: PinnedHttpRequestOptions) => Promise<PinnedHttpResponse>;
}

export interface PinnedHttpRequestOptions {
  readonly url: URL;
  readonly pinnedAddress: string;
  readonly pinnedFamily: 4 | 6;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

export interface PinnedHttpResponse {
  readonly statusCode: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly bodyText: string;
}

function parseIpv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    value = value * 256 + n;
  }
  return value >>> 0;
}

function inIpv4Cidr(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const base = parseIpv4ToInt(baseIp);
  if (base === null) {
    return false;
  }
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (base & mask);
}

function expandIpv6(raw: string): number[] | null {
  const withoutZone = raw.split("%")[0]?.toLowerCase() ?? "";
  // Handle IPv4-embedded suffix (e.g. ::ffff:127.0.0.1)
  let normalized = withoutZone;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const v4Part = normalized.slice(lastColon + 1);
    const v4Int = parseIpv4ToInt(v4Part);
    if (v4Int === null) {
      return null;
    }
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) {
    return null;
  }

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (halves.length === 1 && missing !== 0)) {
    return null;
  }

  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) {
    return null;
  }

  const nums: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) {
      return null;
    }
    nums.push(Number.parseInt(g, 16));
  }
  return nums;
}

/**
 * Returns true if an IPv4 or IPv6 address belongs to loopback, RFC1918 private,
 * link-local / cloud metadata (`169.254.169.254`), CGNAT, ULA, multicast, or reserved ranges.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "");
  const version = isIP(ip);
  if (version === 4) {
    const ipInt = parseIpv4ToInt(ip);
    if (ipInt === null) {
      return true;
    }
    return (
      inIpv4Cidr(ipInt, "0.0.0.0", 8) || // Current network
      inIpv4Cidr(ipInt, "10.0.0.0", 8) || // RFC1918
      inIpv4Cidr(ipInt, "100.64.0.0", 10) || // CGNAT (RFC6598)
      inIpv4Cidr(ipInt, "127.0.0.0", 8) || // Loopback
      inIpv4Cidr(ipInt, "169.254.0.0", 16) || // Link-local & AWS/GCP/Azure metadata
      inIpv4Cidr(ipInt, "172.16.0.0", 12) || // RFC1918
      inIpv4Cidr(ipInt, "192.0.0.0", 24) || // IETF protocol
      inIpv4Cidr(ipInt, "192.0.2.0", 24) || // TEST-NET-1
      inIpv4Cidr(ipInt, "192.168.0.0", 16) || // RFC1918
      inIpv4Cidr(ipInt, "198.18.0.0", 15) || // Benchmarking
      inIpv4Cidr(ipInt, "198.51.100.0", 24) || // TEST-NET-2
      inIpv4Cidr(ipInt, "203.0.113.0", 24) || // TEST-NET-3
      inIpv4Cidr(ipInt, "224.0.0.0", 4) || // Multicast
      inIpv4Cidr(ipInt, "240.0.0.0", 4) // Reserved + broadcast
    );
  }

  if (version === 6) {
    const groups = expandIpv6(ip);
    if (!groups) {
      return true;
    }
    const isAllZero = groups.every((g) => g === 0);
    const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isAllZero || isLoopback) {
      return true;
    }

    // IPv4-mapped ::ffff:a.b.c.d
    const isIpv4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff;
    if (isIpv4Mapped) {
      const a = (groups[6]! >>> 8) & 0xff;
      const b = groups[6]! & 0xff;
      const c = (groups[7]! >>> 8) & 0xff;
      const d = groups[7]! & 0xff;
      return isPrivateOrReservedIp(`${a}.${b}.${c}.${d}`);
    }

    // NAT64 64:ff9b::/96 -> inspect embedded IPv4
    const isNat64 =
      groups[0] === 0x0064 &&
      groups[1] === 0xff9b &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0;
    if (isNat64) {
      const a = (groups[6]! >>> 8) & 0xff;
      const b = groups[6]! & 0xff;
      const c = (groups[7]! >>> 8) & 0xff;
      const d = groups[7]! & 0xff;
      return isPrivateOrReservedIp(`${a}.${b}.${c}.${d}`);
    }

    const first = groups[0]!;
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (first === 0x2001 && groups[1] === 0x0db8) return true; // 2001:db8::/32 documentation
    return false;
  }

  // Anything unparseable is denied by default
  return true;
}

export function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!lower) {
    return true;
  }
  if (BLOCKED_HOSTNAMES.has(lower)) {
    return true;
  }
  if (lower.endsWith(".localhost") || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  return false;
}

function defaultResolveHost(hostname: string): Promise<readonly ResolvedAddress[]> {
  return dnsLookup(hostname, { all: true, verbatim: true }).then((records) =>
    records.map((r) => ({
      address: r.address,
      family: r.family === 6 ? 6 : 4,
    })),
  );
}

/**
 * Performs an HTTP/HTTPS GET pinned to a pre-validated IP address (defending against DNS rebinding),
 * enforcing a hard timeout and streamed response byte ceiling.
 */
function performPinnedHttpRequest(options: PinnedHttpRequestOptions): Promise<PinnedHttpResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = options.url.protocol === "https:";
    const transport = isHttps ? https : http;
    const port = options.url.port ? Number.parseInt(options.url.port, 10) : isHttps ? 443 : 80;

    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };

    const req = transport.request(
      {
        protocol: options.url.protocol,
        hostname: options.url.hostname,
        port,
        path: `${options.url.pathname}${options.url.search}`,
        method: "GET",
        headers: {
          Host: options.url.host,
          "User-Agent": "ResourceVault-MetadataFetcher/1.0 (+self-hosted)",
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
          "Accept-Encoding": "identity",
        },
        // Pin DNS resolution to the already-validated IP to prevent DNS rebinding
        lookup: (_hostname, _opts, cb) => {
          cb(null, options.pinnedAddress, options.pinnedFamily);
        },
        ...(isHttps ? { servername: options.url.hostname } : {}),
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const headers: Record<string, string | string[] | undefined> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          headers[k.toLowerCase()] = v;
        }

        // Redirects carry no body we need
        if (statusCode >= 300 && statusCode < 400) {
          res.resume();
          finish(() => resolve({ statusCode, headers, bodyText: "" }));
          return;
        }

        // Reject non-HTML payloads before buffering response bytes
        const rawCt = headers["content-type"];
        const ct = (Array.isArray(rawCt) ? (rawCt[0] ?? "") : (rawCt ?? "")).toLowerCase();
        if (ct && !ct.includes("text/html") && !ct.includes("application/xhtml+xml")) {
          res.destroy();
          finish(() => reject(new Error("Remote response is not an HTML document.")));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;

        res.on("data", (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
          if (total + buf.byteLength > options.maxBytes) {
            const remaining = Math.max(0, options.maxBytes - total);
            if (remaining > 0) {
              chunks.push(buf.subarray(0, remaining));
              total += remaining;
            }
            res.destroy();
            finish(() =>
              resolve({
                statusCode,
                headers,
                bodyText: Buffer.concat(chunks, total).toString("utf8"),
              }),
            );
            return;
          }
          chunks.push(buf);
          total += buf.byteLength;
        });

        res.once("end", () => {
          finish(() =>
            resolve({
              statusCode,
              headers,
              bodyText: Buffer.concat(chunks, total).toString("utf8"),
            }),
          );
        });

        res.once("error", (err) => {
          finish(() => reject(err));
        });
      },
    );

    req.setTimeout(options.timeoutMs, () => {
      req.destroy(new Error("Metadata fetch timed out."));
    });

    req.once("error", (err) => {
      finish(() => reject(err));
    });

    req.end();
  });
}

function decodeMetadataEntities(raw: string): string {
  return decodeHtmlEntities(raw)
    .replaceAll("&mdash;", "—")
    .replaceAll("&ndash;", "–")
    .replaceAll("&nbsp;", " ");
}

function readTagAttribute(tag: string, attrName: string): string | null {
  const regex = new RegExp(
    `(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`,
    "i",
  );
  const match = regex.exec(tag);
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!raw) {
    return null;
  }
  const cleaned = decodeMetadataEntities(raw).replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function extractHtmlMetadata(
  html: string,
  baseUrl: URL,
): Pick<FetchedUrlMetadataDto, "title" | "description" | "faviconUrl" | "siteName"> {
  // Only scan the first 256 KiB of HTML for head metadata
  const sample = html.slice(0, 262_144);
  const titleMatch = /<title\b[^>]*>([\s\S]{1,500}?)<\/title>/i.exec(sample);
  const rawHtmlTitle = titleMatch?.[1]
    ? decodeMetadataEntities(titleMatch[1]).replace(/\s+/g, " ").trim()
    : null;

  let ogTitle: string | null = null;
  let twitterTitle: string | null = null;
  let metaDescription: string | null = null;
  let ogDescription: string | null = null;
  let siteName: string | null = null;

  const metaRegex = /<meta\b[^>]{1,1000}>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRegex.exec(sample)) !== null) {
    const tag = metaMatch[0];
    const name = (
      readTagAttribute(tag, "name") ?? readTagAttribute(tag, "property")
    )?.toLowerCase();
    const content = readTagAttribute(tag, "content");
    if (!name || !content) continue;
    if (name === "og:title" && !ogTitle) ogTitle = content;
    else if (name === "twitter:title" && !twitterTitle) twitterTitle = content;
    else if (name === "description" && !metaDescription) metaDescription = content;
    else if ((name === "og:description" || name === "twitter:description") && !ogDescription)
      ogDescription = content;
    else if (name === "og:site_name" && !siteName) siteName = content;
  }

  let faviconUrl: string | null = null;
  const linkRegex = /<link\b[^>]{1,1000}>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(sample)) !== null) {
    const tag = linkMatch[0];
    const rel = readTagAttribute(tag, "rel")?.toLowerCase() ?? "";
    if (!/\bicon\b/.test(rel)) continue;
    const href = readTagAttribute(tag, "href");
    if (!href) continue;
    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.protocol === "http:" || resolved.protocol === "https:") {
        faviconUrl = resolved.toString().slice(0, 2048);
        break;
      }
    } catch {
      // Ignore invalid icon hrefs
    }
  }

  const title = (ogTitle ?? twitterTitle ?? rawHtmlTitle)?.slice(0, 280) ?? null;
  const description = (ogDescription ?? metaDescription)?.slice(0, 1000) ?? null;

  return {
    title,
    description,
    faviconUrl,
    siteName: siteName ? siteName.slice(0, 120) : null,
  };
}

/**
 * SSRF-hardened direct HTTP metadata fetcher (ADR-007 & Risk R-01).
 * Zero external API keys: resolves DNS, validates every returned IP against private/reserved CIDRs,
 * pins the validated IP on connect, re-checks up to 3 redirects, and bounds time & response size.
 */
export class MetadataService {
  private readonly db: Database;
  private readonly authz: WorkspaceAuthorizationService;
  private readonly enabledOverride?: boolean;
  private readonly timeoutMsOverride?: number;
  private readonly maxBytesOverride?: number;
  private readonly resolveHost: (hostname: string) => Promise<readonly ResolvedAddress[]>;
  private readonly httpRequest: (options: PinnedHttpRequestOptions) => Promise<PinnedHttpResponse>;

  constructor(options: MetadataServiceOptions = {}) {
    this.db = options.db ?? getDatabase();
    this.authz = options.authz ?? new WorkspaceAuthorizationService(this.db);
    this.enabledOverride = options.enabled;
    this.timeoutMsOverride = options.timeoutMs;
    this.maxBytesOverride = options.maxBytes;
    this.resolveHost = options.resolveHost ?? defaultResolveHost;
    this.httpRequest = options.httpRequest ?? performPinnedHttpRequest;
  }

  async fetchMetadata(
    actor: ActorContext,
    workspaceId: string,
    rawUrl: string,
  ): Promise<FetchedUrlMetadataDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);

    const env = getServerEnv();
    const enabled = this.enabledOverride ?? env.METADATA_FETCH_ENABLED;
    if (!enabled) {
      throw new ApiServiceError(
        "FORBIDDEN",
        "Direct URL metadata fetching is disabled by server configuration (METADATA_FETCH_ENABLED=false).",
      );
    }

    // Respect per-user opt-out preference stored in user_settings
    const [userPref] = await this.db
      .select({ fetchMetadataEnabled: schema.userSettings.fetchMetadataEnabled })
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userId, actor.userId))
      .limit(1);
    if (userPref && !userPref.fetchMetadataEnabled) {
      throw new ApiServiceError(
        "FORBIDDEN",
        "URL metadata fetching is disabled in your user preferences.",
      );
    }

    const timeoutMs = this.timeoutMsOverride ?? env.METADATA_FETCH_TIMEOUT_MS;
    const maxBytes = this.maxBytesOverride ?? env.METADATA_FETCH_MAX_BYTES;

    const validatedRaw = safeHttpUrlSchema.parse(rawUrl);
    let currentUrl = this.parseAndCheckUrl(validatedRaw);

    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
      const pinned = await this.resolveAndValidatePublicAddress(currentUrl.hostname);
      let response: PinnedHttpResponse;
      try {
        response = await this.httpRequest({
          url: currentUrl,
          pinnedAddress: pinned.address,
          pinnedFamily: pinned.family,
          timeoutMs,
          maxBytes,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Network error";
        throw new ApiServiceError(
          "UNPROCESSABLE_ENTITY",
          `Unable to fetch metadata from remote host: ${message}`,
        );
      }

      if (response.statusCode >= 300 && response.statusCode < 400) {
        const rawLocation = response.headers.location;
        const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
        if (!location) {
          break;
        }
        if (redirectCount === MAX_REDIRECTS) {
          throw new ApiServiceError(
            "UNPROCESSABLE_ENTITY",
            "Remote URL exceeded maximum allowed redirects.",
          );
        }
        try {
          const nextUrl = new URL(location, currentUrl);
          currentUrl = this.parseAndCheckUrl(nextUrl.toString());
        } catch (err) {
          if (err instanceof ApiServiceError) {
            throw err;
          }
          throw new ApiServiceError(
            "UNPROCESSABLE_ENTITY",
            "Remote server returned invalid redirect URL.",
          );
        }
        continue;
      }

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new ApiServiceError(
          "UNPROCESSABLE_ENTITY",
          `Remote host returned HTTP ${response.statusCode}.`,
        );
      }

      const extracted = extractHtmlMetadata(response.bodyText, currentUrl);
      return {
        url: validatedRaw,
        finalUrl: currentUrl.toString(),
        ...extracted,
      };
    }

    throw new ApiServiceError("UNPROCESSABLE_ENTITY", "Unable to retrieve metadata from URL.");
  }

  private parseAndCheckUrl(raw: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new ApiServiceError("VALIDATION_ERROR", "Invalid URL.");
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new ApiServiceError("VALIDATION_ERROR", "Only http:// and https:// URLs are allowed.");
    }

    if (parsed.username || parsed.password) {
      throw new ApiServiceError(
        "VALIDATION_ERROR",
        "URLs with embedded credentials are not permitted.",
      );
    }

    // Restrict outbound fetches strictly to standard HTTP(S) ports (80/443)
    if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
      throw new ApiServiceError(
        "FORBIDDEN",
        "Outbound metadata fetches are restricted to standard HTTP (80) and HTTPS (443) ports.",
      );
    }

    if (isBlockedHostname(parsed.hostname)) {
      throw new ApiServiceError("FORBIDDEN", "Access to private or local hostnames is blocked.");
    }

    const hostBare = parsed.hostname.replace(/^\[|\]$/g, "");
    if (isIP(hostBare) !== 0 && isPrivateOrReservedIp(hostBare)) {
      throw new ApiServiceError(
        "FORBIDDEN",
        "Access to private or reserved IP addresses is blocked.",
      );
    }

    return parsed;
  }

  private async resolveAndValidatePublicAddress(hostname: string): Promise<ResolvedAddress> {
    const bare = hostname.replace(/^\[|\]$/g, "");
    const literalFamily = isIP(bare);
    if (literalFamily === 4 || literalFamily === 6) {
      if (isPrivateOrReservedIp(bare)) {
        throw new ApiServiceError(
          "FORBIDDEN",
          "Access to private or reserved IP addresses is blocked.",
        );
      }
      return { address: bare, family: literalFamily };
    }

    let addresses: readonly ResolvedAddress[];
    try {
      addresses = await this.resolveHost(bare);
    } catch {
      throw new ApiServiceError("UNPROCESSABLE_ENTITY", "Could not resolve target hostname.");
    }

    if (addresses.length === 0) {
      throw new ApiServiceError(
        "UNPROCESSABLE_ENTITY",
        "Target hostname returned no IP addresses.",
      );
    }

    // Reject if ANY returned DNS record resolves to a private/reserved IP (blocks dual-stack / DNS tricks)
    for (const record of addresses) {
      if (isPrivateOrReservedIp(record.address)) {
        throw new ApiServiceError(
          "FORBIDDEN",
          "Target hostname resolved to a private or reserved IP address.",
        );
      }
    }

    return addresses[0]!;
  }
}
