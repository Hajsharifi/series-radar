import { useEffect, useRef, useState } from "react";
import { Share2 } from "lucide-react";
import { Button } from "./ui";
import { shareResultLabel, shareText, type ShareResult } from "../lib/share";
import { buildTitleShare, type TitleShareInput } from "../lib/share-list";

/**
 * «اشتراک‌گذاری» for a title/episode: Android share sheet in the app,
 * Web Share / clipboard on the web. The link is the production hash route,
 * so the recipient lands on this exact title (and episode, when selected).
 */
export function ShareTitleButton({ input }: { input: TitleShareInput }) {
  const [status, setStatus] = useState<ShareResult | "idle">("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const onShare = async () => {
    const { text } = buildTitleShare(input);
    const result = await shareText(text, input.title);
    setStatus(result);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("idle"), 3500);
  };

  const label = shareResultLabel(status);
  return (
    <span className="inline-flex items-center gap-2">
      {label && (
        <span role="status" className="text-caption text-emerald-300">
          {label}
        </span>
      )}
      <Button variant="secondary" size="sm" onClick={() => void onShare()}>
        <Share2 className="h-3.5 w-3.5" strokeWidth={1.8} />
        اشتراک‌گذاری
      </Button>
    </span>
  );
}
