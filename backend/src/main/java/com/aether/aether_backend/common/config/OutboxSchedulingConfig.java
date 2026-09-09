package com.aether.aether_backend.common.config;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.Scheduled;

import com.aether.aether_backend.service.OutboxRelay;

/**
 * Polls the outbox on a fixed delay. The whole poller bean is dropped when
 * {@code aether.outbox.enabled=false} (used by tests to stay deterministic);
 * {@link OutboxRelay#processPending()} remains directly invocable.
 */
@Configuration
@ConditionalOnProperty(name = "aether.outbox.enabled", havingValue = "true", matchIfMissing = true)
public class OutboxSchedulingConfig {

    @Bean
    public ScheduledOutboxPoller scheduledOutboxPoller(OutboxRelay relay) {
        return new ScheduledOutboxPoller(relay);
    }

    static class ScheduledOutboxPoller {
        private final OutboxRelay relay;

        ScheduledOutboxPoller(OutboxRelay relay) {
            this.relay = relay;
        }

        @Scheduled(fixedDelayString = "${aether.outbox.poll-ms:1000}")
        public void poll() {
            relay.processPending();
        }
    }
}
