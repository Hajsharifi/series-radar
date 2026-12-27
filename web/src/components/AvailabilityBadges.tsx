import { useAvailability, type AvailabilityMediaType } from "../lib/availability";

interface AvailabilityBadgesProps {
  type: AvailabilityMediaType;
  id: number;
  /** False for non-TMDB ids (legacy TVMaze rows), which have no TMDB id. */
  enabled?: boolean;
}

const BADGE =
  "inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-micro font-semibold ring-1";

/** «دوبله» / «زیرنویس‌چسبیده» chips for a title card; nothing when unknown. */
export function AvailabilityBadges({ type, id, enabled = true }: AvailabilityBadgesProps) {
  const availability = useAvailability(type, id, enabled);
  if (!availability || (!availability.dub && !availability.sub)) return null;
  return (
    <>
      {availability.dub && (
        <span className={`${BADGE} bg-emerald-400/15 text-emerald-200 ring-emerald-400/30`}>
          دوبله
        </span>
      )}
      {availability.sub && (
        <span className={`${BADGE} bg-sky-400/15 text-sky-200 ring-sky-400/30`}>
          زیرنویس‌چسبیده
        </span>
      )}
    </>
  );
}

/**
 * Fixed-height badge row for poster cards: the space is always reserved, so
 * badges arriving from the batch request never shift the card layout.
 */
export function AvailabilityBadgeRow(props: AvailabilityBadgesProps) {
  return (
    <div className="flex min-h-5 flex-wrap items-center gap-1" dir="rtl">
      <AvailabilityBadges {...props} />
    </div>
  );
}
