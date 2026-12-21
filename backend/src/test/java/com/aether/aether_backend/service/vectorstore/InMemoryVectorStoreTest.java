package com.aether.aether_backend.service.vectorstore;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;

import org.junit.jupiter.api.Test;

class InMemoryVectorStoreTest {

    private final InMemoryVectorStore store = new InMemoryVectorStore();

    @Test
    void search_returnsNearestNeighboursLimitedByTopK() {
        store.upsert(1L, 0L, unitVector(0, 1.0f));
        store.upsert(2L, 0L, unitVector(1, 1.0f));
        store.upsert(3L, 0L, unitVector(2, 1.0f));

        List<ScoredAtom> hits = store.search(unitVector(1, 1.0f), 2);

        assertThat(hits).hasSize(2);
        assertThat(hits.get(0).atomId()).isEqualTo(2L);
        assertThat(hits.get(0).score()).isGreaterThan(0.99);
        assertThat(hits.get(1).atomId()).isIn(1L, 3L);
    }

    @Test
    void size_tracksUpsertedVectors() {
        assertThat(store.size()).isZero();
        store.upsert(1L, 0L, unitVector(0, 1.0f));
        store.upsert(1L, 0L, unitVector(0, 1.0f));
        assertThat(store.size()).isEqualTo(1);
    }

    @Test
    void clear_removesAllVectors() {
        store.upsert(1L, 0L, unitVector(0, 1.0f));
        store.upsert(2L, 0L, unitVector(1, 1.0f));

        store.clear();

        assertThat(store.size()).isZero();
        assertThat(store.search(unitVector(0, 1.0f), 5)).isEmpty();
    }

    @Test
    void rejectsMalformedAndMixedDimensionsWithoutReplacingAGoodPoint() {
        store.upsert(1L, 0L, new float[]{1, 0});
        for (float[] bad : List.of(new float[0], new float[2], new float[]{0, Float.NaN},
                new float[]{1, Float.POSITIVE_INFINITY}, new float[]{1, 0, 0})) {
            assertThatThrownBy(() -> store.upsert(1L, 0L, bad)).isInstanceOf(IllegalStateException.class);
            assertThatThrownBy(() -> store.search(bad, 1)).isInstanceOf(IllegalStateException.class);
        }
        assertThat(store.search(new float[]{1, 0}, 1).get(0).score()).isEqualTo(1.0);
        store.clear();
        store.upsert(2L, 0L, new float[]{1, 0, 0});
        assertThat(store.size()).isOne();
    }

    @Test
    void handlesExtremeFiniteFloatsAndOwnsTheIndexedValues() {
        float[] vector = {Float.MAX_VALUE, 0};
        store.upsert(1L, 0L, vector);
        vector[0] = 0;
        store.upsert(2L, 0L, new float[]{0, Float.MIN_VALUE});
        var hits = store.search(new float[]{Float.MAX_VALUE, 0}, 2);
        assertThat(hits).extracting(ScoredAtom::atomId).containsExactly(1L, 2L);
        assertThat(hits).extracting(ScoredAtom::score).containsExactly(1.0, 0.0);
        assertThat(store.search(new float[]{0, Float.MIN_VALUE}, 1).get(0).score()).isEqualTo(1.0);
    }

    private float[] unitVector(int index, float value) {
        float[] vector = new float[4];
        vector[index] = value;
        return vector;
    }

    @Test
    void scoresKeepTheRevisionWithWhichTheyWereComputed() {
        store.upsert(7L, 8L, new float[]{1, 0});
        var earlier = store.search(new float[]{1, 0}, 1).getFirst();
        store.upsert(7L, 9L, new float[]{0, 1});
        var later = store.search(new float[]{1, 0}, 1).getFirst();
        assertThat(earlier).isEqualTo(new ScoredAtom(7L, 1.0, 8L));
        assertThat(later).isEqualTo(new ScoredAtom(7L, 0.0, 9L));
        assertThatThrownBy(() -> store.upsert(7L, -1L, new float[]{1, 0}))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
