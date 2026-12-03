package cn.airport.ingest;

import org.springframework.amqp.core.Queue;
import org.springframework.amqp.core.QueueBuilder;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class IngestApplication {
    public static final String FLIGHT_QUEUE = "airport.flight.v1";

    @Bean
    Queue flightQueue() {
        return QueueBuilder.durable(FLIGHT_QUEUE).quorum().build();
    }

    public static void main(String[] args) {
        SpringApplication.run(IngestApplication.class, args);
    }
}
