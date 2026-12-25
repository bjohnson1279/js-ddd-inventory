import { PrismaOutboxRepository } from "./infrastructure/database/PrismaOutboxRepository";
import { OutboxProcessor } from "./infrastructure/outbox/OutboxProcessor";
import { WebhookDeliveryWorker } from "./infrastructure/workers/WebhookDeliveryWorker";
import { InMemoryMessageBroker } from "./infrastructure/messaging/InMemoryMessageBroker";
import { RabbitMQMessageBroker } from "./infrastructure/messaging/RabbitMQMessageBroker";
import { KafkaMessageBroker } from "./infrastructure/messaging/KafkaMessageBroker";
import { Logger } from "./infrastructure/logging/logger";

export type WorkerTask = "outbox" | "webhooks";

export interface ScheduledWorkerEvent {
  tasks?: WorkerTask[];
  detail?: {
    tasks?: WorkerTask[];
  };
}

let cachedOutboxProcessor: OutboxProcessor | null = null;

function getOutboxProcessor(): OutboxProcessor {
  if (!cachedOutboxProcessor) {
    const outboxRepo = new PrismaOutboxRepository();
    const kafkaUrl = process.env.KAFKA_URL;
    const rabbitMqUrl = process.env.RABBITMQ_URL;
    const messageBroker = kafkaUrl
      ? new KafkaMessageBroker(kafkaUrl)
      : rabbitMqUrl
        ? new RabbitMQMessageBroker(rabbitMqUrl)
        : new InMemoryMessageBroker();
    cachedOutboxProcessor = new OutboxProcessor(outboxRepo, messageBroker);
  }
  return cachedOutboxProcessor;
}

export async function runWorkerTick(tasks: WorkerTask[] = ["outbox", "webhooks"]) {
  const startedAt = Date.now();
  const ran: WorkerTask[] = [];

  for (const task of tasks) {
    if (task === "outbox") {
      await getOutboxProcessor().processPending();
      ran.push("outbox");
    } else if (task === "webhooks") {
      await WebhookDeliveryWorker.processPendingDeliveries();
      ran.push("webhooks");
    }
  }

  const durationMs = Date.now() - startedAt;
  Logger.info({
    context: "lambda-worker",
    message: `Completed scheduled worker tick (${ran.join(", ")}) in ${durationMs}ms`,
  });

  return { status: "ok" as const, ran, durationMs };
}

export const handler = async (event: ScheduledWorkerEvent = {}, _context?: unknown) => {
  const requestedTasks = event?.tasks ?? event?.detail?.tasks ?? ["outbox", "webhooks"];
  return runWorkerTick(requestedTasks);
};
