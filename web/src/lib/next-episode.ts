import type { DirectSource } from "./sources";

export interface SeasonOption {
  season: number;
  episodes: number;
}

/**
 * «قسمت بعد» for the internal player: which episode follows the current
 * one, and which of its direct files to autoplay. The web layer prefetches
 * the next episode's sources while the panel is open; only when a real
 * playable file is known does the player get autoplay data (with a
 * cancellable countdown). Otherwise it gets just a label and shows an
 * honest «قسمت بعد» button instead of pretending.
 */

export interface NextEpisodeRef {
  season: number;
  episode: number;
}

/** Next episode within the season, else episode 1 of the next season. */
export function nextEpisodeRef(
  seasons: SeasonOption[],
  season: number,
  episode: number,
): NextEpisodeRef | null {
  const sorted = [...seasons].sort((a, b) => a.season - b.season);
  const current = sorted.find((option) => option.season === season);
  if (current && episode < current.episodes) {
    return { season, episode: episode + 1 };
  }
  const nextSeason = sorted.find((option) => option.season > season);
  if (nextSeason && nextSeason.episodes >= 1) {
    return { season: nextSeason.season, episode: 1 };
  }
  return null;
}

/**
 * File to autoplay for the next episode: prefer the same kind the user
 * just played (dub stays dub), then any non-softsub direct file (so the
 * Persian subtitle can attach), then whatever exists.
 */
export function pickNextEpisodeFile(
  items: DirectSource[],
  currentKind: DirectSource["kind"],
): DirectSource | null {
  if (items.length === 0) return null;
  return (
    items.find((item) => item.kind === currentKind && item.kind !== "softsub")
    ?? items.find((item) => item.kind !== "softsub")
    ?? items[0]
  );
}

export function episodeLabelFa(season: number, episode: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `S${pad(season)}E${pad(episode)}`;
}
