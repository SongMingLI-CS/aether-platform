package com.aether.aether_backend.common.web;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import com.aether.aether_backend.common.api.Result;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * Optional shared-secret guard for the maintenance endpoints under
 * {@code /api/v1/admin/**}.
 *
 * <p>Aether is a local-first tool, so this filter is <strong>opt-in and
 * backward compatible</strong>: when {@code AETHER_ADMIN_TOKEN} is unset (the
 * default) every request passes through unchanged. Once the token is configured,
 * admin calls must present it in the {@code X-Aether-Token} header, which is the
 * server-side check required before the maintenance API can be exposed beyond
 * localhost. Comparison is constant-time to avoid leaking the token by timing.
 */
@Component
public class AdminTokenFilter extends OncePerRequestFilter {

    public static final String HEADER = "X-Aether-Token";
    static final String ADMIN_PATH_PREFIX = "/api/v1/admin";

    private final ObjectMapper objectMapper;
    private final String adminToken;

    public AdminTokenFilter(ObjectMapper objectMapper,
                            @Value("${aether.admin.token:}") String adminToken) {
        this.objectMapper = objectMapper;
        this.adminToken = adminToken;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                    FilterChain filterChain) throws ServletException, IOException {
        // CORS preflight never carries the custom header (browsers strip it), so
        // let OPTIONS through and guard the real request instead.
        if (!enabled()
                || "OPTIONS".equalsIgnoreCase(request.getMethod())
                || !request.getRequestURI().startsWith(ADMIN_PATH_PREFIX)) {
            filterChain.doFilter(request, response);
            return;
        }
        String provided = request.getHeader(HEADER);
        if (provided != null && constantTimeEquals(adminToken, provided)) {
            filterChain.doFilter(request, response);
            return;
        }
        response.setStatus(ErrorCode.UNAUTHORIZED.getHttpStatus());
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.getWriter().write(objectMapper.writeValueAsString(
                Result.fail(ErrorCode.UNAUTHORIZED.getCode(), ErrorCode.UNAUTHORIZED.getDefaultMessage())));
    }

    private boolean enabled() {
        return adminToken != null && !adminToken.isBlank();
    }

    private boolean constantTimeEquals(String expected, String actual) {
        return MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8), actual.getBytes(StandardCharsets.UTF_8));
    }
}