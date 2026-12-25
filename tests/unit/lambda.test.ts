process.env.SERVERLESS = "true";
process.env.DISABLE_WORKERS = "true";
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "test-encryption-key-for-lambda-unit-tests";
process.env.SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET || "test-shopify-secret-for-lambda-unit-tests";

function makeApiGwV2Event(method: string, path: string) {
  return {
    version: "2.0",
    routeKey: `${method} ${path}`,
    rawPath: path,
    rawQueryString: "",
    headers: {},
    requestContext: {
      accountId: "123456789012",
      apiId: "js-api-test",
      domainName: "js.execute-api.us-east-1.amazonaws.com",
      domainPrefix: "js",
      http: {
        method,
        path,
        protocol: "HTTP/1.1",
        sourceIp: "127.0.0.1",
        userAgent: "jest",
      },
      requestId: "req-js-1",
      routeKey: `${method} ${path}`,
      stage: "$default",
      time: "24/Dec/2026:00:00:00 +0000",
      timeEpoch: 1798070400000,
    },
    isBase64Encoded: false,
  };
}

describe("AWS Lambda handler (js-ddd-inventory)", () => {
  it("handles GET /health via API Gateway HTTP API v2 event without binding a port", async () => {
    const { handler } = await import("../../src/lambda");
    const response: any = await handler(makeApiGwV2Event("GET", "/health"), {});
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.status).toBe("ok");
  });
});
