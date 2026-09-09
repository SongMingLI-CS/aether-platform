package com.aether.aether_backend.controller;

import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.common.config.WebConfig;
import com.aether.aether_backend.dto.AtomResponse;
import com.aether.aether_backend.service.AtomTransferService;
import com.aether.aether_backend.service.KnowledgeAtomService;

/**
 * Verifies the V1.0 CORS fix (G8): desktop/file:// and dev origins may call
 * /api/** cross-origin. A @WebMvcTest slice - no database needed.
 */
@WebMvcTest(AtomController.class)
@Import(WebConfig.class)
class CorsIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private KnowledgeAtomService service;

    @MockBean
    private AtomTransferService transferService;

    @Test
    void get_fromDevOrigin_isAllowedWithHeader() throws Exception {
        mockMvc.perform(get("/api/v1/atoms")
                        .header(HttpHeaders.ORIGIN, "http://localhost:5173"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, "http://localhost:5173"));
    }

    @Test
    void preflight_isAllowed() throws Exception {
        mockMvc.perform(options("/api/v1/atoms")
                        .header(HttpHeaders.ORIGIN, "http://localhost:5173")
                        .header(HttpHeaders.ACCESS_CONTROL_REQUEST_METHOD, "GET"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, "http://localhost:5173"));
    }

    @Test
    void list_withoutOrigin_stillWorks() throws Exception {
        when(service.list(0, 20, null, null, null))
                .thenReturn(new PageResult<>(0, 0, 0, 20, List.of(AtomResponse.from(
                        new com.aether.aether_backend.domain.KnowledgeAtom.Builder("x",
                                com.aether.aether_backend.domain.ContentType.TEXT).build()))));

        mockMvc.perform(get("/api/v1/atoms"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0));
    }

    private static org.springframework.test.web.servlet.result.JsonPathResultMatchers jsonPath(String path) {
        return org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(path);
    }
}
