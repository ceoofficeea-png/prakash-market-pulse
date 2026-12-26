import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { importMarketingWorkbook } from "@/lib/excel-import.server";

const sheetInput = z.object({
  name: z.string().min(1).max(120),
  rows: z.array(z.record(z.string(), z.unknown())).max(20_000),
});

const importInput = z.object({
  sheets: z.array(sheetInput).min(1).max(100),
  fileName: z.string().max(200).optional(),
  fileChecksum: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  fileSize: z.number().int().nonnegative().optional(),
});

/**
 * Import a parsed marketing workbook into the shared tables.
 * The caller must be signed in and hold the Excel upload right: an admin role
 * or the ticketed `can_upload_excel` flag, checked by `can_user_upload_excel()`.
 */
export const importMarketingExcelData = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => importInput.parse(data))
  .handler(async ({ data, context }) => {
    const { data: allowed, error } = await context.supabase.rpc("can_user_upload_excel");
    let permitted = !error && allowed === true;

    // Fallback for a database whose RPC is not deployed yet: same rule, read
    // directly with the caller's own session.
    if (!permitted) {
      const { data: roles } = await context.supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", context.userId);
      if ((roles ?? []).some((r) => r.role === "admin" || r.role === "superuser")) {
        permitted = true;
      } else {
        const { data: access } = await context.supabase
          .from("user_module_access")
          .select("can_upload_excel")
          .eq("user_id", context.userId)
          .maybeSingle();
        permitted = access?.can_upload_excel === true;
      }
    }

    if (!permitted) {
      throw new Error(
        "You do not have permission to upload Excel data. Ask an administrator to grant the upload access.",
      );
    }

    return importMarketingWorkbook(data.sheets, {
      fileName: data.fileName,
      importedBy: context.userId,
      fileChecksum: data.fileChecksum,
      fileSize: data.fileSize,
    });
  });
