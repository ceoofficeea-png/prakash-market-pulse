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

import { ensureConnectionRow } from "@/components/app/connection-actions";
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
import { fmtDateTime } from "@/lib/format";
import { getMetaConnectionState, syncMetaData, testMetaConnection } from "@/lib/meta.functions";

const REQUIRED_PERMISSIONS = [
  { scope: "pages_show_list", why: "List the Facebook Pages the system user manages." },
  { scope: "pages_read_engagement", why: "Page reach, impressions and follower growth." },
  { scope: "instagram_basic", why: "Detect the connected Instagram Business profile." },
  { scope: "instagram_manage_insights", why: "Instagram posts, reels and engagement stats." },
  { scope: "ads_read", why: "Meta Marketing API ad spend, clicks and impressions." },
  { scope: "leads_retrieval", why: "Meta Instant Form lead capture." },
];

const SYNC_FREQUENCIES = ["Daily", "Hourly", "Manual"] as const;
type SyncFrequency = (typeof SYNC_FREQUENCIES)[number];

const EMPTY_FORM = {
  accessToken: "",
  adAccountId: "",
  pageId: "",
  instagramAccountId: "",
  syncFrequency: "Daily" as SyncFrequency,
};

function CopyButton({ value }: { value: string }) {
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

function PreConnectionChecklist({ onContinue }: { onContinue: () => void }) {
  return (
    <div className="mt-4 space-y-4">
      <div className="rounded-lg border border-border bg-surface-2/40 p-3">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck className="size-4 text-primary" /> Meta Developer App
        </div>
        <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
          <li>
            App type: <span className="text-foreground">Business</span> — not Consumer.
          </li>
          <li>
            Add the <span className="text-foreground">Marketing API</span> product and{" "}
            <span className="text-foreground">Facebook Login for Business</span>.
          </li>
          <li>
            In Business Manager, assign the system user the Page, the Instagram Business account and
            the ad account.
          </li>
        </ul>
      </div>

      <div>
        <div className="eyebrow mb-2">Required permissions</div>
        <ul className="divide-y divide-border/60 rounded-lg border border-border">
          {REQUIRED_PERMISSIONS.map((permission) => (
            <li key={permission.scope} className="flex items-start justify-between gap-3 px-3 py-2">
              <div>
                <div className="flex items-center gap-2">
                  <code className="num text-xs text-primary">{permission.scope}</code>
                  <CopyButton value={permission.scope} />
                </div>
                <p className="text-xs text-muted-foreground">{permission.why}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-border p-3">
          <div className="eyebrow mb-1">Token type</div>
          <p className="text-sm text-foreground">System User Token (never-expiring)</p>
          <p className="text-xs text-muted-foreground">
            Preferred for a server sync. Otherwise use a Long-Lived Token, which expires after 60
            days and must be replaced here.
          </p>
        </div>
        <div className="rounded-lg border border-border p-3">
          <div className="eyebrow mb-2">Required IDs</div>
          <ul className="space-y-1 text-xs text-muted-foreground">
            <li>
              Ad account <code className="num text-primary">act_1234567890</code>
            </li>
            <li>Facebook Page ID</li>
            <li>Instagram Business Account ID</li>
          </ul>
        </div>
      </div>

      <p className="rounded-md border border-border/70 bg-surface-2/40 px-3 py-2 text-xs text-muted-foreground">
        Only administrators can run this setup. The token is written to{" "}
        <span className="num text-foreground">api_credentials</span> (admin-only RLS) and is never
        sent back to the browser.
      </p>

      <DialogFooter>
        <Button type="button" onClick={onContinue}>
          Continue to credentials
        </Button>
      </DialogFooter>
    </div>
  );
}

export function MetaConnectDialog({ provider }: { provider: string }) {
  const qc = useQueryClient();
  const stateFn = useServerFn(getMetaConnectionState);
  const testFn = useServerFn(testMetaConnection);

  type TestResult = Awaited<ReturnType<typeof testFn>>;

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("checklist");
  const [reveal, setReveal] = useState(false);
  const [seeded, setSeeded] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [result, setResult] = useState<TestResult | null>(null);

  const state = useQuery({
    queryKey: ["meta_connection"],
    enabled: open,
    queryFn: () => stateFn(),
  });

  useEffect(() => {
    if (!open) {
      setSeeded(false);
      return;
    }
    const saved = state.data;
    if (seeded || !saved) return;
    setForm({
      accessToken: "",
      adAccountId: saved.adAccountId ?? "",
      pageId: saved.pageId ?? "",
      instagramAccountId: saved.instagramAccountId ?? "",
      syncFrequency: (SYNC_FREQUENCIES as readonly string[]).includes(saved.syncFrequency)
        ? (saved.syncFrequency as SyncFrequency)
        : "Daily",
    });
    setSeeded(true);
  }, [open, seeded, state.data]);

  const test = useMutation({
    mutationFn: async () => {
      const token = form.accessToken.trim();
      const pageId = form.pageId.trim();
      const instagramAccountId = form.instagramAccountId.trim();
      return testFn({
        data: {
          adAccountId: form.adAccountId.trim(),
          syncFrequency: form.syncFrequency,
          ...(token ? { accessToken: token } : {}),
          ...(pageId ? { pageId } : {}),
          ...(instagramAccountId ? { instagramAccountId } : {}),
        },
      });
    },
    onSuccess: (res) => {
      setResult(res);
      if (res.ok) {
        toast.success(res.message, { duration: 7000 });
        qc.invalidateQueries({ queryKey: ["api_connections"] });
        qc.invalidateQueries({ queryKey: ["meta_connection"] });
      } else {
        toast.error(res.error, { duration: 12000 });
      }
    },
    onError: (err) => toast.error(err.message, { duration: 12000 }),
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
          // Clicking Configure auto-seeds Meta Business Suite into api_connections.
          void ensureConnectionRow({
            provider,
            category: "Advertising",
            description: "Facebook Pages, Instagram Business and Meta Ads from one Business app.",
            modules: ["Google & Meta Ads", "Social Media", "CRM & Leads", "Executive Overview"],
            sync_frequency: "Daily",
          })
            .then(() => qc.invalidateQueries({ queryKey: ["api_connections"] }))
            .catch(() => undefined);
        } else {
          // Never keep a typed token or a stale test result in memory once the
          // dialog is closed; reopening seeds from the saved row instead.
          setResult(null);
          setForm(EMPTY_FORM);
          setReveal(false);
          setSeeded(false);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Settings2 /> Configure / Connect
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{provider} connector</DialogTitle>
          <DialogDescription>
            Facebook Pages, Instagram Business and Meta Ads from one Business app. Test once, then
            sync real data into Social, Ads, Campaigns, CRM and the Executive overview.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="checklist">Pre-Connection Checklist</TabsTrigger>
            <TabsTrigger value="credentials">Credentials &amp; Setup</TabsTrigger>
          </TabsList>

          <TabsContent value="checklist">
            <PreConnectionChecklist onContinue={() => setTab("credentials")} />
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
                  <span className="font-medium text-foreground">
                    api_credentials is missing{" "}
                    {saved.missingColumns.length === 1 ? "a column" : "columns"}:
                  </span>{" "}
                  <code className="num">{saved.missingColumns.join(", ")}</code>. Add{" "}
                  {saved.missingColumns.length === 1 ? "it" : "them"} in Supabase (Table Editor or
                  SQL Editor) and reload — the connector cannot save or report Meta settings without
                  {saved.missingColumns.length === 1 ? " it" : " them"}.
                </p>
              )}

              {saved?.configured && (
                <p className="rounded-md border border-border/70 bg-surface-2/40 px-3 py-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">Saved credentials found</span> ·
                  status <span className="text-foreground">{saved.testStatus ?? "not tested"}</span>{" "}
                  · last tested {saved.lastTestedAt ? fmtDateTime(saved.lastTestedAt) : "never"} ·
                  last sync {saved.lastSyncAt ? fmtDateTime(saved.lastSyncAt) : "never"}
                </p>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="meta-token">Access token</Label>
                <div className="relative">
                  <Input
                    id="meta-token"
                    type={reveal ? "text" : "password"}
                    autoComplete="off"
                    spellCheck={false}
                    className="pr-10 font-mono text-xs"
                    placeholder={
                      saved?.configured ? "Saved — leave blank to keep the current token" : "EAAG…"
                    }
                    value={form.accessToken}
                    onChange={(event) => setForm({ ...form, accessToken: event.target.value })}
                  />
                  <button
                    type="button"
                    onClick={() => setReveal((value) => !value)}
                    className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1.5 text-muted-foreground hover:text-foreground"
                    aria-label={reveal ? "Hide access token" : "Show access token"}
                  >
                    {reveal ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="meta-ad-account">Meta Ad Account ID</Label>
                  <Input
                    id="meta-ad-account"
                    className="num text-xs"
                    placeholder="act_1234567890"
                    value={form.adAccountId}
                    onChange={(event) => setForm({ ...form, adAccountId: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Sync frequency</Label>
                  <Select
                    value={form.syncFrequency}
                    onValueChange={(value) =>
                      setForm({ ...form, syncFrequency: value as SyncFrequency })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SYNC_FREQUENCIES.map((frequency) => (
                        <SelectItem key={frequency} value={frequency}>
                          {frequency}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="meta-page">Facebook Page ID (optional)</Label>
                  <Input
                    id="meta-page"
                    className="num text-xs"
                    placeholder="Auto-detect from the token"
                    value={form.pageId}
                    onChange={(event) => setForm({ ...form, pageId: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="meta-ig">Instagram Account ID (optional)</Label>
                  <Input
                    id="meta-ig"
                    className="num text-xs"
                    placeholder="Auto-detect from the Page"
                    value={form.instagramAccountId}
                    onChange={(event) =>
                      setForm({ ...form, instagramAccountId: event.target.value })
                    }
                  />
                </div>
              </div>

              <p className="rounded-md border border-border/70 bg-surface-2/40 px-3 py-2 text-xs text-muted-foreground">
                Testing saves the credentials with{" "}
                <span className="num text-foreground">test_status = valid</span> and marks the
                connection Connected. Page and Instagram IDs can stay blank — they are discovered
                from the token.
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
                  <div className="flex flex-wrap gap-1">
                    {result.discovery.pages.map((page) => (
                      <Badge key={page.id} variant="muted" className="rounded-full text-[10px]">
                        Facebook · {page.name}
                      </Badge>
                    ))}
                    {result.discovery.instagram.map((instagram) => (
                      <Badge
                        key={instagram.id}
                        variant="muted"
                        className="rounded-full text-[10px]"
                      >
                        Instagram · {instagram.username ? `@${instagram.username}` : instagram.id}
                      </Badge>
                    ))}
                    {result.discovery.adAccount && (
                      <Badge variant="muted" className="rounded-full text-[10px]">
                        Ads · {result.discovery.adAccount.name}
                      </Badge>
                    )}
                  </div>
                  <ul className="space-y-1">
                    {result.discovery.permissions.map((permission) => (
                      <li key={permission.key} className="flex items-start gap-2 text-xs">
                        {permission.ok ? (
                          <Check className="mt-0.5 size-3.5 shrink-0 text-success" />
                        ) : (
                          <X className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                        )}
                        <span>
                          <code className="num text-foreground">{permission.label}</code>{" "}
                          <span className="text-muted-foreground">— {permission.detail}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {result.discovery.warnings.length > 0 && (
                    <ul className="space-y-1 border-t border-success/30 pt-2 text-xs text-warning">
                      {result.discovery.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {result && result.ok && result.credentialsWarning && (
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
                  {test.isPending ? "Testing & discovering…" : "Test Connection & Discover"}
                </Button>
              </DialogFooter>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

export function MetaSyncButton({ label = "Sync Now" }: { label?: string }) {
  const qc = useQueryClient();
  const syncFn = useServerFn(syncMetaData);

  const sync = useMutation({
    mutationFn: () => syncFn({ data: { provider: "meta" } }),
    onSuccess: (summary) => {
      const parts = [
        `${summary.pages} page${summary.pages === 1 ? "" : "s"}`,
        `${summary.instagramAccounts} Instagram`,
        `${summary.posts} posts`,
        `${summary.dailyRows} social days`,
        `${summary.adRows} ad days`,
        `${summary.leads} new lead${summary.leads === 1 ? "" : "s"}`,
      ];
      toast.success(`Meta sync complete — ${parts.join(" · ")}`, { duration: 9000 });
      if (summary.warnings.length > 0) {
        toast.warning(summary.warnings.join(" · "), { duration: 14000 });
      }
      qc.invalidateQueries({ queryKey: ["api_connections"] });
      qc.invalidateQueries({ queryKey: ["meta_connection"] });
      // Refresh every module query except the signed-in account.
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
      title="Pull Facebook, Instagram, Meta Ads and Instant Form leads into the dashboard"
    >
      {sync.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      {sync.isPending ? "Syncing…" : label}
    </Button>
  );
}

export function MetaConnectorActions({ provider }: { provider: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <MetaSyncButton />
      <MetaConnectDialog provider={provider} />
    </div>
  );
}
