package com.serieradar.app;

import java.util.Locale;

/**
 * Pure helpers for offline (in-app) video downloads: filename safety,
 * progress maths and HTTP Range decisions. Kept free of Android APIs so the
 * rules are unit-testable on the JVM.
 */
final class DownloadLogic {

    private DownloadLogic() {
    }

    static final String STATUS_QUEUED = "queued";
    static final String STATUS_DOWNLOADING = "downloading";
    static final String STATUS_PAUSED = "paused";
    static final String STATUS_COMPLETED = "completed";
    static final String STATUS_FAILED = "failed";
    static final String STATUS_MISSING = "missing";
    static final String STATUS_CANCELLED = "cancelled";

    private static final String[] VIDEO_EXTENSIONS = {
            ".mkv", ".mp4", ".m4v", ".webm", ".avi", ".mov",
            ".ts", ".m2ts", ".mts", ".flv", ".wmv", ".3gp",
    };

    static boolean isActiveStatus(String status) {
        return STATUS_QUEUED.equals(status) || STATUS_DOWNLOADING.equals(status);
    }

    /** Statuses that block re-enqueueing the same URL (duplicate guard). */
    static boolean blocksDuplicate(String status) {
        return isActiveStatus(status)
                || STATUS_PAUSED.equals(status)
                || STATUS_COMPLETED.equals(status);
    }

    /**
     * Safe on-disk filename: no path separators or shell/hostile characters,
     * Persian (and any other Unicode letters) kept, length bounded while
     * preserving a known video extension. Never returns an empty name.
     */
    static String sanitizeFilename(String raw, String fallbackBase) {
        String name = raw == null ? "" : raw.trim();
        // Drop any directory part a hostile/odd filename may carry.
        int slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
        if (slash >= 0) name = name.substring(slash + 1);
        name = name.replaceAll("[\\p{Cntrl}:*?\"<>|]", " ")
                .replaceAll("\\s+", " ")
                .trim();
        while (name.startsWith(".")) name = name.substring(1).trim();
        while (name.endsWith(".")) name = name.substring(0, name.length() - 1).trim();

        String extension = "";
        String lower = name.toLowerCase(Locale.ROOT);
        for (String ext : VIDEO_EXTENSIONS) {
            if (lower.endsWith(ext)) {
                extension = ext;
                name = name.substring(0, name.length() - ext.length()).trim();
                break;
            }
        }
        if (extension.isEmpty()) {
            // Unknown/no extension: the file is a video either way; .mkv is
            // what MX Player and the mime mapper handle best.
            int dot = name.lastIndexOf('.');
            if (dot > 0 && name.length() - dot <= 6) {
                name = name.substring(0, dot).trim();
            }
            extension = ".mkv";
        }
        if (name.isEmpty()) {
            String fallback = fallbackBase == null ? "" : fallbackBase
                    .replaceAll("[\\p{Cntrl}/\\\\:*?\"<>|]", " ")
                    .replaceAll("\\s+", " ")
                    .trim();
            name = fallback.isEmpty() ? "video" : fallback;
        }
        int maxBase = 180 - extension.length();
        if (name.length() > maxBase) name = name.substring(0, maxBase).trim();
        return name + extension;
    }

    /** Subtitle stored next to the video, same base name: "Film.fa.srt". */
    static String subtitleFilenameFor(String videoFilename) {
        String name = videoFilename == null ? "video" : videoFilename;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        return base + ".fa.srt";
    }

    /** 0..100, or -1 when the total size is unknown. */
    static int progressPercent(long downloaded, long total) {
        if (total <= 0) return -1;
        if (downloaded <= 0) return 0;
        long percent = downloaded * 100L / total;
        if (percent > 100) percent = 100;
        return (int) percent;
    }

    static String rangeHeader(long existingBytes) {
        return existingBytes > 0 ? "bytes=" + existingBytes + "-" : null;
    }

    /** Total size from a Content-Range header, or -1 when absent/unknown. */
    static long parseContentRangeTotal(String header) {
        if (header == null) return -1;
        int slash = header.lastIndexOf('/');
        if (slash < 0 || slash == header.length() - 1) return -1;
        String total = header.substring(slash + 1).trim();
        if ("*".equals(total)) return -1;
        try {
            long value = Long.parseLong(total);
            return value > 0 ? value : -1;
        } catch (NumberFormatException ignored) {
            return -1;
        }
    }

    /** First byte offset from a Content-Range header, or -1. */
    static long parseContentRangeStart(String header) {
        if (header == null) return -1;
        String value = header.trim().toLowerCase(Locale.ROOT);
        if (!value.startsWith("bytes ")) return -1;
        value = value.substring("bytes ".length()).trim();
        int dash = value.indexOf('-');
        if (dash <= 0) return -1;
        try {
            return Long.parseLong(value.substring(0, dash).trim());
        } catch (NumberFormatException ignored) {
            return -1;
        }
    }

    enum ResumeAction {
        /** Server honoured Range: append to the partial file. */
        APPEND,
        /** Server sent the whole file (or Range was refused): start over. */
        RESTART,
        /** Partial file already holds every byte. */
        COMPLETE,
        /** Unusable response for a resume attempt. */
        FAIL
    }

    /**
     * What to do with a partial file given the HTTP status of a request that
     * carried {@code Range: bytes=<existing>-} (or no Range when existing=0).
     */
    static ResumeAction resumeAction(long existingBytes, int httpCode,
                                     String contentRange, long knownTotal) {
        if (httpCode == 206) {
            long start = parseContentRangeStart(contentRange);
            // Append only when the server really continues where we stopped.
            return start == existingBytes
                    ? ResumeAction.APPEND : ResumeAction.RESTART;
        }
        if (httpCode == 200) {
            // Range ignored: body is the full file, partial bytes are useless.
            return ResumeAction.RESTART;
        }
        if (httpCode == 416) {
            long total = parseContentRangeTotal(contentRange);
            if (total < 0) total = knownTotal;
            return (total > 0 && existingBytes == total)
                    ? ResumeAction.COMPLETE : ResumeAction.RESTART;
        }
        return ResumeAction.FAIL;
    }

    /** Display/queue rank: active first, then the queue in order. */
    static int queueRank(String status) {
        if (STATUS_DOWNLOADING.equals(status)) return 0;
        if (STATUS_QUEUED.equals(status)) return 1;
        if (STATUS_PAUSED.equals(status)) return 2;
        if (STATUS_FAILED.equals(status) || STATUS_MISSING.equals(status)) return 3;
        return 4;
    }

    /** Next queue order value (end of queue); orders are only relative. */
    static long nextQueueOrder(long[] existingOrders) {
        long max = 0;
        if (existingOrders != null) {
            for (long order : existingOrders) {
                if (order > max) max = order;
            }
        }
        return max + 1;
    }

    /**
     * Queue comparator: rank, then queueOrder for queued items, then newest
     * first for everything else. Returns negative when A comes first.
     */
    static int compareQueue(String statusA, long orderA, long createdA,
                            String statusB, long orderB, long createdB) {
        int rank = Integer.compare(queueRank(statusA), queueRank(statusB));
        if (rank != 0) return rank;
        if (STATUS_QUEUED.equals(statusA) && STATUS_QUEUED.equals(statusB)) {
            int byOrder = Long.compare(orderA, orderB);
            if (byOrder != 0) return byOrder;
        }
        return Long.compare(createdB, createdA);
    }

    /** Bounded, control-free display title. */
    static String sanitizeTitle(String raw) {
        String title = raw == null ? ""
                : raw.replaceAll("[\\p{Cntrl}]", " ").replaceAll("\\s+", " ").trim();
        if (title.length() > 200) title = title.substring(0, 200).trim();
        return title.isEmpty() ? "بدون عنوان" : title;
    }
}
