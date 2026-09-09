package com.aether.aether_backend.controller;

import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.test.web.servlet.MockMvc;

import com.aether.aether_backend.dto.IndexStatus;
import com.aether.aether_backend.service.VectorIndexAdminService;

@WebMvcTest(AdminController.class)
class AdminControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private VectorIndexAdminService service;

    @Test
    void status_returnsIndexStatus() throws Exception {
        when(service.status()).thenReturn(new IndexStatus("memory", 5L, 64, 5L));

        mockMvc.perform(get("/api/v1/admin/index/status"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.provider").value("memory"))
                .andExpect(jsonPath("$.data.size").value(5))
                .andExpect(jsonPath("$.data.dimensions").value(64));
    }

    @Test
    void rebuild_returnsUpdatedIndexStatus() throws Exception {
        when(service.rebuild()).thenReturn(new IndexStatus("memory", 12L, 64, 12L));

        mockMvc.perform(post("/api/v1/admin/index/rebuild"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.indexed").value(12));
    }
}
