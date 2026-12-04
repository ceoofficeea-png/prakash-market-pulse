import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  CONNECTOR_IDS,
  isAllowedConnectorConfigKey,
  type ConnectorId,
} from "@/lib/connectors/registry";
import { requireRole } from "@/lib/user-admin.server";

const providerEnum = z.enum(CONNECTOR_IDS);

/** Browser input: masked fields may be blank, strings only, bounded. */
const configSchema = z.record(z.string().max(4000)).default({});

const testInput = z.object({
  provider: providerEnum,
  config: configSchema,
}).superRefine(({ provider, config }, context) => {
  for (const [key, value] of Object.entries(config)) {
    if (!isAllowedConnectorConfigKey(provider, key)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["config", key],
        message: "This setting is not supported for the selected connection.",
      });
    } else if (
      key === "syncFrequency" &&
      value !== "Daily" && value !== "Hourly" && value !== "Manual"
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["config", key],
        message: "Choose a supported sync frequency.",
      });
    }
  }
});

const syncInput = z.object({
  provider: providerEnum,
});

const stateInput = z.object({
  provider: providerEnum,
});

const ADMIN_ONLY = "Only administrators can configure API connections.";

async function assertAdmin(context: Parameters<typeof requireRole>[0], userId: string) {
  await requireRole(context, userId, ["admin"], ADMIN_ONLY);
}

/**
 * Admin-only: validate a provider's credentials against its API, save them in
 * `api_credentials` with the real test status, and mark the card Connected when
 * the provider answers.
 */
export const testConnector = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => testInput.parse(data ?? {}))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { testConnectorInternal } = await import("@/lib/connectors/index.server");
    return testConnectorInternal(data.provider as ConnectorId, data.config);
  });

/**
 * Admin-only: pull the provider's last 30 days into the module tables. Every
 * write replaces its own date window, so repeat syncs never duplicate rows.
 */
export const syncConnector = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => syncInput.parse(data ?? {}))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { syncConnectorInternal } = await import("@/lib/connectors/index.server");
    return syncConnectorInternal(data.provider as ConnectorId);
  });

/** Admin-only: saved setup for one provider, without any secret value. */
export const getConnectorState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => stateInput.parse(data ?? {}))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { getConnectorStateInternal } = await import("@/lib/connectors/index.server");
    return getConnectorStateInternal(data.provider as ConnectorId);
  });
