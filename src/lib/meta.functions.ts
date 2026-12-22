import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireRole } from "@/lib/user-admin.server";

const syncFrequencyEnum = z.enum(["Daily", "Hourly", "Manual"]);

const metaObjectId = z
  .string()
  .trim()
  .regex(/^\d{5,30}$/, "Use the numeric Meta object ID only.");

const testInput = z.object({
  accessToken: z.string().trim().max(2000).optional(),
  adAccountId: z.string().trim().max(60).optional(),
  pageId: metaObjectId.optional(),
  instagramAccountId: metaObjectId.optional(),
  syncFrequency: syncFrequencyEnum.optional(),
});

const syncInput = z.object({
  provider: z.literal("meta").optional(),
});

/**
 * Admin-only: verify a Meta token and discover the Pages, Instagram Business
 * profiles and ad account it can reach. On success the credentials are saved in
 * `api_credentials` with test_status = 'valid' and the connection is marked
 * Connected; on failure Meta's exact message is returned unchanged.
 */
export const testMetaConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => testInput.parse(data ?? {}))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can configure API connections.",
    );

    const { testMetaConnectionInternal } = await import("@/lib/meta-sync.server");
    return testMetaConnectionInternal({
      ...(data.accessToken ? { accessToken: data.accessToken } : {}),
      ...(data.adAccountId ? { adAccountId: data.adAccountId } : {}),
      ...(data.pageId ? { pageId: data.pageId } : {}),
      ...(data.instagramAccountId ? { instagramAccountId: data.instagramAccountId } : {}),
      ...(data.syncFrequency ? { syncFrequency: data.syncFrequency } : {}),
    });
  });

/**
 * Admin-only: pull the last 30 days from Meta into the module tables
 * (organic social, Meta Ads spend and Instant Form leads) and stamp the
 * connection's last_sync_at.
 */
export const syncMetaData = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => syncInput.parse(data ?? {}))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can sync API connections.",
    );
    if (data.provider && data.provider !== "meta") {
      throw new Error("Only the Meta provider is supported here.");
    }

    const { syncMetaDataInternal } = await import("@/lib/meta-sync.server");
    return syncMetaDataInternal();
  });

/** Admin-only: saved Meta setup without ever returning the access token. */
export const getMetaConnectionState = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can view API credentials.",
    );

    const { getMetaConnectionStateInternal } = await import("@/lib/meta-sync.server");
    return getMetaConnectionStateInternal();
  });
