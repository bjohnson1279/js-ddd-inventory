import { WebSocketManager } from "../../../src/infrastructure/websocket/WebSocketManager";
import { WebSocket, WebSocketServer } from "ws";
import jwt from "jsonwebtoken";

jest.mock("ws", () => {
  const mockWS = {
    on: jest.fn(),
    send: jest.fn(),
    readyState: 1 // WebSocket.OPEN
  };

  const mockWSS = {
    on: jest.fn((event, handler) => {
      if (event === "connection") {
        mockWSS.connectionHandler = handler;
      }
    }),
    connectionHandler: null as any
  };

  return {
    WebSocket: {
      OPEN: 1,
      CLOSED: 3
    },
    WebSocketServer: jest.fn(() => mockWSS)
  };
});

describe("WebSocketManager", () => {
  let mockServer: any;

  beforeEach(() => {
    mockServer = {};
    jest.clearAllMocks();
  });

  it("should initialize WebSocketServer and listen for connections", () => {
    const wss = WebSocketManager.init(mockServer);
    expect(WebSocketServer).toHaveBeenCalledWith({ server: mockServer });
    expect(wss.on).toHaveBeenCalledWith("connection", expect.any(Function));
  });

  function makeSocket() {
    const ws: any = {
      on: jest.fn((event: string, cb: any) => {
        if (event === "message") ws.messageHandler = cb;
        else if (event === "close") ws.closeHandler = cb;
        else if (event === "error") ws.errorHandler = cb;
      }),
      send: jest.fn(),
      close: jest.fn(),
      readyState: 1, // OPEN
      messageHandler: null as any,
      closeHandler: null as any,
      errorHandler: null as any,
    };
    return ws;
  }

  const sign = (claims: object) => jwt.sign(claims, process.env.JWT_SECRET as string, { algorithm: "HS256" });

  it("binds a connection to the tenant in its access token and refuses tenant switching", () => {
    const wss = WebSocketManager.init(mockServer);
    const mockWS = makeSocket();
    const token = sign({ tenantId: "tenant-123", actorId: "u1" });

    (wss as any).connectionHandler(mockWS, { url: `/?token=${token}`, headers: { host: "localhost" } });
    expect(mockWS.close).not.toHaveBeenCalled();
    expect(mockWS.on).toHaveBeenCalledWith("message", expect.any(Function));
    expect(mockWS.on).toHaveBeenCalledWith("close", expect.any(Function));

    WebSocketManager.broadcastToTenant("tenant-123", { data: "hello" });
    expect(mockWS.send).toHaveBeenCalledWith(JSON.stringify({ data: "hello" }));

    // Asking to subscribe to another tenant is refused; the socket stays on its own tenant.
    mockWS.messageHandler(JSON.stringify({ type: "subscribe", tenantId: "tenant-456" }));
    expect(mockWS.send).toHaveBeenCalledWith(JSON.stringify({ type: "error", error: "Tenant ID mismatch" }));
    jest.clearAllMocks();
    WebSocketManager.broadcastToTenant("tenant-456", { data: "not-yours" });
    expect(mockWS.send).not.toHaveBeenCalled();
    WebSocketManager.broadcastToTenant("tenant-123", { data: "still-yours" });
    expect(mockWS.send).toHaveBeenCalledWith(JSON.stringify({ data: "still-yours" }));

    mockWS.messageHandler(JSON.stringify({ type: "subscribe" }));
    expect(mockWS.send).toHaveBeenCalledWith(JSON.stringify({ type: "subscribed", tenantId: "tenant-123" }));

    mockWS.errorHandler();
    mockWS.closeHandler();
    jest.clearAllMocks();
    WebSocketManager.broadcastToTenant("tenant-123", { data: "no-one-listens" });
    expect(mockWS.send).not.toHaveBeenCalled();
  });

  it("accepts the token from an Authorization header", () => {
    const wss = WebSocketManager.init(mockServer);
    const mockWS = makeSocket();
    const token = sign({ tenantId: "tenant-789" });
    (wss as any).connectionHandler(mockWS, { url: "/", headers: { host: "localhost", authorization: `Bearer ${token}` } });
    expect(mockWS.close).not.toHaveBeenCalled();
    WebSocketManager.broadcastToTenant("tenant-789", { data: "hi" });
    expect(mockWS.send).toHaveBeenCalledWith(JSON.stringify({ data: "hi" }));
    mockWS.closeHandler();
  });

  it.each([
    ["no token, only a tenantId query parameter", "/?tenantId=tenant-123"],
    ["a token without a tenantId claim", () => `/?token=${sign({ actorId: "u1", role: "admin" })}`],
    ["a token signed with another secret", () => `/?token=${jwt.sign({ tenantId: "tenant-123" }, "wrong-secret")}`],
  ])("closes the connection given %s", (_label, url) => {
    const wss = WebSocketManager.init(mockServer);
    const mockWS = makeSocket();
    (wss as any).connectionHandler(mockWS, { url: typeof url === "function" ? url() : url, headers: { host: "localhost" } });
    expect(mockWS.close).toHaveBeenCalledWith(1008, "Unauthorized");
    expect(mockWS.on).not.toHaveBeenCalled();
    WebSocketManager.broadcastToTenant("tenant-123", { data: "leak" });
    expect(mockWS.send).not.toHaveBeenCalled();
  });
});
