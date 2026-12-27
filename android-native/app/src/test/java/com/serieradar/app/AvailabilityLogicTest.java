package com.serieradar.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** Pure-logic guards for the dub/sub new-episode alert. */
public class AvailabilityLogicTest {

    private static final long TODAY = AvailabilityLogic.epochDay(2026, 12, 27);

    @Test
    public void epochDayMatchesKnownDates() {
        assertEquals(0L, AvailabilityLogic.epochDay(1970, 1, 1));
        assertEquals(0L, AvailabilityLogic.epochDay("1970-01-01"));
        assertEquals(20000L, AvailabilityLogic.epochDay("2024-10-04"));
        assertEquals(Long.MIN_VALUE, AvailabilityLogic.epochDay("not-a-date"));
        assertEquals(Long.MIN_VALUE, AvailabilityLogic.epochDay(null));
    }

    @Test
    public void firstSeenRecentEpisodeNotifiesOldOneBaselines() {
        assertEquals(AvailabilityLogic.Decision.NOTIFY, AvailabilityLogic.decide(
                "", "", 2, 5, true, false, "2026-12-25", TODAY));
        assertEquals(AvailabilityLogic.Decision.BASELINE, AvailabilityLogic.decide(
                null, null, 2, 5, true, false, "2026-11-01", TODAY));
        assertEquals(AvailabilityLogic.Decision.BASELINE, AvailabilityLogic.decide(
                "", "", 2, 5, false, true, null, TODAY));
    }

    @Test
    public void sameEpisodeNeverRenotifiesUnlessNewKindArrives() {
        assertEquals(AvailabilityLogic.Decision.NONE, AvailabilityLogic.decide(
                "S2E5", "sub", 2, 5, false, true, "2026-12-25", TODAY));
        assertEquals(AvailabilityLogic.Decision.NOTIFY, AvailabilityLogic.decide(
                "S2E5", "sub", 2, 5, true, true, "2026-12-25", TODAY));
        assertEquals(AvailabilityLogic.Decision.NONE, AvailabilityLogic.decide(
                "S2E5", "dub,sub", 2, 5, true, true, "2026-12-25", TODAY));
    }

    @Test
    public void newerEpisodeNotifiesOlderNeverRewinds() {
        assertEquals(AvailabilityLogic.Decision.NOTIFY, AvailabilityLogic.decide(
                "S2E5", "dub,sub", 2, 6, false, true, "2027-01-01", TODAY));
        assertEquals(AvailabilityLogic.Decision.NOTIFY, AvailabilityLogic.decide(
                "S2E9", "dub", 3, 1, true, false, "2027-03-01", TODAY));
        assertEquals(AvailabilityLogic.Decision.NONE, AvailabilityLogic.decide(
                "S2E6", "sub", 2, 5, true, true, "2026-12-25", TODAY));
    }

    @Test
    public void noKindNoAlert() {
        assertEquals(AvailabilityLogic.Decision.NONE, AvailabilityLogic.decide(
                "", "", 2, 5, false, false, "2026-12-25", TODAY));
        assertEquals(AvailabilityLogic.Decision.NONE, AvailabilityLogic.decide(
                "S2E4", "dub", 0, 0, true, true, null, TODAY));
    }

    @Test
    public void kindsUnion() {
        assertEquals("dub,sub", AvailabilityLogic.unionKinds("sub", true, false));
        assertEquals("sub", AvailabilityLogic.unionKinds("sub", false, true));
        assertEquals("dub", AvailabilityLogic.kinds(true, false));
        assertEquals("", AvailabilityLogic.kinds(false, false));
        assertEquals("S10E12", AvailabilityLogic.episodeKey(10, 12));
    }
}
