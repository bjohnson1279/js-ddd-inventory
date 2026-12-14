import { randomUUID } from 'crypto';
import { prisma } from '../../infrastructure/database/prisma';
import { ApprovalWorkflowService } from '../../domain/approval/ApprovalWorkflowService';
import { ApprovalRequestStatus } from '../../domain/approval/ApprovalRequest';

export class ManageApprovalWorkflowsUseCase {
  constructor(private readonly workflowService?: ApprovalWorkflowService) {}
  
  async listWorkflows(tenantId: string): Promise<any> {
    return await prisma.approvalWorkflowModel.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' }
    });
  }

  async createWorkflow(tenantId: string, data: any): Promise<any> {
    return await prisma.approvalWorkflowModel.create({
      data: {
        id: randomUUID(),
        tenantId,
        name: data.name,
        triggerEvent: data.triggerEvent,
        config: typeof data.config === 'string' ? data.config : JSON.stringify(data.config || {}),
        isActive: data.isActive !== undefined ? data.isActive : true
      }
    });
  }

  async updateWorkflow(tenantId: string, workflowId: string, config: any): Promise<any> {
    const configStr = typeof config === 'string' ? config : JSON.stringify(config);
    const wf = await prisma.approvalWorkflowModel.findFirst({ where: { id: workflowId, tenantId } });
    if (!wf) throw new Error("Workflow not found");
    return await prisma.approvalWorkflowModel.update({
      where: { id: workflowId },
      data: { config: configStr }
    });
  }

  async toggleWorkflow(tenantId: string, workflowId: string): Promise<any> {
    const wf = await prisma.approvalWorkflowModel.findFirst({ where: { id: workflowId, tenantId } });
    if (!wf) throw new Error("Workflow not found");
    
    return await prisma.approvalWorkflowModel.update({
      where: { id: workflowId },
      data: { isActive: !wf.isActive }
    });
  }

  async listPendingRequests(tenantId: string, deciderRoleIds?: string[]): Promise<any> {
    if (this.workflowService) {
      return await this.workflowService.listPendingRequests(tenantId, deciderRoleIds);
    }
    return await prisma.approvalRequestModel.findMany({
      where: { tenantId, status: 'PENDING' },
      include: {
        workflow: true,
        decisions: true
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  async getApprovalRequest(tenantId: string, requestId: string): Promise<any> {
    return await prisma.approvalRequestModel.findFirst({
      where: { id: requestId, tenantId },
      include: {
        workflow: true,
        decisions: true
      }
    });
  }

  async submitDecision(tenantId: string, requestId: string, deciderId: string, decision: string, notes?: string): Promise<any> {
    const request = await prisma.approvalRequestModel.findFirst({
      where: { id: requestId, tenantId },
      include: { workflow: true, decisions: true }
    });
    if (!request) throw new Error("Approval request not found");
    if (request.status !== 'PENDING') throw new Error("Approval request is not pending");

    if (this.workflowService) {
      let domainDecision: 'APPROVED' | 'REJECTED';
      if (decision === 'APPROVE') domainDecision = 'APPROVED';
      else if (decision === 'REJECT') domainDecision = 'REJECTED';
      else domainDecision = decision as any;

      return await this.workflowService.processDecision(requestId, deciderId, domainDecision, notes);
    }

    const newDecision = await prisma.approvalDecisionModel.create({
      data: {
        id: randomUUID(),
        requestId,
        stepIndex: request.currentStep,
        deciderId,
        decision,
        notes: notes || null
      }
    });

    if (decision === 'REJECT') {
      await prisma.approvalRequestModel.update({
        where: { id: requestId },
        data: { status: 'REJECTED' }
      });
    } else if (decision === 'APPROVE') {
      await prisma.approvalRequestModel.update({
        where: { id: requestId },
        data: { status: 'APPROVED' }
      });
    }

    return newDecision;
  }
}
