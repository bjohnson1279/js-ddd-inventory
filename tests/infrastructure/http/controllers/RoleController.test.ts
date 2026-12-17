import { RoleController } from "../../../../src/infrastructure/http/controllers/RoleController";
import { prisma } from "../../../../src/infrastructure/database/prisma";
import { ManageRolesUseCase } from "../../../../src/application/useCases/ManageRolesUseCase";
import { Logger } from "../../../../src/infrastructure/logging/logger";

jest.mock("../../../../src/infrastructure/database/prisma", () => ({
  prisma: {
    roleModel: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      delete: jest.fn(),
    },
    permissionModel: {
      findMany: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock("../../../../src/application/useCases/ManageRolesUseCase", () => ({
  ManageRolesUseCase: {
    createCustomRole: jest.fn(),
    listPermissions: jest.fn(),
  },
}));

function makeReply() {
  const reply: any = {
    statusCode: 200,
    body: undefined as any,
    status: jest.fn(function (code: number) {
      reply.statusCode = code;
      return reply;
    }),
    send: jest.fn(function (payload: any) {
      reply.body = payload;
      return reply;
    }),
  };
  return reply;
}

describe("RoleController", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("listRoles formats roles & permissions and handles 500", async () => {
    (prisma.roleModel.findMany as jest.Mock).mockResolvedValueOnce([
      {
        id: "r1",
        name: "Manager",
        description: "Ops",
        isCustom: true,
        rolePermissions: [
          { permission: { id: "p1", resource: "stock", action: "write", description: "Write stock" } },
        ],
      },
    ]);
    const r = makeReply();
    await RoleController.listRoles({ tenantId: "t1" } as any, r);
    expect(r.statusCode).toBe(200);
    expect(r.body.roles[0].permissions[0].id).toBe("p1");

    (prisma.roleModel.findMany as jest.Mock).mockRejectedValueOnce(new Error("db fail"));
    const rErr = makeReply();
    await RoleController.listRoles({} as any, rErr);
    expect(rErr.statusCode).toBe(500);
  });

  it("createRole handles 201, 400 validation errors, and 500", async () => {
    (ManageRolesUseCase.createCustomRole as jest.Mock).mockResolvedValueOnce({ id: "r-new" });
    const rOk = makeReply();
    await RoleController.createRole(
      { tenantId: "t1", body: { name: "Auditor", description: "Audit", permissionIds: ["p1"] } } as any,
      rOk
    );
    expect(rOk.statusCode).toBe(201);
    expect(rOk.body.id).toBe("r-new");

    (ManageRolesUseCase.createCustomRole as jest.Mock).mockRejectedValueOnce(new Error("Role name is required"));
    const r400a = makeReply();
    await RoleController.createRole({ tenantId: "t1", body: {} } as any, r400a);
    expect(r400a.statusCode).toBe(400);

    (ManageRolesUseCase.createCustomRole as jest.Mock).mockRejectedValueOnce(new Error("Invalid permission IDs: x"));
    const r400b = makeReply();
    await RoleController.createRole({ tenantId: "t1", body: { name: "A", permissionIds: ["x"] } } as any, r400b);
    expect(r400b.statusCode).toBe(400);

    (ManageRolesUseCase.createCustomRole as jest.Mock).mockRejectedValueOnce(new Error("unexpected"));
    const r500 = makeReply();
    await RoleController.createRole({ tenantId: "t1", body: { name: "A" } } as any, r500);
    expect(r500.statusCode).toBe(500);
  });

  it("updateRolePermissions validates input, handles 404/400/200/500", async () => {
    const rNonArr = makeReply();
    await RoleController.updateRolePermissions({ params: { roleId: "r1" }, body: { permissionIds: "bad" } } as any, rNonArr);
    expect(rNonArr.statusCode).toBe(400);

    (prisma.roleModel.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const r404 = makeReply();
    await RoleController.updateRolePermissions({ params: { roleId: "r404" }, body: { permissionIds: ["p1"] } } as any, r404);
    expect(r404.statusCode).toBe(404);

    (prisma.roleModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "r1" });
    (prisma.permissionModel.findMany as jest.Mock).mockResolvedValueOnce([{ id: "p1" }]);
    const rBadPerm = makeReply();
    await RoleController.updateRolePermissions({ params: { roleId: "r1" }, body: { permissionIds: ["p1", "p-bad"] } } as any, rBadPerm);
    expect(rBadPerm.statusCode).toBe(400);

    const tx = {
      rolePermissionModel: {
        deleteMany: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
      },
    };
    (prisma.roleModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "r1" });
    (prisma.permissionModel.findMany as jest.Mock).mockResolvedValueOnce([{ id: "p1" }]);
    (prisma.$transaction as jest.Mock).mockImplementationOnce(async (cb: any) => cb(tx));
    const rOk = makeReply();
    await RoleController.updateRolePermissions({ params: { roleId: "r1" }, body: { permissionIds: ["p1"] } } as any, rOk);
    expect(rOk.statusCode).toBe(200);
    expect(tx.rolePermissionModel.createMany).toHaveBeenCalled();

    (prisma.roleModel.findUnique as jest.Mock).mockRejectedValueOnce(new Error("boom"));
    const r500 = makeReply();
    await RoleController.updateRolePermissions({ params: { roleId: "r1" }, body: { permissionIds: [] } } as any, r500);
    expect(r500.statusCode).toBe(500);
  });

  it("listPermissions and deleteRole cover all branches", async () => {
    (ManageRolesUseCase.listPermissions as jest.Mock).mockResolvedValueOnce([{ id: "p1" }]);
    const rList = makeReply();
    await RoleController.listPermissions({} as any, rList);
    expect(rList.statusCode).toBe(200);

    (ManageRolesUseCase.listPermissions as jest.Mock).mockRejectedValueOnce(new Error("fail"));
    const rListErr = makeReply();
    await RoleController.listPermissions({} as any, rListErr);
    expect(rListErr.statusCode).toBe(500);

    // deleteRole: 404, 403 built-in, 403 assigned users, 200 success, 500 error
    (prisma.roleModel.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const d404 = makeReply();
    await RoleController.deleteRole({ params: { roleId: "missing" } } as any, d404);
    expect(d404.statusCode).toBe(404);

    (prisma.roleModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "sys", isCustom: false, userRoles: [] });
    const dSys = makeReply();
    await RoleController.deleteRole({ params: { roleId: "sys" } } as any, dSys);
    expect(dSys.statusCode).toBe(403);

    (prisma.roleModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "c1", name: "Ops", isCustom: true, userRoles: [{ id: "ur1" }] });
    const dUsed = makeReply();
    await RoleController.deleteRole({ params: { roleId: "c1" } } as any, dUsed);
    expect(dUsed.statusCode).toBe(403);

    (prisma.roleModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "c2", name: "Temp", isCustom: true, userRoles: [] });
    (prisma.roleModel.delete as jest.Mock).mockResolvedValueOnce({});
    const dOk = makeReply();
    await RoleController.deleteRole({ params: { roleId: "c2" } } as any, dOk);
    expect(dOk.statusCode).toBe(200);

    (prisma.roleModel.findUnique as jest.Mock).mockRejectedValueOnce(new Error("db fail"));
    const d500 = makeReply();
    await RoleController.deleteRole({ params: { roleId: "c2" } } as any, d500);
    expect(d500.statusCode).toBe(500);
  });
});
