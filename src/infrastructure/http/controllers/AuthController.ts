import { FastifyRequest, FastifyReply, FastifyPluginAsync } from "fastify";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { prisma } from "../../database/prisma";
import { IEmailService } from "../../../application/ports/IEmailService";
import { hashPassword, verifyPassword } from "../../utils/security";
import { Logger } from "../../../infrastructure/logging/logger";

const JWT_SECRET = process.env.JWT_SECRET as string;
if (!JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required for security.");
}

const inMemoryUsers = new Map<string, any>();
const inMemoryTenants = new Map<string, any>();

export function addInMemoryUser(user: any) {
  const key = `${user.tenantId}:${user.email.toLowerCase().trim()}`;
  inMemoryUsers.set(key, user);
  inMemoryUsers.set(user.id, user);
}

export function getInMemoryUser(keyOrId: string) {
  return inMemoryUsers.get(keyOrId);
}

const ORGANIZATION_EXISTS = "This organization is already set up. Ask one of its admins for an invitation.";

const ONE_ORGANIZATION = "This installation already has an organization. Ask one of its admins for an invitation.";

/**
 * Stock, products and other tables do not record their organization, so organizations that
 * share an installation would share them. The switch is only for test environments.
 */
const allowsMultipleOrganizations = () => process.env.ALLOW_MULTIPLE_ORGANIZATIONS === "true";

/** Two requests for the same new organization: the first one wins. */
const ifTaken = (error: { code?: string }): null => {
  if (error.code === "P2002") return null;
  throw error;
};

export class AuthController {
  static async setup(request: any, reply: any) {
    try {
      const isTestMode = process.env.NODE_ENV === "test";
      const { orgName, tenantId, adminName, adminEmail, adminPassword } = (request.body as any);

      if (!orgName || !tenantId || !adminName || !adminEmail || !adminPassword) {
        return reply.status(400).send({ error: "Missing required fields" });
      }

      if (
        typeof orgName !== "string" ||
        typeof tenantId !== "string" ||
        typeof adminName !== "string" ||
        typeof adminEmail !== "string" ||
        typeof adminPassword !== "string"
      ) {
        return reply.status(400).send({ error: "Invalid field types" });
      }

      const email = adminEmail.toLowerCase().trim();
      const key = `${tenantId}:${email}`;

      // Setup needs no login, so it must never touch an organization that already exists.
      const exists = isTestMode
        ? inMemoryTenants.has(tenantId)
        : (await prisma.tenantModel.findUnique({ where: { id: tenantId } })) !== null;
      if (exists) {
        return reply.status(409).send({ error: ORGANIZATION_EXISTS });
      }
      const multiple = allowsMultipleOrganizations();
      const occupied = isTestMode ? inMemoryTenants.size > 0 : (await prisma.tenantModel.count()) > 0;
      if (occupied && !multiple) {
        return reply.status(409).send({ error: ONE_ORGANIZATION });
      }

      const adminId = crypto.randomUUID();
      const passwordHash = hashPassword(adminPassword);
      const userObj = {
        id: adminId,
        tenantId,
        email,
        passwordHash,
        name: adminName,
        active: true,
        userRoles: [{ role: { id: "admin", name: "admin" } }]
      };
      if (!isTestMode) {
        const systemPermissions = [
          { id: "inventory:view", resource: "inventory", action: "view" },
          { id: "inventory:adjust", resource: "inventory", action: "adjust" },
          { id: "inventory:transfer", resource: "inventory", action: "transfer" },
          { id: "inventory:receive", resource: "inventory", action: "receive" },
          { id: "inventory:dispatch", resource: "inventory", action: "dispatch" },
          { id: "inventory:allocate", resource: "inventory", action: "allocate" },
          { id: "product:view", resource: "product", action: "view" },
          { id: "product:create", resource: "product", action: "create" },
          { id: "product:edit", resource: "product", action: "edit" },
          { id: "user:view", resource: "user", action: "view" },
          { id: "user:manage", resource: "user", action: "manage" },
          { id: "user:edit_role", resource: "user", action: "edit_role" },
          { id: "approval:view", resource: "approval", action: "view" },
          { id: "approval:manage", resource: "approval", action: "manage" },
          { id: "warehouse:view", resource: "warehouse", action: "view" },
          { id: "warehouse:manage", resource: "warehouse", action: "manage" },
          { id: "order:view", resource: "order", action: "view" },
          { id: "purchase_order:view", resource: "purchase_order", action: "view" },
          { id: "purchase_order:create", resource: "purchase_order", action: "create" },
          { id: "purchase_order:place", resource: "purchase_order", action: "place" },
          { id: "purchase_order:receive", resource: "purchase_order", action: "receive" },
          { id: "purchase_order:cancel", resource: "purchase_order", action: "cancel" },
          { id: "rma:view", resource: "rma", action: "view" },
          { id: "rma:create", resource: "rma", action: "create" },
          { id: "rma:authorize", resource: "rma", action: "authorize" },
          { id: "rma:receive", resource: "rma", action: "receive" },
          { id: "rma:resolve", resource: "rma", action: "resolve" },
          { id: "serial:view", resource: "serial", action: "view" },
          { id: "serial:sell", resource: "serial", action: "sell" },
          { id: "serial:return", resource: "serial", action: "return" },
          { id: "serial:receive", resource: "serial", action: "receive" },
          { id: "kit:view", resource: "kit", action: "view" },
          { id: "kit:assemble", resource: "kit", action: "assemble" },
          { id: "kit:disassemble", resource: "kit", action: "disassemble" },
          { id: "kit:sell", resource: "kit", action: "sell" },
          { id: "compliance:view", resource: "compliance", action: "view" },
          { id: "journal:view", resource: "journal", action: "view" },
          { id: "accounting:view", resource: "accounting", action: "view" },
          { id: "webhook:view", resource: "webhook", action: "view" }
        ];

        await prisma.permissionModel.createMany({
          data: systemPermissions,
          skipDuplicates: true
        });

        const roleMappings: Record<string, string[]> = {
          "admin": systemPermissions.map(p => p.id),
          "warehouse_operator": [
            "inventory:view", "inventory:adjust", "inventory:transfer", "inventory:receive", "inventory:dispatch", "inventory:allocate",
            "product:view", "warehouse:view", "order:view", "rma:view", "rma:create", "rma:receive",
            "serial:view", "serial:receive", "serial:sell", "serial:return",
            "kit:view", "kit:assemble", "kit:disassemble", "kit:sell",
            "purchase_order:view", "purchase_order:receive", "webhook:view"
          ],
          "inventory_manager": [
            "inventory:view", "inventory:adjust", "inventory:transfer", "inventory:receive", "inventory:dispatch", "inventory:allocate",
            "product:view", "product:create", "product:edit",
            "warehouse:view", "warehouse:manage",
            "order:view", "rma:view", "rma:create", "rma:authorize", "rma:receive", "rma:resolve",
            "serial:view", "serial:sell", "serial:return", "serial:receive",
            "kit:view", "kit:assemble", "kit:disassemble", "kit:sell",
            "purchase_order:view", "purchase_order:create", "purchase_order:place", "purchase_order:receive", "purchase_order:cancel",
            "approval:view", "approval:manage", "webhook:view"
          ],
          "finance_auditor": [
            "inventory:view", "product:view", "warehouse:view", "order:view", "purchase_order:view", "rma:view", "serial:view", "kit:view",
            "compliance:view", "journal:view", "approval:view", "accounting:view"
          ],
          "read_only": [
            "inventory:view", "product:view", "user:view", "approval:view", "warehouse:view", "order:view", "purchase_order:view", "rma:view", "serial:view", "kit:view"
          ],
          "viewer": [
            "inventory:view", "product:view"
          ]
        };

        const roles = Object.keys(roleMappings);
        const existingRoles = await prisma.roleModel.findMany({
          where: { id: { in: roles } }
        });
        const existingRoleIds = new Set(existingRoles.map(r => r.id));
        const rolesToCreate = roles.filter(r => !existingRoleIds.has(r)).map(r => ({
          id: r,
          name: r.replace("_", " "),
          isCustom: false
        }));

        if (rolesToCreate.length > 0) {
          await prisma.roleModel.createMany({
            data: rolesToCreate,
            skipDuplicates: true
          });
        }

        for (const [roleId, permIds] of Object.entries(roleMappings)) {
          for (const permId of permIds) {
            const rpExists = await prisma.rolePermissionModel.findUnique({
              where: { roleId_permissionId: { roleId, permissionId: permId } }
            });
            if (!rpExists) {
              await prisma.rolePermissionModel.create({
                data: { roleId, permissionId: permId }
              });
            }
          }
        }

        const created = await prisma.$transaction(async (tx) => {
          if (!multiple) {
            // One setup at a time, so that two requests cannot both create the first organization
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('organization-setup'))`;
            if ((await tx.tenantModel.count()) > 0) return null;
          }
          // One write, so that an organization never exists without its admin
          return tx.tenantModel.create({
            data: {
              id: tenantId,
              name: orgName,
              users: {
                create: { id: adminId, email, passwordHash, name: adminName, active: true, userRoles: { create: { roleId: "admin" } } }
              }
            }
          });
        }).catch(ifTaken);
        if (!created) {
          return reply.status(409).send({ error: multiple ? ORGANIZATION_EXISTS : ONE_ORGANIZATION });
        }
      }

      inMemoryTenants.set(tenantId, { id: tenantId, name: orgName });
      inMemoryUsers.set(key, userObj);
      inMemoryUsers.set(adminId, userObj);

      return reply.status(200).send({ success: true, message: "Organization and admin user created successfully." });
    } catch (error: any) {
      Logger.error({ context: "AuthController", message: "An error occurred", error: error });
      return reply.status(500).send({ error: "Internal server error" });
    }
  }

  static async login(request: any, reply: any) {
    try {
      const { tenantId, email, password } = (request.body as any);

      if (!tenantId || !email || !password) {
        return reply.status(400).send({ error: "Missing required fields" });
      }

      if (typeof tenantId !== "string" || typeof email !== "string" || typeof password !== "string") {
        return reply.status(400).send({ error: "Invalid field types" });
      }

      const normalizedEmail = email.toLowerCase().trim();
      const key = `${tenantId}:${normalizedEmail}`;
      let user = inMemoryUsers.get(key);

      if (!user) {
        try {
          user = await prisma.userModel.findFirst({
            where: { tenantId, email: normalizedEmail },
            include: {
              userRoles: {
                include: { role: {
                  include: { rolePermissions: {
                    include: { permission: true }
                  } }
                } }
              }
            }
          });
        } catch (e) {}
      }

      if (!user) {
        return reply.status(401).send({ error: "Invalid credentials." });
      }

      if (!user.active) {
        return reply.status(403).send({ error: "Account deactivated." });
      }

      if (!verifyPassword(password, user.passwordHash)) {
        return reply.status(401).send({ error: "Invalid credentials." });
      }

      const userRole = user.userRoles && user.userRoles.length > 0 ? user.userRoles[0].role.id : "staff";
      const permissions = user.userRoles && user.userRoles.length > 0 && user.userRoles[0].role.rolePermissions
        ? user.userRoles[0].role.rolePermissions.map((rp: any) => rp.permission?.id || rp.permissionId)
        : [];

      const token = jwt.sign(
        { tenantId, actorId: user.id, role: userRole, permissions },
        JWT_SECRET,
        { expiresIn: "24h" }
      );

      return reply.status(200).send({ token });
    } catch (error: any) {
      Logger.error({ context: "AuthController", message: "An error occurred", error: error });
      return reply.status(500).send({ error: "Internal server error" });
    }
  }

  static async listUsers(request: any, reply: any) {
    try {
      const tenantId = (request as any).tenantId;

      let users: any[] = [];
      try {
        const userModels = await prisma.userModel.findMany({
          where: { tenantId },
          include: {
            userRoles: {
              include: { role: true }
            }
          }
        });
        if (userModels.length > 0) {
          users = userModels.map((u: any) => ({
            id: u.id,
            email: u.email,
            name: u.name,
            role: u.userRoles.length > 0 ? u.userRoles[0].role.id : "staff",
            active: u.active
          }));
        }
      } catch (e) {}

      if (users.length === 0) {
        const seenIds = new Set<string>();
        for (const u of inMemoryUsers.values()) {
          if (u.tenantId === tenantId && u.id && !seenIds.has(u.id)) {
            seenIds.add(u.id);
            const role = u.userRoles && u.userRoles.length > 0 ? u.userRoles[0].role.id : "staff";
            users.push({ id: u.id, email: u.email, name: u.name, role, active: u.active });
          }
        }
      }

      return reply.status(200).send(users);
    } catch (error: any) {
      Logger.error({ context: "AuthController", message: "An error occurred", error: error });
      return reply.status(500).send({ error: "Internal server error" });
    }
  }

  static async inviteUser(request: any, reply: any) {
    try {
      const tenantId = (request as any).tenantId;
      const { email, role } = (request.body as any);

      if (!email || !role) {
        return reply.status(400).send({ error: "Missing required fields" });
      }

      if (typeof email !== "string" || typeof role !== "string") {
        return reply.status(400).send({ error: "Invalid field types" });
      }

      const normalizedEmail = email.toLowerCase().trim();
      const key = `${tenantId}:${normalizedEmail}`;
      if (inMemoryUsers.has(key)) {
        return reply.status(400).send({ error: "User already exists." });
      }

      const userId = crypto.randomUUID();
      const tempPassword = crypto.randomBytes(6).toString("hex");
      const passwordHash = hashPassword(tempPassword);

      const userObj = {
        id: userId,
        tenantId,
        email: normalizedEmail,
        name: normalizedEmail.split("@")[0],
        active: true,
        userRoles: [{ role: { id: role, name: role } }]
      };
      inMemoryUsers.set(key, userObj);
      inMemoryUsers.set(userId, userObj);

      try {
        await prisma.userModel.create({
          data: {
            id: userId,
            tenantId,
            email: normalizedEmail,
            passwordHash,
            name: normalizedEmail.split("@")[0],
            active: true
          }
        });

        const roleExists = await prisma.roleModel.findUnique({ where: { id: role } });
        if (!roleExists) {
          await prisma.roleModel.create({
            data: { id: role, name: role.replace("_", " ") }
          });
        }

        await prisma.userRoleModel.create({
          data: {
            userId,
            roleId: role
          }
        });
      } catch (e) {}

      const emailService = (request.server as any)["emailService"] as IEmailService;
      if (emailService) {
        await emailService.sendEmail(
          normalizedEmail,
          "You have been invited!",
          `Your temporary password is: ${tempPassword}. Please log in and change your password.`
        );
      }

      return reply.status(201).send({
        message: "User invited successfully.",
        userId
      });
    } catch (error: any) {
      Logger.error({ context: "AuthController", message: "An error occurred", error: error });
      return reply.status(500).send({ error: "Internal server error" });
    }
  }

  static async updateUserRole(request: any, reply: any) {
    try {
      const tenantId = (request as any).tenantId;
      const { userId } = (request.params as any);
      const { role } = (request.body as any);

      if (!role) {
        return reply.status(400).send({ error: "Role is required" });
      }

      if (typeof role !== "string") {
        return reply.status(400).send({ error: "Invalid field types" });
      }

      let user = inMemoryUsers.get(userId);
      if (user) {
        user.userRoles = [{ role: { id: role, name: role } }];
      }

      try {
        const dbUser = await prisma.userModel.findFirst({
          where: { id: userId, tenantId }
        });
        if (dbUser) {
          await prisma.userRoleModel.deleteMany({
            where: { userId }
          });

          const roleExists = await prisma.roleModel.findUnique({ where: { id: role } });
          if (!roleExists) {
            await prisma.roleModel.create({
              data: { id: role, name: role.replace("_", " ") }
            });
          }

          await prisma.userRoleModel.create({
            data: {
              userId,
              roleId: role
            }
          });
        }
      } catch (e) {}

      return reply.status(200).send({ success: true });
    } catch (error: any) {
      Logger.error({ context: "AuthController", message: "An error occurred", error: error });
      return reply.status(500).send({ error: "Internal server error" });
    }
  }
}
