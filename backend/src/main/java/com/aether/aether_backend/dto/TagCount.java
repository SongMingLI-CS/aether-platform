package com.aether.aether_backend.dto;

/**
 * A tag aggregated across atoms: name plus how many non-deleted atoms carry it.
 */
public record TagCount(String name, long count) {
}
