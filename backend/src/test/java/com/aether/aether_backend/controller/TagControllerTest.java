package com.aether.aether_backend.controller;

import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.test.web.servlet.MockMvc;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.dto.TagCount;
import com.aether.aether_backend.service.KnowledgeAtomService;

@WebMvcTest(TagController.class)
class TagControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private KnowledgeAtomService service;

    @Test
    void list_returnsTagCounts() throws Exception {
        when(service.listTags(0, 100))
                .thenReturn(new PageResult<>(2, 1, 0, 100,
                        List.of(new TagCount("后端", 3L), new TagCount("Java", 1L))));

        mockMvc.perform(get("/api/v1/tags"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.totalElements").value(2))
                .andExpect(jsonPath("$.data.content[0].name").value("后端"))
                .andExpect(jsonPath("$.data.content[0].count").value(3));
    }
}
