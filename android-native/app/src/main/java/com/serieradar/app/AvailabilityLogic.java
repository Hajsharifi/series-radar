package com.serieradar.app;

/**
 * Pure decision logic for the dub/sub new-episode alert (unit-testable, no
 * Android runtime). State per series is the last notified episode key plus
 * the kinds already announced for it, so the same episode never notifies
 * twice — unless the other kind (dub after sub, or vice versa) arrives
 * later, which is exactly the event the user is waiting for.
 */
public final class AvailabilityLogic {

    public enum Decision { NONE, BASELINE, NOTIFY }

    /** A first-seen latest episode only notifies when it aired this recently;
     *  older ones are recorded silently so following a finished series does
     *  not produce a stale "new episode" alert. */
    static final int FIRST_SEEN_RECENT_DAYS = 14;

    private AvailabilityLogic() {}

    public static String episodeKey(int season, int episode) {
        return "S" + season + "E" + episode;
    }

    public static String kinds(boolean dub, boolean sub) {
        if (dub && sub) return "dub,sub";
        if (dub) return "dub";
        if (sub) return "sub";
        return "";
    }

    public static String unionKinds(String previous, boolean dub, boolean sub) {
        boolean mergedDub = dub || hasKind(previous, "dub");
        boolean mergedSub = sub || hasKind(previous, "sub");
        return kinds(mergedDub, mergedSub);
    }

    static boolean hasKind(String kinds, String kind) {
        if (kinds == null) return false;
        for (String part : kinds.split(",")) {
            if (kind.equals(part.trim())) return true;
        }
        return false;
    }

    /**
     * @param previousKey   last notified episode key ("S2E1"), null/empty if
     *                      this series was never checked before
     * @param previousKinds kinds already announced for that episode
     * @param airDate       latest episode air date (yyyy-MM-dd), may be null
     * @param todayEpochDay today in Tehran as an epoch day
     */
    public static Decision decide(String previousKey, String previousKinds,
                                  int season, int episode,
                                  boolean dub, boolean sub,
                                  String airDate, long todayEpochDay) {
        if (season <= 0 || episode <= 0 || (!dub && !sub)) return Decision.NONE;
        String key = episodeKey(season, episode);
        if (previousKey == null || previousKey.isEmpty()) {
            long aired = epochDay(airDate);
            boolean recent = aired != Long.MIN_VALUE
                    && todayEpochDay - aired >= -1
                    && todayEpochDay - aired <= FIRST_SEEN_RECENT_DAYS;
            return recent ? Decision.NOTIFY : Decision.BASELINE;
        }
        if (!key.equals(previousKey)) {
            // A different episode: notify only when it is actually newer, so
            // a stale API answer can never rewind the state and re-alert.
            return isNewer(season, episode, previousKey) ? Decision.NOTIFY : Decision.NONE;
        }
        boolean newKind = (dub && !hasKind(previousKinds, "dub"))
                || (sub && !hasKind(previousKinds, "sub"));
        return newKind ? Decision.NOTIFY : Decision.NONE;
    }

    static boolean isNewer(int season, int episode, String previousKey) {
        int[] previous = parseKey(previousKey);
        if (previous == null) return true;
        return season > previous[0] || (season == previous[0] && episode > previous[1]);
    }

    static int[] parseKey(String key) {
        if (key == null) return null;
        try {
            int eIndex = key.indexOf('E');
            if (!key.startsWith("S") || eIndex <= 1) return null;
            return new int[]{
                    Integer.parseInt(key.substring(1, eIndex)),
                    Integer.parseInt(key.substring(eIndex + 1)),
            };
        } catch (Exception ignored) {
            return null;
        }
    }

    /** Days since 1970-01-01 for a yyyy-MM-dd date; Long.MIN_VALUE if invalid. */
    public static long epochDay(String date) {
        if (date == null || date.length() < 10) return Long.MIN_VALUE;
        try {
            int year = Integer.parseInt(date.substring(0, 4));
            int month = Integer.parseInt(date.substring(5, 7));
            int day = Integer.parseInt(date.substring(8, 10));
            if (month < 1 || month > 12 || day < 1 || day > 31) return Long.MIN_VALUE;
            return epochDay(year, month, day);
        } catch (Exception ignored) {
            return Long.MIN_VALUE;
        }
    }

    /** Howard Hinnant's days-from-civil; avoids java.time (API 26+) on minSdk 24. */
    public static long epochDay(int year, int month, int day) {
        int y = month <= 2 ? year - 1 : year;
        int era = Math.floorDiv(y, 400);
        int yoe = y - era * 400;
        int mp = month > 2 ? month - 3 : month + 9;
        int doy = (153 * mp + 2) / 5 + day - 1;
        int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        return era * 146097L + doe - 719468L;
    }
}
