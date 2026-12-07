/**
 * Share the current view.
 *
 * Uses the native share sheet when the platform exposes it (the Android
 * WebView does), and falls back to the clipboard exactly like the download
 * links do. Nothing is sent anywhere by this module: the URL is handed to the
 * OS share sheet or copied locally.
 */
export type ShareResult = "shared" | "copied" | "cancelled" | "failed";

function currentNavigator(): Navigator | undefined {
  return typeof navigator === "undefined" ? undefined : navigator;
}

export async function shareView(url: string, title: string): Promise<ShareResult> {
  const nav = currentNavigator();

  if (nav?.share) {
    try {
      await nav.share({ title, url });
      return "shared";
    } catch (error) {
      // The user dismissed the sheet: copying behind their back would be
      // surprising, so stop here.
      if ((error as { name?: string } | null)?.name === "AbortError") return "cancelled";
      // Any other failure falls through to the clipboard.
    }
  }

  try {
    if (!nav?.clipboard?.writeText) return "failed";
    await nav.clipboard.writeText(url);
    return "copied";
  } catch {
    return "failed";
  }
}
