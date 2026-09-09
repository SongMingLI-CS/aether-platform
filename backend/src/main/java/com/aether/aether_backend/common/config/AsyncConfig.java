package com.aether.aether_backend.common.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.scheduling.annotation.EnableScheduling;

/**
 * Enables @Async and @Scheduled. The outbox poller (OutboxSchedulingConfig)
 * drives connection discovery off the HTTP request thread; @Async remains
 * available for future fire-and-forget work.
 */
@Configuration
@EnableAsync
@EnableScheduling
public class AsyncConfig {
}
