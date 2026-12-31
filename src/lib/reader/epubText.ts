// Shared EPUB reading: spine chapter loading and readable HTML extraction.
// Used by EpubReader and the read-aloud document builder.

import JSZip from "jszip";
import { extractDomText } from "./tts/domText.ts";

/** Resolve an EPUB href relative to the OPF directory, clamping `..`. */
export function resolveZipPath(baseDir: string, href: string): string {
  const cleanHref = decodeURIComponent(href.split("#")[0]);
  if (!baseDir) return cleanHref.replace(/^\//, "");
  const parts = `${baseDir}/${cleanHref}`.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/** Strip non-content elements and return the body HTML of one EPUB document. */
export function extractReadableHtml(rawXhtml: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawXhtml, "text/html");
  doc
    .querySelectorAll("script, style, iframe, object, embed, link")
    .forEach((n) => n.remove());
  return doc.body?.innerHTML || rawXhtml;
}

/** Tag-stripping fallback for environments without DOMParser (Node checks). */
function htmlToPlainTextFallback(html: string): string {
  const decoded = (html || "")
    .replace(/<(script|style|noscript|template)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|section|article|header|footer|tr|pre|ul|ol|table|dd|dt)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)));
  return decoded;
}

/**
 * Convert readable chapter HTML to plain text using the same DOM walker as
 * the highlight map, so sentence offsets line up with the rendered article.
 */
export function htmlToPlainText(html: string): string {
  if (!html) return "";
  if (typeof DOMParser === "undefined" || typeof document === "undefined") {
    return htmlToPlainTextFallback(html);
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<!doctype html><html><body>${html}</body></html>`, "text/html");
  if (!doc.body) return "";
  return extractDomText(doc.body).text;
}

/**
 * Load readable spine chapters (cleaned HTML strings) from an EPUB archive.
 * Chapters with no visible text are skipped, matching EpubReader's numbering.
 */
export async function loadEpubChapters(bytes: Uint8Array): Promise<string[]> {
  const zip = await JSZip.loadAsync(bytes);
  const containerXml = await zip.file("META-INF/container.xml")?.async("string");
  if (!containerXml) throw new Error("Missing META-INF/container.xml");
  const parser = new DOMParser();
  const containerDoc = parser.parseFromString(containerXml, "application/xml");
  const rootfilePath = containerDoc.querySelector("rootfile")?.getAttribute("full-path");
  if (!rootfilePath) throw new Error("Missing OPF rootfile path");
  const opfDir = rootfilePath.includes("/")
    ? rootfilePath.slice(0, rootfilePath.lastIndexOf("/"))
    : "";
  const opfXml = await zip.file(rootfilePath)?.async("string");
  if (!opfXml) throw new Error(`Missing OPF file: ${rootfilePath}`);
  const opfDoc = parser.parseFromString(opfXml, "application/xml");

  const manifest = new Map<string, string>();
  opfDoc.querySelectorAll("manifest > item").forEach((item) => {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (id && href) manifest.set(id, resolveZipPath(opfDir, href));
  });

  const spineIds: string[] = [];
  opfDoc.querySelectorAll("spine > itemref").forEach((ref) => {
    const idref = ref.getAttribute("idref");
    if (idref) spineIds.push(idref);
  });

  const loaded: string[] = [];
  for (const id of spineIds) {
    const path = manifest.get(id);
    if (!path) continue;
    const file = zip.file(path);
    if (!file) continue;
    const html = await file.async("string");
    const clean = extractReadableHtml(html);
    if (clean.replace(/<[^>]+>/g, "").trim().length > 0) {
      loaded.push(clean);
    }
  }
  return loaded;
}
