package com.aether.aether_backend.dto;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;

/**
 * Atom view exposed to API consumers (never the entity itself).
 */
public record AtomResponse(Long id, String title, String contentText, ContentType contentType,
                           Instant createdAt, Instant updatedAt, Long version, List<String> tags) {

    public static AtomResponse from(KnowledgeAtom atom) {
        return new AtomResponse(atom.getId(), atom.getTitle(), atom.getContentText(),
                atom.getContentType(), atom.getCreatedAt(), atom.getUpdatedAt(), atom.getVersion(),
                new ArrayList<>(atom.getTags()));
    }
}
