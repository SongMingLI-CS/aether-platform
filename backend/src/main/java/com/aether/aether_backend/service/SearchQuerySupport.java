package com.aether.aether_backend.service;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * Builds the MySQL ngram boolean-mode query string from a raw user keyword and
 * decides whether fulltext search is applicable at all.
 *
 * <p>Rules: split on whitespace; every token must be free of boolean-mode
 * reserved characters and at least two characters long (ngram_token_size=2),
 * otherwise fulltext is skipped and the LIKE fallback is used. Tokens are
 * required ({@code +}) but deliberately NOT lower-cased - case folding is done
 * by the column collation in MySQL.
 */
public final class SearchQuerySupport {

    private static final Pattern RESERVED = Pattern.compile("[+\\-<>()~*\"@]");

    private SearchQuerySupport() {
    }

    public static boolean isFulltextEligible(String raw) {
        if (raw == null || raw.isBlank()) {
            return false;
        }
        return Arrays.stream(raw.trim().split("\\s+")).anyMatch(t -> t.length() >= 2);
    }

    public static Optional<String> buildBooleanKeyword(String raw) {
        if (!isFulltextEligible(raw)) {
            return Optional.empty();
        }
        List<String> safe = new ArrayList<>();
        for (String token : raw.trim().split("\\s+")) {
            if (token.length() < 2 || RESERVED.matcher(token).find()) {
                return Optional.empty();
            }
            safe.add("+" + token);
        }
        return Optional.of(String.join(" ", safe));
    }
}
