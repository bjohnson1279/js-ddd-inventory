import { IOutboxRepository } from "../../domain/repositories/IOutboxRepository";
import { DomainEventDispatcher } from "../../domain/events/DomainEventDispatcher";
import { IMessageBroker } from "../../application/ports/IMessageBroker";
import { runWithTrace, generateTraceId } from "../telemetry/traceContext";
import { prisma } from "../database/prisma";
import { Logger } from "../../infrastructure/logging/logger";
import { RedisCacheService } from "../cache/RedisCacheService";
import { normalizeTenantId } from "../database/tenantContext";


export class OutboxProcessor {
  private isProcessing = false;
  private intervalId: NodeJS.Timeout | null = null;

  private readonly maxAttempts: number;

  constructor(
    private readonly outboxRepository: IOutboxRepository,
    private readonly messageBroker?: IMessageBroker,
    maxAttempts: number = 5
  ) {
    this.maxAttempts = maxAttempts;
  }

  public start(intervalMs: number = 5000): void {
    if (this.intervalId) return;
    this.intervalId = setInterval(() => this.processPending(), intervalMs);
  }

  public stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  /** Reads the tenant from an event payload; tenantId may be a string or a { value } value object. */
  static extractTenantId(payload: any): string | undefined {
    const raw = payload?.tenantId;
    const candidate = raw && typeof raw === "object" ? raw.value : raw;
    return normalizeTenantId(candidate);
  }

  public async processPending(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      const pendingEvents = await this.outboxRepository.fetchPending(10, this.maxAttempts); // Batch of 10

      const processedIds: string[] = [];
      const failedUpdates: { id: string, error: string }[] = [];

      for (const record of pendingEvents) {
        try {
          const parsed = JSON.parse(record.payload);
          const traceId = parsed.traceId || generateTraceId();

          await runWithTrace(traceId, async () => {
            const eventInstance = {
              ...parsed,
              occurredOn: new Date(parsed.occurredOn)
            };

            // Dispatch the single event to registered handlers
            await DomainEventDispatcher.dispatch([eventInstance]);

            // Publish to external message broker if configured
            if (this.messageBroker) {
              await this.messageBroker.publish(record.eventName, eventInstance);
            }

            // Tenant-scoped side effects (cache invalidation, webhook fan-out)
            // only run when the event names its tenant. There is no default tenant.
            const eventTenantId = OutboxProcessor.extractTenantId(parsed);
            if (!eventTenantId) {
              Logger.warn({
                context: "OutboxProcessor",
                message: `Outbox event ${record.id} (${record.eventName}) has no tenantId; skipping tenant-scoped cache invalidation and webhook fan-out`,
              });
            } else {
              try {
                RedisCacheService.getInstance().invalidatePattern(`*${eventTenantId}*`);
              } catch (e) {}

              try {
                const subscriptions = await prisma.webhookSubscriptionModel.findMany({
                  where: {
                    tenantId: eventTenantId,
                    isActive: true,
                    eventTypes: {
                      has: record.eventName
                    }
                  }
                });

                if (subscriptions.length > 0) {
                  // ⚡ Bolt: Used createMany to batch insert webhook deliveries in a single query
                  // instead of executing N concurrent create queries via Promise.all
                  await prisma.webhookDeliveryModel.createMany({
                    data: subscriptions.map((sub: any) => ({
                      tenantId: eventTenantId,
                      subscriptionId: sub.id,
                      eventType: record.eventName,
                      payload: record.payload,
                      status: "Pending",
                      attempts: 0,
                      nextAttemptAt: new Date()
                    }))
                  });
                }
              } catch (e) {}
            }

            // Collect successfully processed IDs
            processedIds.push(record.id);
          });
        } catch (error: any) {
          const parsed = JSON.parse(record.payload);
          const traceId = parsed.traceId || "unknown";
          Logger.error({ context: "OutboxProcessor", message: `[Trace: ${traceId}] Error processing outbox event ${record.id}:`, error: error });
          failedUpdates.push({ id: record.id, error: error.message || String(error) });
        }
      }

      // Execute database updates optimally
      const promises = [];
      if (processedIds.length > 0) {
        if (this.outboxRepository.markProcessedMany) {
          promises.push(this.outboxRepository.markProcessedMany(processedIds));
        } else {
          promises.push(...processedIds.map(id => this.outboxRepository.markProcessed(id)));
        }
      }
      promises.push(...failedUpdates.map(f => this.outboxRepository.markFailed(f.id, f.error)));

      await Promise.all(promises);
    } catch (error) {
      Logger.error({ context: "OutboxProcessor", message: "Failed to fetch pending outbox events:", error: error });
    } finally {
      this.isProcessing = false;
    }
  }
}
