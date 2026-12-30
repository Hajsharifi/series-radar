/**
 * «کارت تصویری هفته» (v1.30): a shareable Persian PNG of the week's
 * episodes for starred shows, drawn on a canvas entirely on-device.
 * The model builder is pure/unit-tested; drawing is RTL with the app font
 * when available and never fetches posters (no CORS/taint surprises).
 */

import { episodeLabelFa, type CalendarDay, type CalendarEntry } from "./calendar";
import { toPersianDigits } from "./date";

export interface WeeklyCardLine {
  dayLabel: string;
  jalali: string;
  items: string[];
}

export interface WeeklyCardModel {
  title: string;
  rangeLabel: string;
  lines: WeeklyCardLine[];
  total: number;
  /** Episodes beyond the card cap, honestly reported on the card. */
  overflow: number;
}

export const WEEKLY_CARD_MAX_ITEMS = 14;

export function buildWeeklyCardModel(
  days: CalendarDay[],
  entries: CalendarEntry[],
  rangeLabel: string,
  weekTitle: string,
): WeeklyCardModel {
  const byDay = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    const list = byDay.get(entry.day) ?? [];
    list.push(entry);
    byDay.set(entry.day, list);
  }
  const lines: WeeklyCardLine[] = [];
  let shown = 0;
  let overflow = 0;
  for (const day of days) {
    const dayEntries = byDay.get(day.key) ?? [];
    if (dayEntries.length === 0) continue;
    const items: string[] = [];
    for (const entry of dayEntries) {
      if (shown >= WEEKLY_CARD_MAX_ITEMS) {
        overflow += 1;
        continue;
      }
      shown += 1;
      items.push(
        `${entry.title} — ${episodeLabelFa(entry.season, entry.episode)}`,
      );
    }
    if (items.length > 0) {
      lines.push({
        dayLabel: day.isToday ? "امروز" : day.weekday || day.relative,
        jalali: day.jalali,
        items,
      });
    }
  }
  return {
    title: `قسمت‌های ${weekTitle}`,
    rangeLabel,
    lines,
    total: entries.length,
    overflow,
  };
}

function truncate(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let value = text;
  while (value.length > 4 && ctx.measureText(`${value}…`).width > maxWidth) {
    value = value.slice(0, -1);
  }
  return `${value}…`;
}

/** Draw the card at 1080×1350 (4:5, good for Telegram/WhatsApp/Instagram). */
export function drawWeeklyCard(
  canvas: HTMLCanvasElement,
  model: WeeklyCardModel,
): void {
  const width = 1080;
  const height = 1350;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const font = (weight: number, size: number) =>
    `${weight} ${size}px Vazirmatn, Tahoma, sans-serif`;

  // Background: deep navy with a soft amber glow (app palette).
  ctx.fillStyle = "#070b16";
  ctx.fillRect(0, 0, width, height);
  const glow = ctx.createRadialGradient(width * 0.85, 60, 40, width * 0.85, 60, 620);
  glow.addColorStop(0, "rgba(245,179,1,0.28)");
  glow.addColorStop(1, "rgba(245,179,1,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);
  const glow2 = ctx.createRadialGradient(80, height - 40, 40, 80, height - 40, 560);
  glow2.addColorStop(0, "rgba(56,189,248,0.20)");
  glow2.addColorStop(1, "rgba(56,189,248,0)");
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, width, height);

  ctx.direction = "rtl";
  const right = width - 72;
  const maxText = width - 144;

  ctx.textAlign = "right";
  ctx.fillStyle = "#f5b301";
  ctx.font = font(700, 34);
  ctx.fillText("رادار سریال", right, 104);

  ctx.fillStyle = "#ffffff";
  ctx.font = font(800, 64);
  ctx.fillText(truncate(ctx, model.title, maxText), right, 190);

  ctx.fillStyle = "#9aa6c9";
  ctx.font = font(500, 34);
  ctx.fillText(
    `${model.rangeLabel} · ${toPersianDigits(model.total)} قسمت از سریال‌های ستاره‌شده`,
    right,
    248,
  );

  ctx.strokeStyle = "rgba(245,179,1,0.5)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(right, 286);
  ctx.lineTo(right - 180, 286);
  ctx.stroke();

  let y = 372;
  if (model.lines.length === 0) {
    ctx.fillStyle = "#cbd5f5";
    ctx.font = font(600, 42);
    ctx.fillText("این هفته قسمت تازه‌ای برای سریال‌های ستاره‌شده نیست.", right, y);
  }
  for (const line of model.lines) {
    if (y > height - 190) break;
    ctx.fillStyle = "#f5b301";
    ctx.font = font(800, 40);
    ctx.fillText(`${line.dayLabel} · ${line.jalali}`, right, y);
    y += 58;
    ctx.font = font(600, 40);
    for (const item of line.items) {
      if (y > height - 150) break;
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(right - 10, y - 13, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#f1f5ff";
      ctx.fillText(truncate(ctx, item, maxText - 48), right - 42, y);
      y += 58;
    }
    y += 26;
  }

  if (model.overflow > 0) {
    ctx.fillStyle = "#9aa6c9";
    ctx.font = font(500, 32);
    ctx.fillText(
      `و ${toPersianDigits(model.overflow)} قسمت دیگر در تقویم اپ`,
      right,
      height - 118,
    );
  }

  ctx.fillStyle = "#6d7aa3";
  ctx.font = font(500, 30);
  ctx.fillText("ساخته‌شده با رادار سریال · radar.hajsharifi.online", right, height - 62);
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.includes(",") ? result.split(",")[1] : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
