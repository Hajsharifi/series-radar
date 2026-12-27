/**
 * Share a view, a title, or a watchlist.
 *
 * Order: the Android shell's share sheet (ACTION_SEND chooser via the
 * bridge), then the Web Share API, then the clipboard. Nothing is sent
 * anywhere by this module: the text is handed to the OS share sheet or
 * copied locally.
 */
import { shareViaNative } from "./native";

export type ShareResult = "shared" | "copied" | "cancelled" | "failed";

function currentNavigator(): Navigator | undefined {
  return typeof navigator === "undefined" ? undefined : navigator;
}

export async function copyText(text: string): Promise<boolean> {
  const nav = currentNavigator();
  try {
    if (!nav?.clipboard?.writeText) return false;
    await nav.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Shares free text (Persian message + link) through the best local route. */
export async function shareText(text: string, title: string): Promise<ShareResult> {
  if (shareViaNative(title, text)) return "shared";
  const nav = currentNavigator();
  if (nav?.share) {
    try {
      await nav.share({ title, text });
      return "shared";
    } catch (error) {
      // The user dismissed the sheet: copying behind their back would be
      // surprising, so stop here.
      if ((error as { name?: string } | null)?.name === "AbortError") return "cancelled";
      // Any other failure falls through to the clipboard.
    }
  }
  return (await copyText(text)) ? "copied" : "failed";
}

export async function shareView(url: string, title: string): Promise<ShareResult> {
  const nav = currentNavigator();

  if (nav?.share) {
    try {
      await nav.share({ title, url });
      return "shared";
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "AbortError") return "cancelled";
    }
  }

  return (await copyText(url)) ? "copied" : "failed";
}

/** Persian status line for a finished share/copy attempt. */
export function shareResultLabel(result: ShareResult | "idle"): string {
  switch (result) {
    case "shared":
      return "پنجرهٔ اشتراک‌گذاری باز شد";
    case "copied":
      return "کپی شد؛ هرجا خواستی بچسبان";
    case "failed":
      return "اشتراک‌گذاری ممکن نشد";
    default:
      return "";
  }
}
