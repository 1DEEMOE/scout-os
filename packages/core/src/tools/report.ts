import { z } from "zod";
import { withTenant } from "@wos/db";
import { AppError } from "../errors";
import { ToolError, type ToolDefinition, type ToolRegistry } from "../engine/tools";
import { releaseMonthlyReport, REPORT_EMAIL_TOOL } from "../reports/monthly";

/**
 * Sends the monthly results email. The approvals engine only runs this after
 * a person releases the approval created by queueMonthlyReportEmail.
 */
export function reportTools(): ToolDefinition[] {
  const send: ToolDefinition<{ period: string }, { sent: boolean; mock: boolean }> = {
    name: REPORT_EMAIL_TOOL,
    description: "Email the owner the monthly results. Runs only after a person approves it.",
    tier: 2,
    args: z.object({ period: z.string().regex(/^\d{4}-\d{2}$/) }),
    output: z.object({ sent: z.boolean(), mock: z.boolean() }),
    summarize: (a) => `Email the ${a.period} results to the owner`,
    async execute(ctx, a) {
      try {
        return await withTenant(ctx.tenantId, (tx) => releaseMonthlyReport(tx, ctx.tenantId, a.period));
      } catch (err) {
        if (err instanceof AppError) throw new ToolError(err.message, false, err.code);
        throw err;
      }
    },
  };
  return [send];
}

export function registerReportTools(registry: ToolRegistry): void {
  registry.register(...reportTools());
}
