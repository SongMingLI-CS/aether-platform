package com.aether.aether_backend.common.web;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.atomic.AtomicBoolean;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;

/**
 * Unit tests for the opt-in admin shared-secret guard. No Spring context / DB:
 * the filter is constructed directly so every branch is deterministic.
 */
class AdminTokenFilterTest {

    // Mirrors the Spring Boot ObjectMapper (JavaTimeModule registered) so the
    // Result.timestamp (Instant) envelope serializes exactly as in production.
    private final ObjectMapper objectMapper = new ObjectMapper().registerModule(new JavaTimeModule());

    private MockHttpServletResponse run(AdminTokenFilter filter, String uri, String token) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", uri);
        if (token != null) {
            request.addHeader(AdminTokenFilter.HEADER, token);
        }
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, (req, res) -> { /* chain reached */ });
        return response;
    }

    @Test
    void whenTokenUnset_adminCallsPassThroughUnchanged() throws Exception {
        AdminTokenFilter filter = new AdminTokenFilter(objectMapper, "");

        MockHttpServletResponse response = run(filter, "/api/v1/admin/index/rebuild", null);

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(response.getContentAsString()).isEmpty();
    }

    @Test
    void whenTokenSet_matchingHeaderIsAccepted() throws Exception {
        AdminTokenFilter filter = new AdminTokenFilter(objectMapper, "s3cret");

        MockHttpServletResponse response = run(filter, "/api/v1/admin/index/status", "s3cret");

        assertThat(response.getStatus()).isEqualTo(200);
    }

    @Test
    void whenTokenSet_missingHeaderIsRejectedWithUnifiedEnvelope() throws Exception {
        AdminTokenFilter filter = new AdminTokenFilter(objectMapper, "s3cret");

        MockHttpServletResponse response = run(filter, "/api/v1/admin/index/status", null);

        assertThat(response.getStatus()).isEqualTo(401);
        JsonNode body = objectMapper.readTree(response.getContentAsString());
        assertThat(body.get("code").asInt()).isEqualTo(40100);
        assertThat(body.get("message").asText()).isEqualTo("未授权");
    }

    @Test
    void whenTokenSet_wrongHeaderIsRejected() throws Exception {
        AdminTokenFilter filter = new AdminTokenFilter(objectMapper, "s3cret");

        MockHttpServletResponse response = run(filter, "/api/v1/admin/index/status", "nope");

        assertThat(response.getStatus()).isEqualTo(401);
    }

    @Test
    void nonAdminPathsAreNeverGuarded() throws Exception {
        AdminTokenFilter filter = new AdminTokenFilter(objectMapper, "s3cret");
        AtomicBoolean reached = new AtomicBoolean(false);

        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/v1/atoms");
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, (req, res) -> reached.set(true));

        assertThat(reached).isTrue();
        assertThat(response.getStatus()).isEqualTo(200);
    }

    @Test
    void corsPreflightIsAllowedThrough() throws Exception {
        AdminTokenFilter filter = new AdminTokenFilter(objectMapper, "s3cret");
        AtomicBoolean reached = new AtomicBoolean(false);

        // Browsers never send the custom token header on the preflight request,
        // so OPTIONS must pass or the admin API would be unusable cross-origin.
        MockHttpServletRequest request =
                new MockHttpServletRequest("OPTIONS", "/api/v1/admin/index/rebuild");
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, (req, res) -> reached.set(true));

        assertThat(reached).isTrue();
    }
}
