/**
 * Radar filter/sort/view state as a shareable URL query.
 *
 * The URL is the source of truth when it carries any radar param, so a link
 * like `/#/?genre=Drama&country=KR&sort=rating` renders the same view for
 * everyone. When the URL carries no radar param at all we fall back to the
 * local mirror (sessionStorage), which keeps the app's "remember my view"
 * behaviour for a user who never shares anything.
 *
 * Only filter/view state is ever written here: no identity, no history.
 */
import { RADAR_DEFAULTS, type RadarFilterState } from "./radar-filters";
import type { RadarView } from "./radar-group-limit";
import { readUiState, writeUiState } from "./ui-state";

export type RadarSort = "date" | "rating" | "popularity" | "alphabetical";

export interface RadarUrlState extends RadarFilterState {
  sort: RadarSort;
  view: RadarView;
}

export const RADAR_URL_DEFAULTS: RadarUrlState = {
  ...RADAR_DEFAULTS,
  sort: "date",
  view: "grid",
};

/** Every query key this module owns. Reset removes exactly these. */
export const RADAR_PARAM_KEYS = [
  "category",
  "popular",
  "unscripted",
  "language",
  "country",
  "genre",
  "sort",
  "view",
] as const;

const CATEGORIES = new Set<string>(["all", "new", "returning", "announced"]);
const SORTS = new Set<string>(["date", "rating", "popularity", "alphabetical"]);
const VIEWS = new Set<string>(["grid", "list", "compact"]);

function boolParam(value: string | null, fallback: boolean): boolean {
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  return fallback;
}

function textParam(value: string | null, fallback: string): string {
  if (value === null) return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed : fallback;
}

/** True when the query carries at least one radar key. */
export function hasRadarParams(params: URLSearchParams): boolean {
  return RADAR_PARAM_KEYS.some((key) => params.has(key));
}

/** Clamp a state read from storage or the URL to values the UI understands. */
export function normalizeRadarState(state: RadarUrlState): RadarUrlState {
  return {
    category: CATEGORIES.has(state.category) ? state.category : RADAR_URL_DEFAULTS.category,
    onlyPopular:
      typeof state.onlyPopular === "boolean" ? state.onlyPopular : RADAR_URL_DEFAULTS.onlyPopular,
    hideUnscripted:
      typeof state.hideUnscripted === "boolean"
        ? state.hideUnscripted
        : RADAR_URL_DEFAULTS.hideUnscripted,
    language:
      typeof state.language === "string" && state.language
        ? state.language
        : RADAR_URL_DEFAULTS.language,
    country:
      typeof state.country === "string" && state.country
        ? state.country
        : RADAR_URL_DEFAULTS.country,
    genre: typeof state.genre === "string" && state.genre ? state.genre : null,
    sort: SORTS.has(state.sort) ? state.sort : RADAR_URL_DEFAULTS.sort,
    view: VIEWS.has(state.view) ? state.view : RADAR_URL_DEFAULTS.view,
  };
}

/**
 * Read the radar state from a query.
 *
 * - No radar param: return the local mirror (normalized).
 * - Any radar param: start from the defaults and overlay the query, so a
 *   shared link never inherits the recipient's local choices.
 */
export function parseRadarParams(params: URLSearchParams, local: RadarUrlState): RadarUrlState {
  if (!hasRadarParams(params)) return normalizeRadarState(local);

  const category = params.get("category");
  const sort = params.get("sort");
  const view = params.get("view");
  const genre = textParam(params.get("genre"), "");

  return {
    category:
      category && CATEGORIES.has(category)
        ? (category as RadarUrlState["category"])
        : RADAR_URL_DEFAULTS.category,
    onlyPopular: boolParam(params.get("popular"), RADAR_URL_DEFAULTS.onlyPopular),
    hideUnscripted: boolParam(params.get("unscripted"), RADAR_URL_DEFAULTS.hideUnscripted),
    language: textParam(params.get("language"), RADAR_URL_DEFAULTS.language),
    country: textParam(params.get("country"), RADAR_URL_DEFAULTS.country),
    genre: genre || null,
    sort: sort && SORTS.has(sort) ? (sort as RadarSort) : RADAR_URL_DEFAULTS.sort,
    view: view && VIEWS.has(view) ? (view as RadarView) : RADAR_URL_DEFAULTS.view,
  };
}

/** Write only the values that differ from the defaults, in a stable order. */
export function serializeRadarParams(state: RadarUrlState): URLSearchParams {
  const normalized = normalizeRadarState(state);
  const params = new URLSearchParams();

  if (normalized.category !== RADAR_URL_DEFAULTS.category) {
    params.set("category", normalized.category);
  }
  if (normalized.onlyPopular !== RADAR_URL_DEFAULTS.onlyPopular) {
    params.set("popular", normalized.onlyPopular ? "1" : "0");
  }
  if (normalized.hideUnscripted !== RADAR_URL_DEFAULTS.hideUnscripted) {
    params.set("unscripted", normalized.hideUnscripted ? "1" : "0");
  }
  if (normalized.language !== RADAR_URL_DEFAULTS.language) {
    params.set("language", normalized.language);
  }
  if (normalized.country !== RADAR_URL_DEFAULTS.country) {
    params.set("country", normalized.country);
  }
  if (normalized.genre !== RADAR_URL_DEFAULTS.genre) {
    params.set("genre", normalized.genre ?? "");
  }
  if (normalized.sort !== RADAR_URL_DEFAULTS.sort) {
    params.set("sort", normalized.sort);
  }
  if (normalized.view !== RADAR_URL_DEFAULTS.view) {
    params.set("view", normalized.view);
  }

  return params;
}

/** Remove every radar key, keeping unrelated query params intact. */
export function clearRadarParams(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of RADAR_PARAM_KEYS) next.delete(key);
  return next;
}

export function isRadarDefault(state: RadarUrlState): boolean {
  return serializeRadarParams(state).toString() === "";
}

// --- local mirror (sessionStorage) -----------------------------------------

const LOCAL_KEYS = {
  category: "radar.category.v2",
  onlyPopular: "radar.onlyPopular.v2",
  genre: "radar.genre",
  view: "radar.view",
  hideUnscripted: "radar.hideUnscripted",
  sort: "radar.sortBy",
  language: "radar.language.v2",
  country: "radar.country.v2",
} as const;

export function readLocalRadarState(): RadarUrlState {
  return normalizeRadarState({
    category: readUiState(LOCAL_KEYS.category, RADAR_URL_DEFAULTS.category),
    onlyPopular: readUiState(LOCAL_KEYS.onlyPopular, RADAR_URL_DEFAULTS.onlyPopular),
    hideUnscripted: readUiState(LOCAL_KEYS.hideUnscripted, RADAR_URL_DEFAULTS.hideUnscripted),
    language: readUiState(LOCAL_KEYS.language, RADAR_URL_DEFAULTS.language),
    country: readUiState(LOCAL_KEYS.country, RADAR_URL_DEFAULTS.country),
    genre: readUiState(LOCAL_KEYS.genre, RADAR_URL_DEFAULTS.genre),
    sort: readUiState(LOCAL_KEYS.sort, RADAR_URL_DEFAULTS.sort),
    view: readUiState(LOCAL_KEYS.view, RADAR_URL_DEFAULTS.view),
  });
}

export function writeLocalRadarState(state: RadarUrlState): void {
  const normalized = normalizeRadarState(state);
  writeUiState(LOCAL_KEYS.category, normalized.category);
  writeUiState(LOCAL_KEYS.onlyPopular, normalized.onlyPopular);
  writeUiState(LOCAL_KEYS.hideUnscripted, normalized.hideUnscripted);
  writeUiState(LOCAL_KEYS.language, normalized.language);
  writeUiState(LOCAL_KEYS.country, normalized.country);
  writeUiState(LOCAL_KEYS.genre, normalized.genre);
  writeUiState(LOCAL_KEYS.sort, normalized.sort);
  writeUiState(LOCAL_KEYS.view, normalized.view);
}
