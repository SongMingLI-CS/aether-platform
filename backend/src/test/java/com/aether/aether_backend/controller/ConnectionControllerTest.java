package com.aether.aether_backend.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.function.Supplier;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.aether.aether_backend.domain.ConnectionOrigin;
import com.aether.aether_backend.domain.ConnectionStatus;
import com.aether.aether_backend.dto.ConnectionResponse;
import com.aether.aether_backend.service.ConnectionStreamService;
import com.aether.aether_backend.service.KnowledgeConnectionService;

@WebMvcTest(ConnectionController.class)
class ConnectionControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private KnowledgeConnectionService service;

    @MockBean
    private ConnectionStreamService streamService;

    @MockBean
    private com.aether.aether_backend.service.OperationService operations;

    @BeforeEach
    void allowOriginalLibrary() {
        when(operations.legacyWrite(any())).thenAnswer(invocation -> invocation.<Supplier<?>>getArgument(0).get());
    }

    @Test
    void list_returnsPageInsideEnvelope() throws Exception {
        ConnectionResponse connection = new ConnectionResponse(
                1L, 1L, "note a", 2L, "note b", 0.92,
                ConnectionStatus.PENDING, ConnectionOrigin.AUTO, "similar", java.time.Instant.parse("2026-01-01T00:00:00Z"));
        when(service.list(eq(0), eq(20), eq(null), eq(null)))
                .thenReturn(new PageResult<>(1, 1, 0, 20, List.of(connection)));

        mockMvc.perform(get("/api/v1/connections"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalElements").value(1))
                .andExpect(jsonPath("$.data.content[0].similarity").value(0.92))
                .andExpect(jsonPath("$.data.content[0].status").value("PENDING"));
    }

    @Test
    void listForAtom_returnsAtomConnections() throws Exception {
        when(service.listForAtom(eq(7L), eq(0), eq(20)))
                .thenReturn(new PageResult<>(0, 0, 0, 20, List.of()));

        mockMvc.perform(get("/api/v1/atoms/7/connections"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0));
    }

    @Test
    void updateStatus_patchesConnection() throws Exception {
        ConnectionResponse response = new ConnectionResponse(
                1L, 1L, "note a", 2L, "note b", 0.92,
                ConnectionStatus.CONFIRMED, ConnectionOrigin.AUTO, "similar", java.time.Instant.parse("2026-01-01T00:00:00Z"));
        when(service.updateStatus(eq(1L), eq(ConnectionStatus.CONFIRMED))).thenReturn(response);

        mockMvc.perform(patch("/api/v1/connections/1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"CONFIRMED\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.status").value("CONFIRMED"));
    }

    @Test
    void updateStatus_missingStatus_returns400() throws Exception {
        mockMvc.perform(patch("/api/v1/connections/1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(40000));
    }

    @Test
    void createManual_createsConfirmedConnection() throws Exception {
        ConnectionResponse response = new ConnectionResponse(
                1L, 1L, "note a", 2L, "note b", 1.0,
                ConnectionStatus.CONFIRMED, ConnectionOrigin.MANUAL, "手动建立连接",
                java.time.Instant.parse("2026-01-01T00:00:00Z"));
        when(service.createManual(eq(1L), eq(2L))).thenReturn(response);

        mockMvc.perform(post("/api/v1/connections")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sourceAtomId\":1,\"targetAtomId\":2}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.status").value("CONFIRMED"))
                .andExpect(jsonPath("$.data.origin").value("MANUAL"))
                .andExpect(jsonPath("$.data.similarity").value(1.0));
    }

    @Test
    void createManual_missingIds_returns400() throws Exception {
        mockMvc.perform(post("/api/v1/connections")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(40000));
    }

    @Test
    void createManual_atomNotFound_returns404() throws Exception {
        when(service.createManual(eq(99L), eq(100L)))
                .thenThrow(new BusinessException(ErrorCode.RESOURCE_NOT_FOUND, "知识原子不存在"));

        mockMvc.perform(post("/api/v1/connections")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sourceAtomId\":99,\"targetAtomId\":100}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value(40400));
    }
}
