package com.aether.aether_backend.common.config;

import java.util.Arrays;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * CORS for the desktop/file:// and local-dev origins (V1.0, G8).
 *
 * <p>Default {@code *} is acceptable for the local-first, unauthenticated tool;
 * narrow it with {@code AETHER_CORS_ALLOWED_ORIGINS} before exposing publicly
 * (origins may include the literal {@code null} for file:// pages).
 */
@Configuration
public class WebConfig implements WebMvcConfigurer {

    @Value("${aether.cors.allowed-origins:*}")
    private String allowedOrigins;

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/api/**")
                .allowedOriginPatterns(split(allowedOrigins))
                .allowedMethods("GET", "POST", "PATCH", "DELETE", "OPTIONS")
                .allowedHeaders("*")
                .maxAge(3600);
    }

    private String[] split(String origins) {
        return Arrays.stream(origins.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toArray(String[]::new);
    }
}
