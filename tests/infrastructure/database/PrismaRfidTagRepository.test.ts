import { PrismaRfidTagRepository } from "../../../src/infrastructure/database/PrismaRfidTagRepository";
import { RfidTag } from "../../../src/domain/rfid/valueObjects/RfidTag";
import { prisma } from "../../../src/infrastructure/database/prisma";

jest.mock("../../../src/infrastructure/database/prisma", () => ({
  prisma: {
    rfidTagModel: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
    },
    $executeRaw: jest.fn(),
  },
}));

describe("PrismaRfidTagRepository", () => {
  const repo = new PrismaRfidTagRepository();
  const epc1 = "E2000017221101441890ABCD";
  const epc2 = "E2000017221101441890ABCE";

  beforeEach(() => jest.clearAllMocks());

  it("findByEpc returns null or mapped RfidTag", async () => {
    (prisma.rfidTagModel.findUnique as jest.Mock).mockResolvedValueOnce(null);
    expect(await repo.findByEpc("t1", epc1)).toBeNull();

    (prisma.rfidTagModel.findUnique as jest.Mock).mockResolvedValueOnce({
      epc: epc1,
      sku: "SKU-1",
      serialNumber: "SN-1",
      status: "ACTIVE",
      lastSeenAt: new Date(),
      lastLocation: "LOC-1",
    });
    const found = await repo.findByEpc("t1", epc1.toLowerCase());
    expect(found).toBeInstanceOf(RfidTag);
    expect(found?.epc).toBe(epc1);
  });

  it("findByEpcs, save, and saveAll execute expected Prisma operations", async () => {
    (prisma.rfidTagModel.findMany as jest.Mock).mockResolvedValueOnce([
      { epc: epc1, sku: "SKU-1", serialNumber: "SN-1", status: "ACTIVE", lastSeenAt: null, lastLocation: null },
    ]);
    const list = await repo.findByEpcs("t1", [epc1.toLowerCase()]);
    expect(list).toHaveLength(1);

    const tag1 = new RfidTag(epc1, "SKU-1", "SN-1", "ACTIVE", new Date(), "LOC-1");
    const tag2 = new RfidTag(epc2, "SKU-2", "SN-2", "INACTIVE", null, null);
    (prisma.rfidTagModel.upsert as jest.Mock).mockResolvedValueOnce({});
    await repo.save("t1", tag1);
    expect(prisma.rfidTagModel.upsert).toHaveBeenCalledTimes(1);

    await repo.saveAll("t1", []);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();

    (prisma.$executeRaw as jest.Mock).mockResolvedValueOnce(2);
    await repo.saveAll("t1", [tag1, tag1, tag2]);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
