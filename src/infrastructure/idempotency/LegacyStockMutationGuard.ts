import crypto from "crypto";
import {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
} from "../canonical/CanonicalStockMutationHandler";
import {
  InvalidIdempotencyKeyError,
  normalizeIdempotencyKey,
} from "../canonical/CanonicalCatalogStockRepository";

/**
 * Idempotency for the legacy (non-canonical, Prisma) stock mutations.
 *
 * The legacy use cases write through several repositories without one transaction, so the
 * guard cannot record the outcome atomically with the stock change. Instead it claims the key
 * first (a PENDING row, unique per tenant and key), runs the mutation, then stores the
 * response. A same-key retry replays the stored response; a retry that arrives while the first
 * attempt is still running gets a 409, which a client retries later. A failed attempt releases
 * the key. If the process dies mid-mutation the key stays PENDING and keeps answering 409, so a
 * possibly-applied mutation is never applied a second time.
 *
 * The key is optional on legacy routes: without one the route behaves exactly as before.
 */

export type MutationResponse = { status: number; body: any };
export type GuardedResponse = MutationResponse & { replayed: boolean };

/** The Prisma delegate the guard needs (prisma.stockMutationKeyModel). */
export interface StockMutationKeyStore {
  create(args: any): Promise<any>;
  findUnique(args: any): Promise<any>;
  update(args: any): Promise<any>;
  delete(args: any): Promise<any>;
}

export class IdempotencyConflictError extends Error {
  constructor(readonly status: 409 | 422, message: string) {
    super(message);
    this.name = "IdempotencyConflictError";
  }
}

const PENDING = "PENDING";
const COMPLETED = "COMPLETED";

/** Stable sha256 of the request fields that define "the same mutation". */
export function mutationFingerprint(fields: Record<string, unknown>): string {
  const ordered = Object.keys(fields)
    .sort()
    .map((k) => [k, fields[k] === undefined ? null : fields[k]]);
  return crypto.createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

/**
 * Reads the key from the Idempotency-Key header or body mutationId. Returns null when neither
 * is sent; throws InvalidIdempotencyKeyError when they disagree or the key is malformed.
 */
export function legacyIdempotencyKey(headers: Record<string, unknown> | undefined, body: any): string | null {
  const rawHeader = headers?.[IDEMPOTENCY_KEY_HEADER];
  const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const fromBody = body?.mutationId;
  if ((header === undefined || header === null) && (fromBody === undefined || fromBody === null)) {
    return null;
  }
  const headerKey = header === undefined || header === null ? null : normalizeIdempotencyKey(header);
  const bodyKey = fromBody === undefined || fromBody === null ? null : normalizeIdempotencyKey(fromBody);
  if (headerKey && bodyKey && headerKey !== bodyKey) {
    throw new InvalidIdempotencyKeyError("Idempotency-Key header and mutationId differ");
  }
  return headerKey ?? bodyKey;
}

function isUniqueViolation(err: any): boolean {
  return err?.code === "P2002" || err?.code === "23505";
}

export class LegacyStockMutationGuard {
  constructor(private readonly store: StockMutationKeyStore) {}

  async run(
    tenantId: string,
    mutationId: string,
    fingerprint: string,
    mutate: () => Promise<MutationResponse>,
  ): Promise<GuardedResponse> {
    const where = { tenantId_mutationId: { tenantId, mutationId } };
    try {
      await this.store.create({ data: { tenantId, mutationId, fingerprint, status: PENDING } });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const prior = await this.store.findUnique({ where });
      if (!prior) {
        // The holder released the key between our insert and read; the client may retry now.
        throw new IdempotencyConflictError(409, "Idempotency key is being released; retry the request");
      }
      if (prior.fingerprint !== fingerprint) {
        throw new IdempotencyConflictError(422, "Idempotency key was already used for a different request");
      }
      if (prior.status !== COMPLETED) {
        throw new IdempotencyConflictError(409, "A request with this idempotency key is still in progress");
      }
      return {
        status: prior.responseStatus ?? 200,
        body: prior.responseBody ? JSON.parse(prior.responseBody) : null,
        replayed: true,
      };
    }

    let result: MutationResponse;
    try {
      result = await mutate();
    } catch (err) {
      await this.release(where);
      throw err;
    }
    if (result.status >= 400) {
      // Failures are not recorded, so the key can be reused once the cause is fixed.
      await this.release(where);
      return { ...result, replayed: false };
    }
    await this.store.update({
      where,
      data: {
        status: COMPLETED,
        responseStatus: result.status,
        responseBody: JSON.stringify(result.body ?? null),
        completedAt: new Date(),
      },
    });
    return { ...result, replayed: false };
  }

  private async release(where: any): Promise<void> {
    try {
      await this.store.delete({ where });
    } catch {
      // A missing row is already released.
    }
  }
}

/** Collects what a Fastify handler sends, so the guard can store and replay it. */
export function captureReply() {
  const captured: any = {
    statusCode: 200,
    payload: undefined as any,
    headers: {} as Record<string, string>,
    status(code: number) {
      captured.statusCode = code;
      return captured;
    },
    code(code: number) {
      return captured.status(code);
    },
    header(name: string, value: string) {
      captured.headers[name] = value;
      return captured;
    },
    send(payload?: any) {
      captured.payload = payload;
      return captured;
    },
  };
  return captured;
}

/**
 * Wraps a legacy Fastify stock-mutation handler: with an idempotency key the handler runs at
 * most once per tenant and key, and a retry gets the first response back.
 */
export function idempotentLegacyHandler(
  handler: (request: any, reply: any) => Promise<any>,
  fingerprintOf: (request: any) => Record<string, unknown>,
  options: { guard: () => LegacyStockMutationGuard; tenantOf: (request: any) => string },
) {
  return async (request: any, reply: any) => {
    let key: string | null;
    try {
      key = legacyIdempotencyKey(request.headers, request.body);
    } catch (err) {
      if (err instanceof InvalidIdempotencyKeyError) {
        return reply.status(400).send({ error: err.message });
      }
      throw err;
    }
    if (!key) {
      return handler(request, reply);
    }
    let tenantId: string;
    try {
      tenantId = options.tenantOf(request);
    } catch {
      return reply.status(401).send({ error: "Missing tenant context" });
    }
    try {
      const result = await options.guard().run(
        tenantId,
        key,
        mutationFingerprint(fingerprintOf(request)),
        async () => {
          const captured = captureReply();
          await handler(request, captured);
          return { status: captured.statusCode, body: captured.payload };
        },
      );
      if (result.replayed) reply.header(IDEMPOTENT_REPLAYED_HEADER, "true");
      return reply.status(result.status).send(result.body);
    } catch (err) {
      if (err instanceof IdempotencyConflictError) {
        return reply.status(err.status).send({ error: err.message });
      }
      throw err;
    }
  };
}
