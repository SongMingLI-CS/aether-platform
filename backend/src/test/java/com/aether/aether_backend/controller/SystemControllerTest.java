package com.aether.aether_backend.controller;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.test.web.servlet.MockMvc;

import com.aether.aether_backend.repository.OutboxEventRepository;

/**
 * Contract test for the system endpoint: every response must follow the
 * unified Result envelope.
 */
@WebMvcTest(SystemController.class)
class SystemControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private OutboxEventRepository outboxRepository;

    @Test
    void ping_returnsUnifiedEnvelope() throws Exception {
        mockMvc.perform(get("/api/ping"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.message").value("OK"))
                .andExpect(jsonPath("$.data.status").value("Aether Core-Zero Online"))
                .andExpect(jsonPath("$.data.version").exists())
                .andExpect(jsonPath("$.data.outbox.pending").isNumber())
                .andExpect(jsonPath("$.timestamp").exists());
    }

    @Test
    void unknownPath_isHandledByGlobalExceptionHandler() throws Exception {
        mockMvc.perform(get("/api/does-not-exist"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value(40400));
    }
}
