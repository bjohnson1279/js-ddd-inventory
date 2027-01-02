import { rlsTables, setUpRowLevelSecurity } from "../../../src/infrastructure/database/rls";
import { Logger } from "../../../src/infrastructure/logging/logger";

describe("setUpRowLevelSecurity", () => {
  const original = process.env.ENABLE_ROW_LEVEL_SECURITY;
  let warn: jest.SpyInstance;

  const fakePrisma = (bypasses: boolean) => ({
    $queryRaw: jest.fn().mockResolvedValue([{ bypasses }]),
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    $transaction: jest.fn().mockResolvedValue([]),
  });
  const warnings = () => warn.mock.calls.map(([entry]) => entry.message).join("\n");

  beforeEach(() => {
    warn = jest.spyOn(Logger, "warn").mockImplementation(() => {});
    jest.spyOn(Logger, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (original === undefined) delete process.env.ENABLE_ROW_LEVEL_SECURITY;
    else process.env.ENABLE_ROW_LEVEL_SECURITY = original;
  });

  it("changes nothing and says so unless it is turned on", async () => {
    delete process.env.ENABLE_ROW_LEVEL_SECURITY;
    const prisma = fakePrisma(false);
    await setUpRowLevelSecurity(prisma as any);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(warnings()).toContain("Row-level security is off");
  });

  it("applies every table's policy in its own transaction when turned on", async () => {
    process.env.ENABLE_ROW_LEVEL_SECURITY = "true";
    const prisma = fakePrisma(false);
    await setUpRowLevelSecurity(prisma as any);
    expect(prisma.$transaction).toHaveBeenCalledTimes(rlsTables.length);
    expect(warnings()).not.toContain("bypasses");
  });

  it("warns when the database user bypasses the policies", async () => {
    process.env.ENABLE_ROW_LEVEL_SECURITY = "true";
    await setUpRowLevelSecurity(fakePrisma(true) as any);
    expect(warnings()).toContain("bypasses row-level security");
  });
});
