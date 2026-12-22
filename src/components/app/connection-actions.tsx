import { useQueryClient } from "@tanstack/react-query";
import { Plug, Settings2, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

type Connection = Database["public"]["Tables"]["api_connections"]["Row"];
type ConnectionInsert = Database["public"]["Tables"]["api_connections"]["Insert"];

const MODULE_OPTIONS = [
  "Google & Meta Ads",
  "Campaigns",
  "Executive Overview",
  "Social Media",
  "Website & SEO",
  "CRM & Leads",
  "Competitors",
  "AI Intelligence",
  "Content",
  "Reports",
];

const STATUS_OPTIONS = ["Demo data", "Connected", "Not connected", "Planned"];

const SYNC_OPTIONS = ["Hourly", "Daily", "Weekly", "Real-time", "On demand"];

const EMPTY_FORM = {
  provider: "",
  category: "",
  status: "Planned",
  description: "",
  accountsLinked: "1",
  syncFrequency: "Hourly",
  modules: [] as string[],
};

/**
 * Delete order that respects foreign keys (children first).
 * A table is only cleared when no other connection still feeds a module that
 * maps to it, so data shared with a remaining connection survives.
 */
const CLEANUP_ORDER = [
  "lead_activities",
  "social_posts",
  "social_account_daily",
  "social_accounts",
  "competitor_activities",
  "competitor_monthly",
  "competitors",
  "channel_daily_metrics",
  "web_daily_metrics",
  "web_pages",
  "seo_keywords",
  "ai_insights",
  "content_items",
  "reports",
  "leads",
] as const;

type CleanupTable = (typeof CLEANUP_ORDER)[number];

/** Module name -> the tables its data lives in. */
const MODULE_TABLES: Record<string, readonly CleanupTable[]> = {
  "Google & Meta Ads": ["channel_daily_metrics"],
  "Social Media": ["social_posts", "social_account_daily", "social_accounts"],
  "Website & SEO": ["web_daily_metrics", "web_pages", "seo_keywords"],
  "CRM & Leads": ["lead_activities", "leads"],
  Competitors: ["competitor_activities", "competitor_monthly", "competitors"],
  "AI Intelligence": ["ai_insights"],
  Content: ["content_items"],
  Reports: ["reports"],
};

/**
 * Make sure an `api_connections` row exists for a connector so credentials,
 * test discovery and sync all have one card to update. Returns true when a
 * new row was inserted.
 */
export async function ensureConnectionRow(input: {
  provider: string;
  category: string;
  description: string;
  modules: string[];
  sync_frequency: string;
  status?: string;
  accounts_linked?: number;
}): Promise<boolean> {
  const { data, error } = await supabase
    .from("api_connections")
    .select("id")
    .ilike("provider", input.provider)
    .order("id")
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the saved connections: ${error.message}`);
  if (data) return false;

  const payload: ConnectionInsert = {
    provider: input.provider,
    category: input.category,
    status: input.status ?? "Not connected",
    description: input.description,
    accounts_linked: input.accounts_linked ?? 0,
    sync_frequency: input.sync_frequency,
    modules: input.modules,
  };
  const { error: insertError } = await supabase.from("api_connections").insert(payload);
  if (insertError) throw new Error(insertError.message);
  return true;
}

/** Configure button for a fallback card that has no wired connector yet: seeds the row. */
export function SeedConnectionAction({
  provider,
  category,
  description,
  modules,
  syncFrequency = "Daily",
}: {
  provider: string;
  category: string;
  description: string;
  modules: string[];
  syncFrequency?: string;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  const seed = async () => {
    setBusy(true);
    try {
      await ensureConnectionRow({
        provider,
        category,
        description,
        modules,
        sync_frequency: syncFrequency,
      });
      await qc.invalidateQueries({ queryKey: ["api_connections"] });
      toast.success(`${provider} added to API connections`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add the connection");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button size="sm" variant="outline" onClick={() => void seed()} disabled={busy}>
      <Settings2 className="size-3.5" /> {busy ? "Adding…" : "Configure"}
    </Button>
  );
}

/** Always read the saved connections from the database, never from the cache. */
async function fetchAllConnections(): Promise<Connection[]> {
  const { data, error } = await supabase.from("api_connections").select("*").order("id");
  if (error) throw new Error(`Could not read the saved connections: ${error.message}`);
  return data ?? [];
}

function planCleanup(conn: Connection, allConnections: Connection[]) {
  const others = allConnections.filter((c) => c.id !== conn.id);
  // Campaigns and Executive Overview read shared plans and metrics, so they own
  // no connection data of their own: only table-backed modules can be cleared.
  const dataModules = conn.modules.filter((m) => (MODULE_TABLES[m] ?? []).length > 0);
  const clearedModules = dataModules.filter((m) => !others.some((c) => c.modules.includes(m)));
  const keptModules = dataModules.filter((m) => others.some((c) => c.modules.includes(m)));
  const tables = CLEANUP_ORDER.filter((t) =>
    clearedModules.some((m) => MODULE_TABLES[m]?.includes(t)),
  );
  return { clearedModules, keptModules, tables };
}

async function clearModuleTables(tables: readonly CleanupTable[]): Promise<number> {
  let deleted = 0;
  for (const table of CLEANUP_ORDER) {
    if (!tables.includes(table)) continue;
    const { error, count } = await supabase.from(table).delete({ count: "exact" }).gte("id", 0);
    if (error) throw new Error(`${table}: ${error.message}`);
    deleted += count ?? 0;
  }
  return deleted;
}

export function AddConnectionDialog() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);

  const ready = form.provider.trim().length >= 2 && form.modules.length > 0;

  const reset = () => {
    setForm(EMPTY_FORM);
    setError(null);
  };

  const toggleModule = (m: string) => {
    setForm((f) => ({
      ...f,
      modules: f.modules.includes(m) ? f.modules.filter((x) => x !== m) : [...f.modules, m],
    }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const payload: ConnectionInsert = {
        provider: form.provider.trim(),
        category: form.category.trim() || "Other",
        status: form.status,
        description: form.description.trim() || "Manually added connection.",
        accounts_linked: Number(form.accountsLinked) || 0,
        sync_frequency: form.syncFrequency,
        modules: form.modules,
      };
      const { error: insertErr } = await supabase.from("api_connections").insert(payload);
      if (insertErr) throw new Error(insertErr.message);
      toast.success(`${payload.provider} registered — no data was added`);
      qc.invalidateQueries({ queryKey: ["api_connections"] });
      reset();
      setOpen(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not add the connection";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <Plug /> Add connection
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add API connection</DialogTitle>
          <DialogDescription>
            Registration only: this records the data source and the modules it feeds. It does not
            create or import any data.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ac-provider">Provider</Label>
              <Input
                id="ac-provider"
                required
                minLength={2}
                value={form.provider}
                onChange={(e) => setForm({ ...form, provider: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ac-category">Category</Label>
              <Input
                id="ac-category"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                placeholder="Advertising, CRM, ..."
              />
            </div>
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ac-accounts">Accounts linked</Label>
              <Input
                id="ac-accounts"
                type="number"
                min={0}
                value={form.accountsLinked}
                onChange={(e) => setForm({ ...form, accountsLinked: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Sync frequency</Label>
              <Select
                value={form.syncFrequency}
                onValueChange={(v) => setForm({ ...form, syncFrequency: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SYNC_OPTIONS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ac-desc">Description</Label>
            <Input
              id="ac-desc"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Feeds modules</Label>
            <div className="grid grid-cols-2 gap-2 rounded-lg border border-border/70 p-3">
              {MODULE_OPTIONS.map((m) => (
                <label key={m} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={form.modules.includes(m)}
                    onCheckedChange={() => toggleModule(m)}
                  />
                  {m}
                </label>
              ))}
            </div>
          </div>
          <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">No data is created.</span> The selected
            modules keep showing what the database already holds — values appear only after real
            data is imported or a sync is set up for this source.
          </p>
          {error && (
            <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          )}
          {!ready && (
            <p className="text-xs text-muted-foreground">
              A provider name and at least one fed module are required.
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={busy || !ready}>
              {busy ? "Adding…" : "Add connection"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RemoveConnectionAction({ connection }: { connection: Connection }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      // Read every saved connection first: the cleanup decision must use the
      // database, not a possibly stale or partial query cache.
      const all = await fetchAllConnections();
      const plan = planCleanup(connection, all);
      const deleted = await clearModuleTables(plan.tables);
      const { error: delErr } = await supabase
        .from("api_connections")
        .delete()
        .eq("id", connection.id);
      if (delErr) throw new Error(delErr.message);
      const summary = [`${connection.provider} connection removed`];
      if (plan.clearedModules.length) {
        summary.push(
          `cleared ${plan.clearedModules.join(", ")}${deleted ? ` (${deleted} rows)` : ""}`,
        );
      }
      if (plan.keptModules.length) {
        summary.push(`${plan.keptModules.join(", ")} kept — still fed by another connection`);
      }
      toast.success(summary.join(" · "), { duration: 8000 });
      qc.invalidateQueries({ queryKey: ["api_connections"] });
      // Refresh every module query except the signed-in account.
      qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "me" });
      setOpen(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not remove the connection";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(null);
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs text-destructive hover:text-destructive"
        >
          <Trash2 className="size-3.5" /> Remove
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Remove {connection.provider}?</DialogTitle>
          <DialogDescription>
            The connection is deleted and the table data of every module it feeds is cleared from
            the database — except modules another connection still feeds, which keep their rows.
            This cannot be undone.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={submit} disabled={busy}>
            {busy ? "Removing…" : "Remove connection"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
