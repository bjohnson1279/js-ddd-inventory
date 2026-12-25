process.env.SERVERLESS = "true";
process.env.DISABLE_WORKERS = "true";
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "test-encryption-key-for-lambda-worker-tests";

import { OutboxProcessor } from "../../src/infrastructure/outbox/OutboxProcessor";
import { WebhookDeliveryWorker } from "../../src/infrastructure/workers/WebhookDeliveryWorker";

describe("AWS Lambda scheduled worker handler (js-ddd-inventory)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("runs both outbox and webhook delivery ticks by default", async () => {
    const outboxSpy = jest
      .spyOn(OutboxProcessor.prototype, "processPending")
      .mockResolvedValue(undefined);
    const webhookSpy = jest
      .spyOn(WebhookDeliveryWorker, "processPendingDeliveries")
      .mockResolvedValue(undefined);

    const { handler } = await import("../../src/lambda-worker");
    const result = await handler({}, {});

    expect(result.status).toBe("ok");
    expect(result.ran).toEqual(["outbox", "webhooks"]);
    expect(outboxSpy).toHaveBeenCalledTimes(1);
    expect(webhookSpy).toHaveBeenCalledTimes(1);
  });

  it("supports running a selective subset of tasks via EventBridge event detail", async () => {
    const outboxSpy = jest
      .spyOn(OutboxProcessor.prototype, "processPending")
      .mockResolvedValue(undefined);
    const webhookSpy = jest
      .spyOn(WebhookDeliveryWorker, "processPendingDeliveries")
      .mockResolvedValue(undefined);

    const { handler } = await import("../../src/lambda-worker");
    const result = await handler({ detail: { tasks: ["webhooks"] } }, {});

    expect(result.status).toBe("ok");
    expect(result.ran).toEqual(["webhooks"]);
    expect(outboxSpy).not.toHaveBeenCalled();
    expect(webhookSpy).toHaveBeenCalledTimes(1);
  });
});
