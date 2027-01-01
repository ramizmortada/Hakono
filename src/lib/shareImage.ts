import type {
  CustomListDetail,
  DatePrecision,
  DiaryEntryItem,
  Entry,
  Tier,
} from "@/types";
import { TIER_CONFIG, TIERS } from "./tiers.ts";
import { APP_NAME, APP_NAME_SLUG } from "./branding.ts";

/**
 * Pure helpers + canvas drawing for the Share Studio.
 * No DOM lookups at module scope: the studio supplies the canvas and images.
 */

export type ShareFormat = "story" | "portrait" | "square";
export type SharePosition = "top" | "middle" | "bottom";
export type ShareAlign = "left" | "center" | "right";
export type ShareBgSource = "solid" | "poster" | "backdrop";
export type ShareBgBlur = "sharp" | "soft" | "deep";

export interface ShareCardSize {
  width: number;
  height: number;
}

export const SHARE_CARD_SIZES: Record<ShareFormat, ShareCardSize> = {
  story: { width: 1080, height: 1920 },
  portrait: { width: 1080, height: 1350 },
  square: { width: 1080, height: 1080 },
};

export const SHARE_FORMATS: readonly {
  id: ShareFormat;
  label: string;
  hint: string;
}[] = [
  { id: "story", label: "Story", hint: "1080 × 1920 (9:16)" },
  { id: "portrait", label: "Portrait", hint: "1080 × 1350 (4:5)" },
  { id: "square", label: "Square", hint: "1080 × 1080 (1:1)" },
];

export interface ShareStudioOptions {
  format: ShareFormat;
  position: SharePosition;
  align: ShareAlign;
  bgSource: ShareBgSource;
  bgColor: string;
  bgBlur: ShareBgBlur;
  showPoster: boolean;
  showTitle: boolean;
  showYear: boolean;
  showTier: boolean;
  showDate: boolean;
  showReview: boolean;
}

export const SHARE_SOLID_SWATCHES: readonly { hex: string; label: string }[] = [
  { hex: "#111113", label: "Dark" },
  { hex: "#f5f2eb", label: "Light" },
];

export const DEFAULT_SHARE_STUDIO_OPTIONS: ShareStudioOptions = {
  format: "story",
  position: "middle",
  align: "center",
  bgSource: "solid",
  bgColor: "#111113",
  bgBlur: "soft",
  showPoster: true,
  showTitle: true,
  showYear: true,
  showTier: true,
  showDate: true,
  showReview: true,
};

export interface ShareCardData {
  mediaItemId?: number | null;
  title: string;
  year: number | null;
  mediaType: "movie" | "tv" | "book";
  tier: Tier | null;
  loggedDate: string | null;
  datePrecision: DatePrecision | null;
  isRewatch: boolean;
  body: string | null;
  posterLocalPath: string | null;
  backdropLocalPath?: string | null;
}

const TIER_CANVAS: Record<
  Tier,
  { fg: string; bg: string; border: string }
> = {
  favorite: {
    fg: "#f5c56b",
    bg: "rgba(245, 197, 107, 0.14)",
    border: "rgba(245, 197, 107, 0.36)",
  },
  loved: {
    fg: "#f48fa1",
    bg: "rgba(244, 143, 161, 0.14)",
    border: "rgba(244, 143, 161, 0.36)",
  },
  liked: {
    fg: "#7cc4ea",
    bg: "rgba(124, 196, 234, 0.14)",
    border: "rgba(124, 196, 234, 0.36)",
  },
  mixed: {
    fg: "#cbd5e1",
    bg: "rgba(148, 163, 184, 0.16)",
    border: "rgba(148, 163, 184, 0.32)",
  },
  disliked: {
    fg: "#eba16b",
    bg: "rgba(235, 161, 107, 0.14)",
    border: "rgba(235, 161, 107, 0.36)",
  },
};

const TIER_CANVAS_LIGHT: Record<
  Tier,
  { fg: string; bg: string; border: string }
> = {
  favorite: {
    fg: "#925700",
    bg: "rgba(180, 110, 0, 0.1)",
    border: "rgba(180, 110, 0, 0.28)",
  },
  loved: {
    fg: "#b91c48",
    bg: "rgba(190, 24, 93, 0.1)",
    border: "rgba(190, 24, 93, 0.28)",
  },
  liked: {
    fg: "#0369a1",
    bg: "rgba(3, 105, 161, 0.1)",
    border: "rgba(3, 105, 161, 0.28)",
  },
  mixed: {
    fg: "#334155",
    bg: "rgba(51, 65, 85, 0.1)",
    border: "rgba(51, 65, 85, 0.25)",
  },
  disliked: {
    fg: "#9a3412",
    bg: "rgba(154, 52, 18, 0.1)",
    border: "rgba(154, 52, 18, 0.28)",
  },
};

function isLightHexColor(hex: string): boolean {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function shareCardFromDiaryEntry(item: DiaryEntryItem): ShareCardData {
  return {
    mediaItemId: item.media_item_id,
    title: item.title,
    year: item.year,
    mediaType: item.media_type,
    tier: item.tier,
    loggedDate: item.logged_date,
    datePrecision: item.date_precision,
    isRewatch: item.is_rewatch,
    body: item.body,
    posterLocalPath: item.poster_local_path,
  };
}

export function shareCardFromEntry(
  entry: Entry,
  meta: {
    mediaItemId?: number | null;
    title: string;
    year: number | null;
    mediaType: "movie" | "tv" | "book";
    posterLocalPath: string | null;
    backdropLocalPath?: string | null;
  },
): ShareCardData {
  return {
    mediaItemId: meta.mediaItemId ?? entry.media_item_id,
    title: meta.title,
    year: meta.year,
    mediaType: meta.mediaType,
    tier: entry.tier,
    loggedDate: entry.logged_date,
    datePrecision: entry.date_precision,
    isRewatch: entry.is_rewatch,
    body: entry.body,
    posterLocalPath: meta.posterLocalPath,
    backdropLocalPath: meta.backdropLocalPath ?? null,
  };
}

/** "2026-03-12" + precision -> "Mar 12, 2026" / "Mar 2026" / "2026". */
export function formatShareDate(
  loggedDate: string | null | undefined,
  precision?: DatePrecision | null,
): string {
  const raw = (loggedDate ?? "").trim();
  if (!raw) return "";
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(raw);
  if (!match) return raw;
  const year = match[1];
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return raw;
  if (precision === "year") return year;
  if (precision === "month" || !match[3]) return `${month} ${year}`;
  return `${month} ${Number(match[3])}, ${year}`;
}

export function safeShareFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)
    .replace(/-$/, "");
  return `${APP_NAME_SLUG}-${slug || "entry"}.png`;
}

function ellipsizeLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  maxWidth: number,
): string {
  const ellipsis = "\u2026";
  let cut = line;
  while (cut.length > 0 && ctx.measureText(cut.trimEnd() + ellipsis).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return cut.trimEnd() + ellipsis;
}

/** Word-wraps text to the canvas width, limited to `maxLines` with an ellipsis. */
export function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = Number.POSITIVE_INFINITY,
): string[] {
  const lines: string[] = [];
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
      continue;
    }
    let line = "";
    for (const word of trimmed.split(/\s+/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) {
        lines.push(line);
        line = "";
      }
      if (ctx.measureText(word).width <= maxWidth) {
        line = word;
        continue;
      }
      let rest = word;
      while (rest.length > 0) {
        let take = rest.length;
        while (
          take > 1 &&
          ctx.measureText(rest.slice(0, take)).width > maxWidth
        ) {
          take -= 1;
        }
        lines.push(rest.slice(0, take));
        rest = rest.slice(take);
        if (rest.length > 0) line = "";
      }
    }
    if (line) lines.push(line);
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines.length <= maxLines) return lines;
  if (maxLines <= 0) return [];
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = ellipsizeLine(ctx, kept[maxLines - 1], maxWidth);
  return kept;
}

function drawTierIcon(
  ctx: CanvasRenderingContext2D,
  tier: Tier,
  x: number,
  y: number,
  size: number,
  color: string,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 24, size / 24);
  ctx.fillStyle = color;

  switch (tier) {
    case "favorite": {
      const pts: [number, number][] = [
        [12, 2],
        [15.09, 8.26],
        [22, 9.27],
        [17, 14.14],
        [18.18, 21.02],
        [12, 17.77],
        [5.82, 21.02],
        [7, 14.14],
        [2, 9.27],
        [8.91, 8.26],
      ];
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case "loved": {
      ctx.translate(0, 0.75);
      const path = new Path2D(
        "M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z",
      );
      ctx.fill(path);
      break;
    }
    case "liked": {
      ctx.translate(0, -1.25);
      const path = new Path2D(
        "M13.73 4a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z",
      );
      ctx.fill(path);
      break;
    }
    case "mixed": {
      ctx.beginPath();
      ctx.arc(12, 12, 8.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "disliked": {
      ctx.translate(0, 1.25);
      ctx.translate(12, 12);
      ctx.rotate(Math.PI);
      ctx.translate(-12, -12);
      const path = new Path2D(
        "M13.73 4a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z",
      );
      ctx.fill(path);
      break;
    }
  }
  ctx.restore();
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function sourceSize(source: CanvasImageSource): ShareCardSize | null {
  const s = source as unknown as {
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
    width?: number;
    height?: number;
  };
  const width = s.naturalWidth ?? s.videoWidth ?? s.width ?? 0;
  const height = s.naturalHeight ?? s.videoHeight ?? s.height ?? 0;
  return width > 0 && height > 0 ? { width, height } : null;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  const size = sourceSize(img);
  if (!size) return;
  const scale = Math.max(dw / size.width, dh / size.height);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx = (size.width - sw) / 2;
  const sy = (size.height - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: ShareStudioOptions,
  poster: CanvasImageSource | null,
  backdrop: CanvasImageSource | null,
) {
  ctx.fillStyle = options.bgSource === "solid" ? (options.bgColor || "#111113") : "#111113";
  ctx.fillRect(0, 0, width, height);

  const bgImage =
    options.bgSource === "backdrop"
      ? (backdrop ?? poster)
      : options.bgSource === "poster"
        ? (poster ?? backdrop)
        : null;

  if (!bgImage) return;

  const blurPx =
    options.bgBlur === "deep" ? 48 : options.bgBlur === "soft" ? 20 : 0;
  const bleed = blurPx * 2;

  ctx.save();
  if (blurPx > 0) {
    ctx.filter = `blur(${blurPx}px)`;
  }
  drawCoverImage(
    ctx,
    bgImage,
    -bleed,
    -bleed,
    width + bleed * 2,
    height + bleed * 2,
  );
  ctx.restore();

  const baseScrim =
    options.bgBlur === "sharp"
      ? 0.52
      : options.bgBlur === "soft"
        ? 0.62
        : 0.68;
  ctx.fillStyle = `rgba(12, 12, 14, ${baseScrim})`;
  ctx.fillRect(0, 0, width, height);

  const grad = ctx.createLinearGradient(0, 0, 0, height);
  if (options.position === "top") {
    grad.addColorStop(0, "rgba(12, 12, 14, 0.56)");
    grad.addColorStop(0.55, "rgba(12, 12, 14, 0.14)");
    grad.addColorStop(1, "rgba(12, 12, 14, 0.36)");
  } else if (options.position === "bottom") {
    grad.addColorStop(0, "rgba(12, 12, 14, 0.32)");
    grad.addColorStop(0.45, "rgba(12, 12, 14, 0.16)");
    grad.addColorStop(1, "rgba(12, 12, 14, 0.72)");
  } else {
    grad.addColorStop(0, "rgba(12, 12, 14, 0.28)");
    grad.addColorStop(0.5, "rgba(12, 12, 14, 0.38)");
    grad.addColorStop(1, "rgba(12, 12, 14, 0.36)");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
}

function drawPosterFrame(
  ctx: CanvasRenderingContext2D,
  poster: CanvasImageSource | null,
  card: ShareCardData,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  family: string,
) {
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
  ctx.shadowBlur = 44;
  ctx.shadowOffsetY = 18;
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.fillStyle = "#18181b";
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.clip();
  ctx.fillStyle = "#18181b";
  ctx.fillRect(x, y, w, h);
  const size = poster ? sourceSize(poster) : null;
  if (poster && size) {
    drawCoverImage(ctx, poster, x, y, w, h);
  } else {
    ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
    ctx.font = `500 ${Math.round(h * 0.28)}px ${family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const initial = (card.title.trim().slice(0, 1) || "?").toUpperCase();
    ctx.fillText(initial, x + w / 2, y + h / 2);
  }
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, radius);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.stroke();
  ctx.restore();
}

/**
 * Paints the share card onto a 2D context sized to SHARE_CARD_SIZES[options.format].
 */
export function drawShareCard(
  ctx: CanvasRenderingContext2D,
  card: ShareCardData,
  params: {
    options: ShareStudioOptions;
    poster: CanvasImageSource | null;
    backdrop?: CanvasImageSource | null;
    fontFamily?: string;
  },
): void {
  const { options, poster, backdrop = null } = params;
  const family =
    params.fontFamily ?? '"Inter", "Segoe UI", system-ui, sans-serif';
  const { width, height } = SHARE_CARD_SIZES[options.format];
  const isStory = options.format === "story";
  const isPortrait = options.format === "portrait";
  const padX = isStory ? 72 : isPortrait ? 68 : 64;
  const topSafe = isStory ? 140 : isPortrait ? 76 : 64;
  const bottomSafe = isStory ? 120 : isPortrait ? 76 : 64;
  const contentWidth = width - padX * 2;
  const lightSurface =
    options.bgSource === "solid" && isLightHexColor(options.bgColor || "#111113");
  const titleInk = lightSurface ? "#18181b" : "#f4f4f5";
  const metaInk = lightSurface ? "#52525b" : "#a1a1aa";
  const bodyInk = lightSurface ? "#27272a" : "#e4e4e7";
  const hairlineInk = lightSurface
    ? "rgba(0, 0, 0, 0.1)"
    : "rgba(255, 255, 255, 0.1)";
  const tierColors = card.tier
    ? (lightSurface ? TIER_CANVAS_LIGHT : TIER_CANVAS)[card.tier]
    : null;

  ctx.save();
  ctx.textBaseline = "top";

  drawBackground(ctx, width, height, options, poster, backdrop);

  const dateLabel = formatShareDate(card.loggedDate, card.datePrecision);
  const bodyText = options.showReview ? (card.body ?? "").trim() : "";

  const hasPoster = options.showPoster;
  const stacked = isStory || options.align === "center" || !hasPoster;

  const posterW = !hasPoster
    ? 0
    : isStory
      ? bodyText
        ? 520
        : 620
      : stacked
        ? isPortrait
          ? 420
          : 340
        : isPortrait
          ? 410
          : 350;
  const posterH = Math.round(posterW * 1.5);
  const posterGap = isStory ? 52 : 48;

  const textColW = stacked ? contentWidth : contentWidth - posterW - posterGap;
  const titleSize = isStory ? 66 : isPortrait ? 56 : 50;
  const titleLineH = isStory ? 76 : isPortrait ? 64 : 58;

  ctx.font = `600 ${titleSize}px ${family}`;
  const titleLines = options.showTitle
    ? wrapCanvasText(ctx, card.title.trim() || "Untitled", textColW, 3)
    : [];

  const metaParts: string[] = [];
  if (options.showYear && card.year) metaParts.push(String(card.year));
  if (options.showDate && dateLabel) {
    metaParts.push(`${dateLabel}${card.isRewatch ? " · Rewatch" : ""}`);
  }
  const metaLine = metaParts.join(" · ");
  const metaSize = isStory ? 30 : 28;
  const metaLineH = isStory ? 42 : 38;
  ctx.font = `400 ${metaSize}px ${family}`;
  const metaLines = metaLine ? wrapCanvasText(ctx, metaLine, textColW, 2) : [];

  const hasTier = Boolean(options.showTier && card.tier && tierColors);
  const tierH = hasTier ? (isStory ? 54 : 50) : 0;

  let textColH = 0;
  if (titleLines.length > 0) textColH += titleLines.length * titleLineH;
  if (metaLines.length > 0) {
    textColH += (textColH > 0 ? 16 : 0) + metaLines.length * metaLineH;
  }
  if (hasTier) {
    textColH += (textColH > 0 ? 24 : 0) + tierH;
  }

  const bodySize = isStory ? 36 : isPortrait ? 32 : 30;
  const bodyLineH = isStory ? 54 : isPortrait ? 48 : 44;
  const maxBodyLines = isStory ? 7 : isPortrait ? 6 : 4;
  ctx.font = `400 ${bodySize}px ${family}`;
  const bodyWidth = stacked ? contentWidth : textColW;
  const reviewLines = bodyText
    ? wrapCanvasText(ctx, bodyText, bodyWidth, maxBodyLines)
    : [];
  const reviewBlockH =
    reviewLines.length > 0
      ? 40 + reviewLines.length * bodyLineH
      : 0;

  const headerBlockH = stacked
    ? (hasPoster ? posterH + (textColH > 0 ? posterGap : 0) : 0) + textColH
    : Math.max(hasPoster ? posterH : 0, textColH);

  const totalBlockH = headerBlockH + (reviewBlockH > 0 ? 40 + reviewBlockH : 0);
  const availH = height - topSafe - bottomSafe;

  let startY = topSafe;
  if (options.position === "middle") {
    startY = topSafe + Math.max(0, (availH - totalBlockH) / 2);
  } else if (options.position === "bottom") {
    startY = topSafe + Math.max(0, availH - totalBlockH);
  }

  let curY = startY;
  const textAlign: CanvasTextAlign =
    options.align === "center"
      ? "center"
      : options.align === "right"
        ? "right"
        : "left";

  const drawTextColumn = (x: number, y: number, w: number) => {
    const anchorX =
      options.align === "center"
        ? x + w / 2
        : options.align === "right"
          ? x + w
          : x;
    let ty = y;

    if (titleLines.length > 0) {
      ctx.font = `600 ${titleSize}px ${family}`;
      ctx.fillStyle = titleInk;
      ctx.textAlign = textAlign;
      ctx.textBaseline = "top";
      for (const line of titleLines) {
        ctx.fillText(line, anchorX, ty);
        ty += titleLineH;
      }
    }

    if (metaLines.length > 0) {
      if (titleLines.length > 0) ty += 16;
      ctx.font = `400 ${metaSize}px ${family}`;
      ctx.fillStyle = metaInk;
      ctx.textAlign = textAlign;
      ctx.textBaseline = "top";
      for (const line of metaLines) {
        ctx.fillText(line, anchorX, ty);
        ty += metaLineH;
      }
    }

    if (hasTier && card.tier && tierColors) {
      if (titleLines.length > 0 || metaLines.length > 0) ty += 24;
      const label = TIER_CONFIG[card.tier].label;
      ctx.font = `500 ${isStory ? 26 : 24}px ${family}`;
      const labelW = ctx.measureText(label).width;
      const pillPadX = 22;
      const iconSize = isStory ? 26 : 22;
      const gap = 12;
      const pillW = pillPadX + iconSize + gap + labelW + pillPadX;
      const pillX =
        options.align === "center"
          ? x + (w - pillW) / 2
          : options.align === "right"
            ? x + w - pillW
            : x;

      roundRectPath(ctx, pillX, ty, pillW, tierH, tierH / 2);
      ctx.fillStyle = tierColors.bg;
      ctx.fill();
      ctx.save();
      roundRectPath(ctx, pillX + 0.5, ty + 0.5, pillW - 1, tierH - 1, tierH / 2);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = tierColors.border;
      ctx.stroke();
      ctx.restore();

      drawTierIcon(
        ctx,
        card.tier,
        pillX + pillPadX,
        ty + (tierH - iconSize) / 2,
        iconSize,
        tierColors.fg,
      );

      ctx.fillStyle = tierColors.fg;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, pillX + pillPadX + iconSize + gap, ty + tierH / 2 + 1);
      ctx.textBaseline = "top";
    }
  };

  if (stacked) {
    if (hasPoster) {
      const posterX =
        options.align === "center"
          ? padX + (contentWidth - posterW) / 2
          : options.align === "right"
            ? width - padX - posterW
            : padX;
      drawPosterFrame(ctx, poster, card, posterX, curY, posterW, posterH, 22, family);
      curY += posterH + (textColH > 0 ? posterGap : 0);
    }
    if (textColH > 0) {
      drawTextColumn(padX, curY, contentWidth);
      curY += textColH;
    }
  } else {
    const posterOnRight = options.align === "right";
    const posterX = posterOnRight ? width - padX - posterW : padX;
    const colX = posterOnRight ? padX : padX + posterW + posterGap;
    if (hasPoster) {
      drawPosterFrame(ctx, poster, card, posterX, curY, posterW, posterH, 20, family);
    }
    const textOffsetY = hasPoster && posterH > textColH ? Math.round((posterH - textColH) * 0.16) : 0;
    if (textColH > 0) {
      drawTextColumn(colX, curY + textOffsetY, textColW);
    }
    curY += Math.max(hasPoster ? posterH : 0, textColH);
  }

  if (reviewLines.length > 0) {
    curY += 40;
    ctx.fillStyle = hairlineInk;
    ctx.fillRect(padX, curY, contentWidth, 1);
    curY += 40;

    const anchorX =
      options.align === "center"
        ? padX + contentWidth / 2
        : options.align === "right"
          ? width - padX
          : padX;

    ctx.font = `400 ${bodySize}px ${family}`;
    ctx.fillStyle = bodyInk;
    ctx.textAlign = textAlign;
    ctx.textBaseline = "top";
    for (const line of reviewLines) {
      if (line !== "") ctx.fillText(line, anchorX, curY);
      curY += bodyLineH;
    }
  }

  ctx.restore();
}

// ----- List Share (Poster Grid & Tier List) --------------------------------

export interface ShareListItem {
  mediaItemId: number;
  title: string;
  year: number | null;
  mediaType: "movie" | "tv" | "book";
  tier: Tier | null;
  posterLocalPath: string | null;
  rank: number;
}

export interface ShareListData {
  kind: "list";
  listId: number;
  title: string;
  description: string | null;
  items: ShareListItem[];
}

export type ShareTarget =
  | ({ kind?: "entry" } & ShareCardData)
  | ShareListData;

export function isShareListData(
  target: ShareTarget | null | undefined,
): target is ShareListData {
  return Boolean(target && "kind" in target && target.kind === "list");
}

export function shareListFromDetail(detail: CustomListDetail): ShareListData {
  return {
    kind: "list",
    listId: detail.list.id,
    title: detail.list.name,
    description: detail.list.description ?? null,
    items: detail.items.map((entry, idx) => ({
      mediaItemId: entry.media.id,
      title: entry.media.title,
      year: entry.media.year ?? null,
      mediaType: entry.media.media_type === "tv" ? "tv" : "movie",
      tier: entry.media.tier ?? null,
      posterLocalPath: entry.media.poster_local_path ?? null,
      rank: idx + 1,
    })),
  };
}

export type ShareListLayout = "grid" | "tier";
export type ShareListDensity = "large" | "balanced" | "compact";

export interface ShareListStudioOptions {
  format: ShareFormat;
  position: SharePosition;
  align: ShareAlign;
  layout: ShareListLayout;
  density: ShareListDensity;
  singlePage: boolean;
  bgSource: "solid" | "poster";
  bgColor: string;
  bgBlur: ShareBgBlur;
  showHeader: boolean;
  showDescription: boolean;
  showRanks: boolean;
  showTiers: boolean;
  showTitles: boolean;
  includeUnrated: boolean;
  showBranding: boolean;
}

export const DEFAULT_SHARE_LIST_OPTIONS: ShareListStudioOptions = {
  format: "portrait",
  position: "top",
  align: "center",
  layout: "grid",
  density: "balanced",
  singlePage: false,
  bgSource: "solid",
  bgColor: "#111113",
  bgBlur: "soft",
  showHeader: true,
  showDescription: true,
  showRanks: false,
  showTiers: true,
  showTitles: false,
  includeUnrated: false,
  showBranding: true,
};

export interface ListGridDimensions {
  cols: number;
  rows: number;
  perSlide: number;
}

export function getListGridDimensions(
  format: ShareFormat,
  density: ShareListDensity,
): ListGridDimensions {
  const table: Record<ShareListDensity, Record<ShareFormat, [number, number]>> = {
    large: {
      square: [3, 3],
      portrait: [3, 4],
      story: [3, 4],
    },
    balanced: {
      square: [4, 4],
      portrait: [4, 4],
      story: [4, 5],
    },
    compact: {
      square: [5, 4],
      portrait: [5, 5],
      story: [5, 5],
    },
  };
  const [cols, rows] = table[density][format];
  return { cols, rows, perSlide: cols * rows };
}

export interface PaginatedListResult {
  pages: ShareListItem[][];
  overflowCount: number;
}

export function paginateListItems(
  items: ShareListItem[],
  perSlide: number,
  singlePage: boolean,
): PaginatedListResult {
  const safePer = Math.max(1, perSlide);
  if (items.length === 0) {
    return { pages: [[]], overflowCount: 0 };
  }
  if (singlePage && items.length > safePer) {
    const kept = Math.max(1, safePer - 1);
    return {
      pages: [items.slice(0, kept)],
      overflowCount: items.length - kept,
    };
  }
  const pages: ShareListItem[][] = [];
  for (let i = 0; i < items.length; i += safePer) {
    pages.push(items.slice(i, i + safePer));
  }
  return { pages, overflowCount: 0 };
}

export interface ShareTierGroup {
  tier: Tier | null;
  label: string;
  items: ShareListItem[];
  continued?: boolean;
}

export function groupListByTier(
  items: ShareListItem[],
  includeUnrated: boolean,
): ShareTierGroup[] {
  const buckets = new Map<Tier, ShareListItem[]>();
  for (const t of TIERS) buckets.set(t, []);
  const unrated: ShareListItem[] = [];

  for (const item of items) {
    if (item.tier && buckets.has(item.tier)) {
      buckets.get(item.tier)!.push(item);
    } else {
      unrated.push(item);
    }
  }

  const groups: ShareTierGroup[] = [];
  for (const t of TIERS) {
    const list = buckets.get(t)!;
    if (list.length > 0) {
      groups.push({ tier: t, label: TIER_CONFIG[t].label, items: list });
    }
  }
  if (includeUnrated && unrated.length > 0) {
    groups.push({ tier: null, label: "Unrated", items: unrated });
  }
  return groups;
}

export function getTierSlideCapacity(
  format: ShareFormat,
  density: ShareListDensity,
): { cols: number; maxRows: number } {
  if (density === "large") {
    return {
      cols: 4,
      maxRows: format === "story" ? 5 : format === "portrait" ? 4 : 3,
    };
  }
  if (density === "compact") {
    return {
      cols: 6,
      maxRows: format === "story" ? 7 : format === "portrait" ? 6 : 5,
    };
  }
  return {
    cols: 5,
    maxRows: format === "story" ? 6 : format === "portrait" ? 5 : 4,
  };
}

export function paginateTierGroups(
  groups: ShareTierGroup[],
  cols: number,
  maxRowsPerSlide: number,
): ShareTierGroup[][] {
  if (groups.length === 0) return [[]];
  const safeCols = Math.max(1, cols);
  const safeMaxRows = Math.max(1, maxRowsPerSlide);
  const slides: ShareTierGroup[][] = [];
  let current: ShareTierGroup[] = [];
  let usedRows = 0;

  for (const group of groups) {
    let offset = 0;
    let isContinuation = false;
    while (offset < group.items.length) {
      const remainingItems = group.items.length - offset;
      const neededRows = Math.ceil(remainingItems / safeCols);
      const headerWeight = current.length === 0 ? 0 : 0.45;
      const availRows = Math.floor(safeMaxRows - usedRows - headerWeight);

      if (availRows <= 0 && current.length > 0) {
        slides.push(current);
        current = [];
        usedRows = 0;
        continue;
      }

      const rowsToTake = Math.max(1, Math.min(neededRows, Math.max(1, availRows)));
      const takeCount = rowsToTake * safeCols;
      const slice = group.items.slice(offset, offset + takeCount);
      current.push({
        tier: group.tier,
        label: group.label,
        items: slice,
        continued: isContinuation,
      });
      usedRows += rowsToTake + headerWeight;
      offset += slice.length;
      isContinuation = true;

      if (offset < group.items.length) {
        slides.push(current);
        current = [];
        usedRows = 0;
      }
    }
  }

  if (current.length > 0) slides.push(current);
  return slides;
}

export function drawListShareCard(
  ctx: CanvasRenderingContext2D,
  list: ShareListData,
  params: {
    options: ShareListStudioOptions;
    pageIndex: number;
    totalPages: number;
    gridItems?: ShareListItem[];
    overflowCount?: number;
    tierGroups?: ShareTierGroup[];
    posters: Map<number, CanvasImageSource>;
    bgPoster?: CanvasImageSource | null;
    fontFamily?: string;
  },
): void {
  const {
    options,
    gridItems = [],
    overflowCount = 0,
    tierGroups = [],
    posters,
    bgPoster = null,
  } = params;
  const family =
    params.fontFamily ?? '"Inter", "Segoe UI", system-ui, sans-serif';
  const { width, height } = SHARE_CARD_SIZES[options.format];
  const isStory = options.format === "story";
  const isPortrait = options.format === "portrait";
  const padX = isStory ? 64 : 56;
  const topSafe = isStory ? 116 : isPortrait ? 60 : 52;
  const bottomSafe = isStory ? 96 : 56;
  const contentWidth = width - padX * 2;
  const lightSurface =
    options.bgSource === "solid" && isLightHexColor(options.bgColor || "#111113");
  const titleInk = lightSurface ? "#18181b" : "#f4f4f5";
  const metaInk = lightSurface ? "#52525b" : "#a1a1aa";
  const cardBg = lightSurface ? "rgba(0, 0, 0, 0.05)" : "rgba(255, 255, 255, 0.06)";
  const cardBorder = lightSurface ? "rgba(0, 0, 0, 0.1)" : "rgba(255, 255, 255, 0.12)";

  ctx.save();
  ctx.textBaseline = "top";
  drawBackground(
    ctx,
    width,
    height,
    {
      ...DEFAULT_SHARE_STUDIO_OPTIONS,
      bgSource: options.bgSource,
      bgColor: options.bgColor,
      bgBlur: options.bgBlur,
    },
    bgPoster,
    null,
  );

  const titleSize = isStory ? 50 : isPortrait ? 44 : 40;
  const titleLineH = isStory ? 58 : isPortrait ? 52 : 46;
  const metaSize = isStory ? 24 : 22;
  const metaLineH = isStory ? 32 : 28;
  const headerGap = isStory ? 32 : 24;

  let titleLines: string[] = [];
  let metaLines: string[] = [];
  let headerH = 0;

  if (options.showHeader) {
    ctx.font = `600 ${titleSize}px ${family}`;
    titleLines = wrapCanvasText(
      ctx,
      list.title.trim() || "Untitled List",
      contentWidth,
      2,
    );
    headerH += titleLines.length * titleLineH;

    const countLabel = `${list.items.length} ${list.items.length === 1 ? "title" : "titles"}`;
    const desc = options.showDescription ? (list.description ?? "").trim() : "";
    const metaText = desc ? `${countLabel} · ${desc}` : countLabel;
    ctx.font = `400 ${metaSize}px ${family}`;
    metaLines = wrapCanvasText(ctx, metaText, contentWidth, desc ? 2 : 1);
    headerH += 6 + metaLines.length * metaLineH + headerGap;
  }

  const footerH = 34;
  const availStageH = Math.max(180, height - topSafe - bottomSafe - footerH);
  const availH = Math.max(160, availStageH - headerH);

  const alignBlockX = (blockW: number) => {
    if (options.align === "left") return padX;
    if (options.align === "right") return padX + (contentWidth - blockW);
    return padX + Math.floor((contentWidth - blockW) / 2);
  };

  const drawHeaderAt = (yStart: number) => {
    if (!options.showHeader) return;
    let hy = yStart;
    const headerAlign: CanvasTextAlign =
      options.align === "center"
        ? "center"
        : options.align === "right"
          ? "right"
          : "left";
    const anchorX =
      options.align === "center"
        ? padX + contentWidth / 2
        : options.align === "right"
          ? width - padX
          : padX;

    ctx.font = `600 ${titleSize}px ${family}`;
    ctx.fillStyle = titleInk;
    ctx.textAlign = headerAlign;
    for (const line of titleLines) {
      ctx.fillText(line, anchorX, hy);
      hy += titleLineH;
    }

    hy += 6;
    ctx.font = `400 ${metaSize}px ${family}`;
    ctx.fillStyle = metaInk;
    for (const line of metaLines) {
      ctx.fillText(line, anchorX, hy);
      hy += metaLineH;
    }
  };

  const verticalStartY = (contentH: number) => {
    const totalBlockH = headerH + contentH;
    if (options.position === "middle") {
      return topSafe + Math.max(0, Math.floor((availStageH - totalBlockH) / 2));
    }
    if (options.position === "bottom") {
      return topSafe + Math.max(0, availStageH - totalBlockH);
    }
    return topSafe;
  };

  if (options.layout === "grid") {
    const { cols, rows } = getListGridDimensions(options.format, options.density);
    const gap = cols >= 5 ? 14 : 18;
    const captionH = options.showTitles ? 30 : 0;
    const maxCellW = Math.floor((contentWidth - gap * (cols - 1)) / cols);
    const maxPosterH = Math.floor(
      (availH - gap * (rows - 1) - captionH * rows) / rows,
    );
    const posterW = Math.max(
      40,
      Math.min(maxCellW, Math.floor(maxPosterH / 1.5)),
    );
    const posterH = Math.floor(posterW * 1.5);

    const totalSlots = gridItems.length + (overflowCount > 0 ? 1 : 0);
    const actualRows = Math.max(1, Math.ceil(totalSlots / cols));
    const contentH =
      actualRows * (posterH + captionH) + Math.max(0, actualRows - 1) * gap;
    const blockY = verticalStartY(contentH);
    drawHeaderAt(blockY);
    const curY = blockY + headerH;

    const drawItem = (item: ShareListItem, idx: number) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const itemsInRow = Math.min(cols, totalSlots - row * cols);
      const rowW = itemsInRow * posterW + Math.max(0, itemsInRow - 1) * gap;
      const rowStartX = alignBlockX(rowW);
      const x = rowStartX + col * (posterW + gap);
      const y = curY + row * (posterH + captionH + gap);
      const img = posters.get(item.mediaItemId) ?? null;

      drawPosterFrame(
        ctx,
        img,
        {
          title: item.title,
          year: item.year,
          mediaType: item.mediaType,
          tier: item.tier,
          loggedDate: null,
          datePrecision: null,
          isRewatch: false,
          body: null,
          posterLocalPath: item.posterLocalPath,
        },
        x,
        y,
        posterW,
        posterH,
        cols >= 5 ? 10 : 12,
        family,
      );

      if (options.showRanks) {
        const badgeText = `#${item.rank}`;
        ctx.font = `600 ${cols >= 5 ? 16 : 18}px ${family}`;
        const bw = Math.ceil(ctx.measureText(badgeText).width) + 16;
        const bh = cols >= 5 ? 26 : 28;
        roundRectPath(ctx, x + 8, y + 8, bw, bh, 8);
        ctx.fillStyle = "rgba(9, 9, 11, 0.78)";
        ctx.fill();
        ctx.fillStyle = "#f4f4f5";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(badgeText, x + 16, y + 8 + bh / 2 + 0.5);
        ctx.textBaseline = "top";
      }

      if (options.showTiers && item.tier) {
        const tc = TIER_CANVAS[item.tier];
        const sz = cols >= 5 ? 26 : 30;
        const bx = x + posterW - sz - 8;
        const by = y + 8;
        roundRectPath(ctx, bx, by, sz, sz, sz / 2);
        ctx.fillStyle = "rgba(9, 9, 11, 0.82)";
        ctx.fill();
        ctx.save();
        roundRectPath(ctx, bx + 0.5, by + 0.5, sz - 1, sz - 1, sz / 2);
        ctx.lineWidth = 1;
        ctx.strokeStyle = tc.border;
        ctx.stroke();
        ctx.restore();
        drawTierIcon(
          ctx,
          item.tier,
          bx + (sz - (cols >= 5 ? 14 : 16)) / 2,
          by + (sz - (cols >= 5 ? 14 : 16)) / 2,
          cols >= 5 ? 14 : 16,
          tc.fg,
        );
      }

      if (options.showTitles) {
        ctx.font = `500 ${cols >= 5 ? 16 : 18}px ${family}`;
        ctx.fillStyle = titleInk;
        ctx.textAlign = "left";
        const [line] = wrapCanvasText(ctx, item.title, posterW, 1);
        if (line) {
          ctx.fillText(line, x, y + posterH + 6);
        }
      }
    };

    gridItems.forEach((item, idx) => drawItem(item, idx));

    if (overflowCount > 0) {
      const idx = gridItems.length;
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const itemsInRow = Math.min(cols, totalSlots - row * cols);
      const rowW = itemsInRow * posterW + Math.max(0, itemsInRow - 1) * gap;
      const rowStartX = alignBlockX(rowW);
      const x = rowStartX + col * (posterW + gap);
      const y = curY + row * (posterH + captionH + gap);
      roundRectPath(ctx, x, y, posterW, posterH, cols >= 5 ? 10 : 12);
      ctx.fillStyle = cardBg;
      ctx.fill();
      ctx.save();
      roundRectPath(ctx, x + 0.5, y + 0.5, posterW - 1, posterH - 1, cols >= 5 ? 10 : 12);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = cardBorder;
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = titleInk;
      ctx.font = `600 ${cols >= 5 ? 24 : 28}px ${family}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`+${overflowCount}`, x + posterW / 2, y + posterH / 2 - 12);
      ctx.font = `400 ${cols >= 5 ? 18 : 20}px ${family}`;
      ctx.fillStyle = metaInk;
      ctx.fillText("more", x + posterW / 2, y + posterH / 2 + 16);
      ctx.textBaseline = "top";
    }
  } else {
    const { cols } = getTierSlideCapacity(options.format, options.density);
    const gap = cols >= 6 ? 12 : 14;
    const pillH = 34;
    const tierHeaderH = pillH + 14;
    const bandGap = 24;
    const totalRows = tierGroups.reduce(
      (acc, g) => acc + Math.max(1, Math.ceil(g.items.length / cols)),
      0,
    );
    const totalBands = Math.max(1, tierGroups.length);
    const maxPosterH = Math.floor(
      (availH -
        totalBands * tierHeaderH -
        Math.max(0, totalBands - 1) * bandGap -
        Math.max(0, totalRows - totalBands) * gap) /
        Math.max(1, totalRows),
    );
    const maxCellW = Math.floor((contentWidth - gap * (cols - 1)) / cols);
    const posterW = Math.max(
      40,
      Math.min(maxCellW, Math.floor(maxPosterH / 1.5)),
    );
    const posterH = Math.floor(posterW * 1.5);
    const gridW = cols * posterW + (cols - 1) * gap;
    const tierStartX = alignBlockX(gridW);

    const contentH =
      tierGroups.length === 0
        ? 0
        : tierGroups.reduce((acc, g, idx) => {
            const groupRows = Math.max(1, Math.ceil(g.items.length / cols));
            const bandH =
              tierHeaderH +
              groupRows * posterH +
              Math.max(0, groupRows - 1) * gap;
            return acc + bandH + (idx < tierGroups.length - 1 ? bandGap : 0);
          }, 0);

    const blockY = verticalStartY(contentH);
    drawHeaderAt(blockY);
    let y = blockY + headerH;

    for (const group of tierGroups) {
      const tc = group.tier
        ? (lightSurface ? TIER_CANVAS_LIGHT : TIER_CANVAS)[group.tier]
        : {
            fg: metaInk,
            bg: cardBg,
            border: cardBorder,
          };

      const labelText = group.label;
      ctx.font = `600 20px ${family}`;
      const labelW = ctx.measureText(labelText).width;
      const iconSize = group.tier ? 18 : 0;
      const pillPadX = 14;
      const pillGap = group.tier ? 8 : 0;
      const pillW = pillPadX + iconSize + pillGap + labelW + pillPadX;
      const pillX =
        options.align === "center"
          ? tierStartX + Math.floor((gridW - pillW) / 2)
          : options.align === "right"
            ? tierStartX + gridW - pillW
            : tierStartX;

      roundRectPath(ctx, pillX, y, pillW, pillH, pillH / 2);
      ctx.fillStyle = tc.bg;
      ctx.fill();
      ctx.save();
      roundRectPath(
        ctx,
        pillX + 0.5,
        y + 0.5,
        pillW - 1,
        pillH - 1,
        pillH / 2,
      );
      ctx.lineWidth = 1;
      ctx.strokeStyle = tc.border;
      ctx.stroke();
      ctx.restore();

      if (group.tier) {
        drawTierIcon(
          ctx,
          group.tier,
          pillX + pillPadX,
          y + (pillH - iconSize) / 2,
          iconSize,
          tc.fg,
        );
      }
      ctx.fillStyle = tc.fg;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        labelText,
        pillX + pillPadX + iconSize + pillGap,
        y + pillH / 2 + 0.5,
      );
      ctx.textBaseline = "top";

      y += tierHeaderH;

      group.items.forEach((item, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const itemsInRow = Math.min(cols, group.items.length - row * cols);
        const rowW = itemsInRow * posterW + Math.max(0, itemsInRow - 1) * gap;
        const rowStartX = alignBlockX(rowW);
        const ix = rowStartX + col * (posterW + gap);
        const iy = y + row * (posterH + gap);
        const img = posters.get(item.mediaItemId) ?? null;
        drawPosterFrame(
          ctx,
          img,
          {
            title: item.title,
            year: item.year,
            mediaType: item.mediaType,
            tier: item.tier,
            loggedDate: null,
            datePrecision: null,
            isRewatch: false,
            body: null,
            posterLocalPath: item.posterLocalPath,
          },
          ix,
          iy,
          posterW,
          posterH,
          10,
          family,
        );
      });

      const groupRows = Math.max(1, Math.ceil(group.items.length / cols));
      y += groupRows * posterH + Math.max(0, groupRows - 1) * gap + bandGap;
    }
  }

  if (options.showBranding) {
    const footerY = height - bottomSafe - 18;
    ctx.font = `500 20px ${family}`;
    ctx.fillStyle = metaInk;
    ctx.textAlign = "left";
    ctx.fillText(APP_NAME, padX, footerY);
  }

  ctx.restore();
}
