import { prisma } from "../database/prisma";
import { FileStorageService } from "./FileStorageService";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { format as formatCsv } from "fast-csv";
import crypto from "crypto";

export class ReportGeneratorService {
  private fileStorage = new FileStorageService();

  public async generateReport(reportDefinitionId: string, executionId: string, format: string): Promise<string> {
    const def = await prisma.reportDefinitionModel.findUnique({ where: { id: reportDefinitionId } });
    if (!def) throw new Error("Report definition not found");

    // Mock query logic based on type
    let data: any[] = [];
    if (def.type === "INVENTORY_VALUATION") {
      data = await this.stockOwnedByTenant(def.tenantId);
    } else {
      data = [{ note: "No data available for this report type" }];
    }

    const filename = `${def.type.toLowerCase()}_${executionId}.${format.toLowerCase()}`;
    
    if (format.toLowerCase() === "csv") {
      return await this.generateCsv(filename, data);
    } else if (format.toLowerCase() === "xlsx") {
      return await this.generateXlsx(filename, data);
    } else if (format.toLowerCase() === "pdf") {
      return await this.generatePdf(filename, data);
    }

    throw new Error(`Unsupported format: ${format}`);
  }

  /**
   * On-hand stock for one tenant. The `inventories` table has no tenant column, so it cannot be
   * scoped; cost layers carry the owner and are drawn down on dispatch, so their remaining
   * quantity is the tenant's stock. Stock received without a unit cost has no layer and is not
   * listed: leaving it out is safer than showing it to the wrong tenant.
   */
  private async stockOwnedByTenant(
    tenantId: string
  ): Promise<{ sku: string; quantity: number; location: string }[]> {
    if (!tenantId) throw new Error("Report definition has no tenant");

    const layers = await prisma.inventoryCostLayerModel.groupBy({
      by: ["variantId", "locationId"],
      where: { tenantId, remainingQuantity: { gt: 0 } },
      _sum: { remainingQuantity: true },
      orderBy: [{ variantId: "asc" }, { locationId: "asc" }],
    });
    if (layers.length === 0) return [];

    const variants = await prisma.productVariantModel.findMany({
      where: { id: { in: [...new Set(layers.map((l) => l.variantId))] } },
      select: { id: true, sku: true },
    });
    const skuByVariant = new Map(variants.map((v) => [v.id, v.sku]));

    return layers.map((l) => ({
      sku: skuByVariant.get(l.variantId) ?? l.variantId,
      quantity: l._sum.remainingQuantity ?? 0,
      location: l.locationId ?? "default",
    }));
  }

  private async generateCsv(filename: string, data: any[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const stream = this.fileStorage.getWriteStream(filename);
      const csvStream = formatCsv({ headers: true });
      csvStream.pipe(stream);
      data.forEach(row => csvStream.write(row));
      csvStream.end();
      stream.on("finish", () => resolve(`/uploads/reports/${filename}`));
      stream.on("error", reject);
    });
  }

  private async generateXlsx(filename: string, data: any[]): Promise<string> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Report");
    if (data.length > 0) {
      sheet.columns = Object.keys(data[0]).map(key => ({ header: key, key }));
      data.forEach(row => sheet.addRow(row));
    }
    const fullPath = this.fileStorage.getFilePath(filename);
    await workbook.xlsx.writeFile(fullPath);
    return `/uploads/reports/${filename}`;
  }

  private async generatePdf(filename: string, data: any[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument();
      const stream = this.fileStorage.getWriteStream(filename);
      doc.pipe(stream);
      
      doc.fontSize(16).text("Report Export", { align: "center" });
      doc.moveDown();
      doc.fontSize(10);
      
      data.forEach((row, index) => {
        doc.text(`${index + 1}. ${JSON.stringify(row)}`);
        doc.moveDown(0.5);
      });
      
      doc.end();
      stream.on("finish", () => resolve(`/uploads/reports/${filename}`));
      stream.on("error", reject);
    });
  }
}
