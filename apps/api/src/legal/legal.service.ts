/**
 * @file legal.service.ts
 * @description Юридические функции сервиса (пакет V.L. CINTARA LIMITED от 17.12.2026):
 * - согласия пользователя (Terms, рассылка, чувствительные данные в AI-чате);
 * - онлайн-отказ от договора «Withdraw from contract» с подтверждением на email;
 * - жалобы на контент без аккаунта, включая запросы удаления интимных изображений.
 */

import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { randomBytes } from "crypto";
import { PrismaService } from "../prisma.service";
import { EmailService } from "../auth/email.service";
import { CreatePublicReportDto, CreateWithdrawalDto, UpdateConsentsDto, UpdateWithdrawalDto } from "./dto/legal.dto";

import { SENSITIVE_CONSENT_VERSION, TERMS_VERSION } from "./legal.constants";

const SUPPORT_EMAIL = "support@virtflirt.ai";
/** Ящик модерации: сюда дублируются срочные запросы (48-часовой срок удаления). */
const ABUSE_EMAIL = "abuse@virtflirt.ai";

function caseRef(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

function formatUtc(d: Date): string {
  return `${d.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

@Injectable()
export class LegalService {
  private readonly logger = new Logger(LegalService.name);

  constructor(
    private prisma: PrismaService,
    private email: EmailService,
  ) {}

  // ─── Согласия ─────────────────────────────────────────────

  async getConsents(userId: string) {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        termsAcceptedAt: true,
        termsVersion: true,
        marketingOptInAt: true,
        sensitiveConsentAt: true,
        sensitiveConsentVersion: true,
      },
    });
    if (!u) throw new NotFoundException("User not found");
    return {
      termsVersion: u.termsVersion,
      termsAcceptedAt: u.termsAcceptedAt?.toISOString() ?? null,
      currentTermsVersion: TERMS_VERSION,
      marketing: !!u.marketingOptInAt,
      sensitive: !!u.sensitiveConsentAt && u.sensitiveConsentVersion === SENSITIVE_CONSENT_VERSION,
      sensitiveConsentAt: u.sensitiveConsentAt?.toISOString() ?? null,
      currentSensitiveVersion: SENSITIVE_CONSENT_VERSION,
    };
  }

  async updateConsents(userId: string, dto: UpdateConsentsDto) {
    const now = new Date();
    const data: Record<string, unknown> = {};
    if (dto.sensitive !== undefined) {
      data.sensitiveConsentAt = dto.sensitive ? now : null;
      data.sensitiveConsentVersion = dto.sensitive ? SENSITIVE_CONSENT_VERSION : null;
    }
    if (dto.marketing !== undefined) data.marketingOptInAt = dto.marketing ? now : null;
    if (dto.acceptTerms) {
      data.termsAcceptedAt = now;
      data.termsVersion = TERMS_VERSION;
    }
    if (Object.keys(data).length) {
      await this.prisma.user.update({ where: { id: userId }, data });
      this.logger.log(`consents_updated user=${userId} fields=${Object.keys(data).join(",")}`);
    }
    return this.getConsents(userId);
  }

  /** Есть ли действующее явное согласие на обработку чувствительных данных в чате. */
  async hasSensitiveConsent(userId: string): Promise<boolean> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { sensitiveConsentAt: true, sensitiveConsentVersion: true },
    });
    return !!u?.sensitiveConsentAt && u.sensitiveConsentVersion === SENSITIVE_CONSENT_VERSION;
  }

  // ─── Отказ от договора ────────────────────────────────────

  async createWithdrawal(userId: string | null, dto: CreateWithdrawalDto) {
    let paymentId: string | null = null;
    if (dto.paymentId) {
      if (!userId) throw new BadRequestException("Sign in to select an order");
      const payment = await this.prisma.payment.findFirst({ where: { id: dto.paymentId, userId }, select: { id: true } });
      if (!payment) throw new BadRequestException("Order not found");
      paymentId = payment.id;
    }

    const request = await this.prisma.withdrawalRequest.create({
      data: {
        caseRef: caseRef("WD"),
        userId,
        paymentId,
        name: dto.name.trim(),
        email: dto.email.trim().toLowerCase(),
        contractRef: dto.contractRef.trim(),
        statement: dto.statement.trim(),
      },
    });
    const receivedAt = formatUtc(request.receivedAt);
    this.logger.log(`withdrawal_received case=${request.caseRef} user=${userId ?? "-"}`);

    // Подтверждение на долговременном носителе: текст заявления, дата и время получения.
    const emailed = await this.email
      .sendNotice(request.email, `Withdrawal received — ${request.caseRef}`, [
        `We received your withdrawal from ${request.contractRef} on ${receivedAt}.`,
        `Your statement:\n${request.statement}`,
        `We will explain any amount due for service supplied at your express request and process any reimbursement within the applicable legal deadline. Contact ${SUPPORT_EMAIL} with reference ${request.caseRef}.`,
        `Name: ${request.name}`,
      ])
      .catch(() => false);

    return {
      caseRef: request.caseRef,
      receivedAt: request.receivedAt.toISOString(),
      contractRef: request.contractRef,
      statement: request.statement,
      emailed,
    };
  }

  async listWithdrawals(params: { status?: string; limit?: number; offset?: number }) {
    const where = params.status ? { status: params.status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.withdrawalRequest.findMany({
        where,
        orderBy: { receivedAt: "desc" },
        take: Math.min(params.limit ?? 50, 200),
        skip: params.offset ?? 0,
        include: {
          user: { select: { id: true, email: true, nickname: true } },
          payment: {
            select: { id: true, productTitle: true, amountMinor: true, currency: true, status: true, paidAt: true, provider: true },
          },
        },
      }),
      this.prisma.withdrawalRequest.count({ where }),
    ]);
    return { items: rows, total };
  }

  async updateWithdrawal(id: string, dto: UpdateWithdrawalDto) {
    const row = await this.prisma.withdrawalRequest.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("Withdrawal request not found");
    return this.prisma.withdrawalRequest.update({
      where: { id },
      data: { status: dto.status, ...(dto.adminNote !== undefined ? { adminNote: dto.adminNote } : {}) },
    });
  }

  // ─── Жалобы без аккаунта ──────────────────────────────────

  async createPublicReport(userId: string | null, dto: CreatePublicReportDto) {
    const reasons = (dto.reasons ?? []).map((r) => r.trim()).filter(Boolean).slice(0, 10);
    const details = dto.details?.trim() || null;
    const isIntimate = dto.kind === "intimate_image";

    if (isIntimate) {
      // Запрос удаления интимного изображения: локатор, контакт, заявление о
      // добросовестности и электронная подпись (Part V, п. 11).
      if (!dto.goodFaith) throw new BadRequestException("Confirm the good-faith statement");
      if (!dto.signature?.trim()) throw new BadRequestException("Type your full name as an electronic signature");
      if (!dto.email) throw new BadRequestException("Contact email is required");
    } else if (reasons.length === 0 && !details) {
      throw new BadRequestException("Specify at least one reason or provide details");
    }

    const report = await this.prisma.report.create({
      data: {
        userId,
        kind: dto.kind,
        targetType: "url",
        targetId: null,
        contentUrl: dto.contentUrl.trim(),
        reasons: isIntimate && reasons.length === 0 ? ["non_consensual_intimate_image"] : reasons,
        details,
        reporterName: dto.name?.trim() || null,
        reporterEmail: dto.email?.trim().toLowerCase() || null,
        signature: dto.signature?.trim() || null,
      },
    });
    const ref = `RP-${report.id.slice(0, 8).toUpperCase()}`;
    this.logger.warn(`public_report_received ref=${ref} kind=${dto.kind}`);

    if (isIntimate) {
      await this.email
        .sendNotice(ABUSE_EMAIL, `URGENT intimate image removal request — ${ref}`, [
          `Received: ${formatUtc(report.createdAt)}. Where the 48-hour statutory deadline applies, the clock started at receipt.`,
          `Content locator: ${report.contentUrl}`,
          `Open the admin panel → Reports to review.`,
        ])
        .catch(() => false);
    }

    if (report.reporterEmail) {
      await this.email
        .sendNotice(report.reporterEmail, `Your report has been received — ${ref}`, [
          `Your report has been received. Reference: ${ref}. We will review it under the Content Removal Policy.`,
          "Do not send further copies of suspected illegal material. For immediate danger, contact local emergency services.",
        ])
        .catch(() => false);
    }
    return { reference: ref, receivedAt: report.createdAt.toISOString() };
  }
}
