package com.aether.aether_backend.service.vectorstore;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class QdrantVectorStoreTest {

    private static final String BASE = "http://localhost:6333";
    private static final String COLLECTION = "aether_atoms";

    @Test
    void removalRequiresAConfirmedWriteAndDoesNotHideAnOutage() {
        for (String status : List.of("completed", "acknowledged", "unavailable")) {
            var builder = RestClient.builder();
            var server = MockRestServiceServer.bindTo(builder).build();
            server.expect(requestTo(BASE + "/collections/" + COLLECTION + "/points/delete?wait=true"))
                    .andExpect(method(HttpMethod.POST))
                    .andRespond(status.equals("unavailable") ? withStatus(HttpStatus.SERVICE_UNAVAILABLE)
                            : withSuccess("{\"result\":{\"status\":\"" + status + "\"}}", MediaType.APPLICATION_JSON));
            var store = new QdrantVectorStore(builder, BASE, COLLECTION);
            if (status.equals("completed")) {
                store.remove(42L);
            } else {
                org.assertj.core.api.Assertions.assertThatThrownBy(() -> store.remove(42L))
                        .isInstanceOf(IllegalStateException.class);
            }
            server.verify();
        }
    }

    @Test
    void invalidVectorsCannotCreateCollectionsOrTriggerAnyHttpCall() {
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        var store = new QdrantVectorStore(builder, BASE, COLLECTION);
        for (float[] bad : List.of(new float[0], new float[2], new float[]{Float.NaN, 1},
                new float[]{1, Float.POSITIVE_INFINITY})) {
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> store.upsert(1L, 0L, bad))
                    .isInstanceOf(IllegalStateException.class);
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> store.search(bad, 1))
                    .isInstanceOf(IllegalStateException.class);
        }
        server.verify();
    }

    @Test
    void existingCollectionIsSearchableOnRestartWithoutAnyWrite() {
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo(BASE + "/collections/" + COLLECTION)).andExpect(method(HttpMethod.GET))
                .andRespond(withSuccess("""
                        {"result":{"points_count":4,"config":{"params":{"vectors":{"size":2,"distance":"Cosine"}}}}}
                        """, MediaType.APPLICATION_JSON));
        server.expect(requestTo(BASE + "/collections/" + COLLECTION + "/points/search"))
                .andExpect(method(HttpMethod.POST))
                .andRespond(withSuccess("{\"result\":[{\"id\":17,\"score\":0.8}]}", MediaType.APPLICATION_JSON));
        var store = new QdrantVectorStore(builder, BASE, COLLECTION);
        assertThat(store.size()).isEqualTo(4);
        assertThat(store.search(new float[]{1, 0}, 2)).extracting(ScoredAtom::atomId).containsExactly(17L);
        server.verify();
    }

    @Test
    void existingCollectionRejectsIncompatibleDimensionsWithoutRecreatingIt() {
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo(BASE + "/collections/" + COLLECTION)).andExpect(method(HttpMethod.GET))
                .andRespond(withSuccess("""
                        {"result":{"points_count":4,"config":{"params":{"vectors":{"size":3,"distance":"Cosine"}}}}}
                        """, MediaType.APPLICATION_JSON));
        var store = new QdrantVectorStore(builder, BASE, COLLECTION);
        assertThat(store.size()).isEqualTo(4);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> store.upsert(7L, 0L, new float[]{1, 0}))
                .isInstanceOf(IllegalStateException.class);
        server.verify();
    }

    @Test
    void wrongMetricOrServiceFailureIsNotAnEmptyCollection() {
        for (boolean offline : List.of(false, true)) {
            var builder = RestClient.builder();
            var server = MockRestServiceServer.bindTo(builder).build();
            server.expect(requestTo(BASE + "/collections/" + COLLECTION)).andExpect(method(HttpMethod.GET))
                    .andRespond(offline ? withStatus(HttpStatus.SERVICE_UNAVAILABLE) : withSuccess("""
                            {"result":{"points_count":4,"config":{"params":{"vectors":{"size":2,"distance":"Dot"}}}}}
                            """, MediaType.APPLICATION_JSON));
            var store = new QdrantVectorStore(builder, BASE, COLLECTION);
            org.assertj.core.api.Assertions.assertThatThrownBy(store::size).isInstanceOf(IllegalStateException.class);
            server.verify();
        }
    }

    @Test
    void upsertThenSearch_returnsNearestHits() {
        RestClient.Builder builder = RestClient.builder();
        MockRestServiceServer server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo(BASE + "/collections/" + COLLECTION))
                .andExpect(method(HttpMethod.GET)).andRespond(withStatus(HttpStatus.NOT_FOUND));
        server.expect(requestTo(BASE + "/collections/" + COLLECTION))
                .andExpect(method(HttpMethod.PUT))
                .andRespond(withSuccess());
        server.expect(requestTo(BASE + "/collections/" + COLLECTION + "/points?wait=true"))
                .andExpect(method(HttpMethod.PUT))
                .andRespond(withSuccess("{\"result\":{\"status\":\"completed\"},\"status\":\"ok\"}",
                        MediaType.APPLICATION_JSON));
        server.expect(requestTo(BASE + "/collections/" + COLLECTION + "/points/search"))
                .andExpect(method(HttpMethod.POST))
                .andRespond(withSuccess("{\"result\":[{\"id\":2,\"score\":0.92},{\"id\":3,\"score\":0.41}]}",
                        MediaType.APPLICATION_JSON));

        QdrantVectorStore store = new QdrantVectorStore(builder, BASE, COLLECTION);
        store.upsert(1L, 0L, new float[]{1.0f, 0.0f});

        List<ScoredAtom> hits = store.search(new float[]{1.0f, 0.0f}, 5);

        assertThat(hits).hasSize(2);
        assertThat(hits.get(0).atomId()).isEqualTo(2L);
        assertThat(hits.get(0).score()).isGreaterThan(0.9);
        server.verify();
    }

    @Test
    void search_withoutUpsert_returnsEmpty() {
        RestClient.Builder builder = RestClient.builder();
        MockRestServiceServer server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo(BASE + "/collections/" + COLLECTION))
                .andExpect(method(HttpMethod.GET)).andRespond(withStatus(HttpStatus.NOT_FOUND));

        QdrantVectorStore store = new QdrantVectorStore(builder, BASE, COLLECTION);

        assertThat(store.search(new float[]{1.0f}, 5)).isEmpty();
        server.verify();
    }

    @Test
    void size_missingCollection_returnsZero() {
        RestClient.Builder builder = RestClient.builder();
        MockRestServiceServer server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo(BASE + "/collections/" + COLLECTION))
                .andRespond(withStatus(HttpStatus.NOT_FOUND));

        QdrantVectorStore store = new QdrantVectorStore(builder, BASE, COLLECTION);

        assertThat(store.size()).isZero();
        server.verify();
    }

    @Test
    void successfulHttpStatusAloneDoesNotConfirmAnUpsert() {
        for (String response : List.of("{}", "{\"result\":{\"status\":\"acknowledged\"}}",
                "{\"result\":{\"status\":\"completed\"},\"status\":\"error\"}")) {
            var builder = RestClient.builder();
            var server = MockRestServiceServer.bindTo(builder).build();
            server.expect(requestTo(BASE + "/collections/" + COLLECTION)).andRespond(withSuccess("""
                    {"result":{"points_count":1,"config":{"params":{"vectors":{"size":2,"distance":"Cosine"}}}}}
                    """, MediaType.APPLICATION_JSON));
            server.expect(requestTo(BASE + "/collections/" + COLLECTION + "/points?wait=true"))
                    .andRespond(withSuccess(response, MediaType.APPLICATION_JSON));
            var store = new QdrantVectorStore(builder, BASE, COLLECTION);
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> store.upsert(9L, 0L, new float[]{1, 0}))
                    .isInstanceOf(IllegalStateException.class);
            server.verify();
        }
    }

    @Test
    void removeOnlyTreatsTheMissingCollectionAsEmptyAfterMetadataConfirmsIt() {
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo(BASE + "/collections/" + COLLECTION + "/points/delete?wait=true"))
                .andRespond(withStatus(HttpStatus.NOT_FOUND));
        server.expect(requestTo(BASE + "/collections/" + COLLECTION))
                .andRespond(withStatus(HttpStatus.NOT_FOUND));
        var store = new QdrantVectorStore(builder, BASE, COLLECTION);
        store.remove(17L);
        server.verify();
    }

    @Test
    void aMissingDeletionRouteIsNotAPointDeletion() {
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        server.expect(requestTo(BASE + "/collections/" + COLLECTION + "/points/delete?wait=true"))
                .andRespond(withStatus(HttpStatus.NOT_FOUND));
        server.expect(requestTo(BASE + "/collections/" + COLLECTION))
                .andRespond(withSuccess("""
                        {"result":{"points_count":2,"config":{"params":{"vectors":{"size":2,"distance":"Cosine"}}}}}
                        """, MediaType.APPLICATION_JSON));
        var store = new QdrantVectorStore(builder, BASE, COLLECTION);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> store.remove(17L))
                .isInstanceOf(IllegalStateException.class);
        server.verify();
    }

    @Test
    void revisionTravelsWithThePointAndOldOrInvalidMetadataIsNeverRevisionZero() {
        var builder = RestClient.builder();
        var server = MockRestServiceServer.bindTo(builder).build();
        String url = BASE + "/collections/" + COLLECTION;
        server.expect(requestTo(url)).andRespond(withStatus(HttpStatus.NOT_FOUND));
        server.expect(requestTo(url)).andRespond(withSuccess());
        server.expect(requestTo(url + "/points?wait=true"))
                .andExpect(org.springframework.test.web.client.match.MockRestRequestMatchers
                        .jsonPath("$.points[0].payload.text_revision").value(9))
                .andRespond(withSuccess("{\"result\":{\"status\":\"completed\"}}", MediaType.APPLICATION_JSON));
        server.expect(requestTo(url + "/points/search"))
                .andExpect(org.springframework.test.web.client.match.MockRestRequestMatchers
                        .jsonPath("$.with_payload[0]").value("text_revision"))
                .andRespond(withSuccess("""
                        {"result":[{"id":2,"score":0.92,"payload":{"text_revision":9}},
                                   {"id":3,"score":0.4,"payload":{}}]}
                        """, MediaType.APPLICATION_JSON));
        for (String bad : List.of("-1", "1.5", "\"1\"", "9223372036854775808", "null")) {
            server.expect(requestTo(url + "/points/search")).andRespond(withSuccess(
                    "{\"result\":[{\"id\":2,\"score\":0.92,\"payload\":{\"text_revision\":" + bad + "}}]}",
                    MediaType.APPLICATION_JSON));
        }
        var store = new QdrantVectorStore(builder, BASE, COLLECTION);
        store.upsert(2L, 9L, new float[]{1, 0});
        var hits = store.search(new float[]{1, 0}, 5);
        assertThat(hits.getFirst().matches(9L)).isTrue();
        assertThat(hits.getLast().matches(0L)).isFalse();
        for (int i = 0; i < 5; i++) {
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> store.search(new float[]{1, 0}, 5))
                    .isInstanceOf(IllegalStateException.class);
        }
        server.verify();
    }
}
