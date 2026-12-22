import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ensureConnectionRow } from "@/components/app/connection-actions";
import {
  findConnector,
  type ConnectorDefinition,
  type ConnectorId,
  type SyncFrequency,
} from "@/lib/connectors/registry";
import { getConnectorState, syncConnector, testConnector } from "@/lib/connectors.functions";
import { fmtDateTime } from "@/lib/format";

const FREQUENCIES: SyncFrequency[] = ["Daily", "Hourly", "Manual"];

type FormValues = Record<string, string> & { syncFrequency: SyncFrequency };

function CopyChip({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-6 shrink-0 px-1.5 text-muted-foreground hover:text-foreground"
      aria-label={`Copy ${value}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        } catch {
          toast.error("Copy failed — select the text and copy it manually.");
        }
      }}
    >
      {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
    </Button>
  );
}

function emptyForm(definition: ConnectorDefinition): FormValues {
  const values: FormValues = { syncFrequency: definition.defaultFrequency };
  for (const field of definition.fields) values[field.key] = field.defaultValue ?? "";
  return values;
}

function Checklist({
  definition,
  onContinue,
}: {
  definition: ConnectorDefinition;
  onContinue: () => void;
}) {
  return (
    <div className="mt-4 space-y-4">
      <Accordion
        type="multiple"
        defaultValue={definition.checklist.map((_, index) => `item-${index}`)}
      >
        {definition.checklist.map((item, index) => (
          <AccordionItem key={item.title} value={`item-${index}`}>
            <AccordionTrigger className="text-sm">{item.title}</AccordionTrigger>
            <AccordionContent className="text-sm text-muted-foreground">
              {item.body}
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>

      {definition.scopes.length > 0 && (
        <div>
          <div className="eyebrow mb-2">Required scopes / access</div>
          <ul className="divide-y divide-border/60 rounded-lg border border-border">
            {definition.scopes.map((scope) => (
              <li key={scope.label} className="flex items-start justify-between gap-3 px-3 py-2">
                <div>
                  <div className="flex items-center gap-2">
                    <code className="num text-xs text-primary">{scope.label}</code>
                    <CopyChip value={scope.label} />
                  </div>
                  <p className="text-xs text-muted-foreground">{scope.detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="space-y-1 rounded-md border border-border/70 bg-surface-2/40 px-3 py-2 text-xs text-muted-foreground">
        {definition.notes.map((note) => (
          <li key={note}>• {note}</li>
        ))}
      </ul>

      <p className="rounded-md border border-border/70 bg-surface-2/40 px-3 py-2 text-xs text-muted-foreground">
        Only administrators can run this setup. Credentials are written to{" "}
        <span className="num text-foreground">api_credentials</span> (admin-only RLS) with the
        service role and are never sent back to this browser.
      </p>

      <DialogFooter>
        <Button type="button" onClick={onContinue}>
          Continue to credentials
        </Button>
      </DialogFooter>
    </div>
  );
}

export function ConnectorDialog({ definition }: { definition: ConnectorDefinition }) {
  const qc = useQueryClient();
  const stateFn = useServerFn(getConnectorState);
  const testFn = useServerFn(testConnector);
  const syncFn = useServerFn(syncConnector);

  type TestResult = Awaited<ReturnType<typeof testFn>>;

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("checklist");
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [seeded, setSeeded] = useState(false);
  const [form, setForm] = useState<FormValues>(() => emptyForm(definition));
  const [result, setResult] = useState<TestResult | null>(null);

  const state = useQuery({
    queryKey: ["connector_state", definition.id],
    enabled: open,
    queryFn: () => stateFn({ data: { provider: definition.id } }),
  });

  useEffect(() => {
    if (!open) {
      setSeeded(false);
      return;
    }
    const saved = state.data;
    if (seeded || !saved) return;
    const next = emptyForm(definition);
    for (const field of definition.fields) {
      const value = saved.config[field.key];
      if (field.secret) {
        next[field.key] = "";
      } else if (typeof value === "string" && value) {
        next[field.key] = value;
      }
    }
    next.syncFrequency = saved.syncFrequency;
    setForm(next);
    setSeeded(true);
  }, [open, seeded, state.data, definition]);

  const test = useMutation({
    mutationFn: () => {
      const config: Record<string, string> = {};
      for (const field of definition.fields) {
        const value = form[field.key]?.trim();
        if (value) config[field.key] = value;
      }
      config["syncFrequency"] = form.syncFrequency;
      return testFn({ data: { provider: definition.id, config } });
    },
    onSuccess: (res) => {
      setResult(res);
      if (res.ok) {
        toast.success(res.message, { duration: 7000 });
        qc.invalidateQueries({ queryKey: ["api_connections"] });
        qc.invalidateQueries({ queryKey: ["connector_state", definition.id] });
      } else {
        toast.error(res.error ?? "Connection failed", { duration: 12000 });
      }
    },
    onError: (err) => toast.error(err.message, { duration: 12000 }),
  });

  const sync = useMutation({
    mutationFn: () => syncFn({ data: { provider: definition.id } }),
    onSuccess: (summary) => {
      toast.success(
        `${summary.label} sync complete — ${summary.totalRows} row${summary.totalRows === 1 ? "" : "s"} written`,
        { duration: 9000 },
      );
      if (summary.notes.length) toast.info(summary.notes.join(" · "), { duration: 12000 });
      if (summary.warnings.length) toast.warning(summary.warnings.join(" · "), { duration: 14000 });
      qc.invalidateQueries({ queryKey: ["api_connections"] });
      qc.invalidateQueries({ queryKey: ["connector_state", definition.id] });
      qc.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "me" });
    },
    onError: (err) => toast.error(err.message, { duration: 14000 }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (test.isPending) return;
    test.mutate();
  };

  const saved = state.data;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          // Clicking Configure auto-seeds the provider into api_connections so
          // credentials, test discovery and sync have a row to update.
          void ensureConnectionRow({
            provider: definition.provider,
            category: definition.category,
            description: definition.description,
            modules: definition.modules,
            sync_frequency: definition.defaultFrequency,
          })
            .then(() => qc.invalidateQueries({ queryKey: ["api_connections"] }))
            .catch(() => undefined);
        } else {
          setResult(null);
          setForm(emptyForm(definition));
          setRevealed({});
          setSeeded(false);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Settings2 /> Configure
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{definition.name} connector</DialogTitle>
          <DialogDescription>{definition.description}</DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="checklist">Pre-Connection Checklist</TabsTrigger>
            <TabsTrigger value="credentials">Credentials &amp; Setup</TabsTrigger>
          </TabsList>

          <TabsContent value="checklist">
            <Checklist definition={definition} onContinue={() => setTab("credentials")} />
          </TabsContent>

          <TabsContent value="credentials">
            <form onSubmit={submit} className="mt-4 space-y-3">
              {saved?.error && (
                <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {saved.error}
                </p>
              )}

              {saved && saved.missingColumns.length > 0 && (
                <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                  <span className="font-medium text-foreground">api_credentials is missing:</span>{" "}
                  <code className="num">{saved.missingColumns.join(", ")}</code>. Add{" "}
                  {saved.missingColumns.length === 1 ? "it" : "them"} in Supabase and reload — the
                  connector stores its settings there.
                </p>
              )}

              {saved && (
                <p className="rounded-md border border-border/70 bg-surface-2/40 px-3 py-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {saved.configured ? "Saved credentials found" : "Not configured yet"}
                  </span>{" "}
                  · status{" "}
                  <span className="text-foreground">{saved.testStatus ?? "not tested"}</span> · last
                  tested {saved.lastTestedAt ? fmtDateTime(saved.lastTestedAt) : "never"} · last
                  sync {saved.lastSyncAt ? fmtDateTime(saved.lastSyncAt) : "never"}
                  {saved.testMessage ? ` · ${saved.testMessage}` : ""}
                </p>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                {definition.fields.map((field) => {
                  const secret = Boolean(field.secret);
                  const alreadySaved = secret && Boolean(saved?.secretsSaved[field.key]);
                  return (
                    <div
                      key={field.key}
                      className={secret || field.help ? "space-y-1.5 sm:col-span-2" : "space-y-1.5"}
                    >
                      <Label htmlFor={`${definition.id}-${field.key}`}>
                        {field.label}
                        {field.optional ? " (optional)" : ""}
                      </Label>
                      <div className="relative">
                        <Input
                          id={`${definition.id}-${field.key}`}
                          type={secret && !revealed[field.key] ? "password" : "text"}
                          autoComplete="off"
                          spellCheck={false}
                          className={secret ? "pr-10 font-mono text-xs" : "text-xs"}
                          placeholder={
                            alreadySaved
                              ? "Saved — leave blank to keep the current value"
                              : field.placeholder
                          }
                          value={form[field.key] ?? ""}
                          onChange={(event) =>
                            setForm((current) => ({ ...current, [field.key]: event.target.value }))
                          }
                        />
                        {secret && (
                          <button
                            type="button"
                            onClick={() =>
                              setRevealed((current) => ({
                                ...current,
                                [field.key]: !current[field.key],
                              }))
                            }
                            className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1.5 text-muted-foreground hover:text-foreground"
                            aria-label={
                              revealed[field.key] ? `Hide ${field.label}` : `Show ${field.label}`
                            }
                          >
                            {revealed[field.key] ? (
                              <EyeOff className="size-4" />
                            ) : (
                              <Eye className="size-4" />
                            )}
                          </button>
                        )}
                      </div>
                      {field.help && <p className="text-xs text-muted-foreground">{field.help}</p>}
                    </div>
                  );
                })}

                <div className="space-y-1.5">
                  <Label>Sync frequency</Label>
                  <Select
                    value={form.syncFrequency}
                    onValueChange={(value) =>
                      setForm((current) => ({ ...current, syncFrequency: value as SyncFrequency }))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {FREQUENCIES.map((frequency) => (
                        <SelectItem key={frequency} value={frequency}>
                          {frequency}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <p className="rounded-md border border-border/70 bg-surface-2/40 px-3 py-2 text-xs text-muted-foreground">
                Testing saves the credentials with a real test status and marks the connection
                Connected when the provider answers. Blank secret fields keep the saved value.
              </p>

              {result && !result.ok && (
                <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {result.error}
                </p>
              )}

              {result && result.ok && (
                <div className="space-y-3 rounded-lg border border-success/40 bg-success/10 p-3">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <CheckCircle2 className="size-4 text-success" /> {result.message}
                  </div>
                  {result.avatarDataUrl && (
                    <img
                      src={result.avatarDataUrl}
                      alt="Profile avatar, served through this dashboard"
                      className="size-12 rounded-full border border-border"
                    />
                  )}
                  <div className="flex flex-wrap gap-1">
                    {result.details.map((detail) => (
                      <Badge
                        key={detail.label}
                        variant="muted"
                        className="rounded-full text-[10px]"
                      >
                        {detail.label}: {detail.value}
                      </Badge>
                    ))}
                  </div>
                  <ul className="space-y-1">
                    {result.checks.map((check) => (
                      <li key={check.label} className="flex items-start gap-2 text-xs">
                        {check.ok ? (
                          <Check className="mt-0.5 size-3.5 shrink-0 text-success" />
                        ) : (
                          <X className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                        )}
                        <span>
                          <span className="text-foreground">{check.label}</span>{" "}
                          <span className="text-muted-foreground">— {check.detail}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {result.warnings.length > 0 && (
                    <ul className="space-y-1 border-t border-success/30 pt-2 text-xs text-warning">
                      {result.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {result?.credentialsWarning && (
                <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                  {result.credentialsWarning}
                </p>
              )}

              <DialogFooter className="gap-2">
                <Button type="button" variant="outline" onClick={() => setTab("checklist")}>
                  Back to checklist
                </Button>
                <Button type="submit" disabled={test.isPending}>
                  {test.isPending ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
                  {test.isPending ? "Testing…" : "Test Connection"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => sync.mutate()}
                  disabled={sync.isPending || !saved?.configured}
                >
                  {sync.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                  {sync.isPending ? "Syncing…" : "Sync Now"}
                </Button>
              </DialogFooter>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

export function ConnectorSyncButton({ id }: { id: ConnectorId }) {
  const qc = useQueryClient();
  const syncFn = useServerFn(syncConnector);

  const sync = useMutation({
    mutationFn: () => syncFn({ data: { provider: id } }),
    onSuccess: (summary) => {
      toast.success(
        `${summary.label} sync complete — ${summary.totalRows} row${summary.totalRows === 1 ? "" : "s"} written`,
        { duration: 9000 },
      );
      if (summary.notes.length) toast.info(summary.notes.join(" · "), { duration: 12000 });
      if (summary.warnings.length) toast.warning(summary.warnings.join(" · "), { duration: 14000 });
      qc.invalidateQueries({ queryKey: ["api_connections"] });
      qc.invalidateQueries({ queryKey: ["connector_state", id] });
      qc.invalidateQueries({ predicate: (query) => query.queryKey[0] !== "me" });
    },
    onError: (err) => toast.error(err.message, { duration: 14000 }),
  });

  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => sync.mutate()}
      disabled={sync.isPending}
      title="Pull this provider's last 30 days into the dashboard"
    >
      {sync.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      {sync.isPending ? "Syncing…" : "Sync Now"}
    </Button>
  );
}

/** Configure + Sync for one provider card. Renders nothing for unwired cards. */
export function ConnectorActions({ provider }: { provider: string }) {
  const definition = findConnector(provider);
  if (!definition) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ConnectorSyncButton id={definition.id} />
      <ConnectorDialog definition={definition} />
    </div>
  );
}
