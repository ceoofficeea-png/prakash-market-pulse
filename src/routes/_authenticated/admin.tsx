import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Database, FileSpreadsheet, Plug, RotateCcw, ShieldCheck, Users } from "lucide-react";
import { toast } from "sonner";

import { AddUserDialog } from "@/components/app/add-user-dialog";
import { AddTeammateDialog } from "@/components/app/team-actions";
import {
  AddConnectionDialog,
  RemoveConnectionAction,
  SeedConnectionAction,
} from "@/components/app/connection-actions";
import { ConnectorActions } from "@/components/app/connector-dialog";
import { findConnector } from "@/lib/connectors/registry";
import { DataTable } from "@/components/app/data-table";
import { ExcelImportPanel, WorkbookRowsViewer } from "@/components/app/excel-import";
import { KpiCard } from "@/components/app/kpi-card";
import { MetaConnectorActions } from "@/components/app/meta-connector";
import { ModuleAccessDialog } from "@/components/app/module-access";
import { KpiGrid, NoAccess, PageHeader } from "@/components/app/page";
import { ChangeMyPasswordCard, ResetPasswordDialog } from "@/components/app/password-actions";
import { StatusBadge } from "@/components/app/status-badge";
import {
  ACCOUNT_STATUSES,
  AccountStatusAction,
  DeleteUserAction,
  EditUserDetailsDialog,
  EndSessionAction,
  type AccountStatus,
} from "@/components/app/user-admin-actions";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import { listUserAccess, updateTeamUserRole } from "@/lib/admin-users.functions";
import { useConnections, useCurrentUser } from "@/lib/api";
import { fmtDate, fmtDateTime, initials } from "@/lib/format";
import {
  GRANTABLE_MODULES,
  can,
  canUploadExcel,
  primaryRole,
  ROLES,
  type AppRole,
} from "@/lib/permissions";

export const Route = createFileRoute("/_authenticated/admin")({
  head: () => ({
    meta: [
      { title: "Administration \u2014 Prakash Pump" },
      {
        name: "description",
        content: "Administration analytics and records for the Prakash Pump marketing team.",
      },
      { property: "og:title", content: "Administration \u2014 Prakash Pump" },
      {
        property: "og:description",
        content: "Administration analytics and records for the Prakash Pump marketing team.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: AdminPage,
});

const MATRIX: { area: string; roles: AppRole[] }[] = [
  { area: "View all dashboards & reports", roles: ["admin", "manager", "analyst", "viewer"] },
  { area: "Work leads, content & AI insights", roles: ["admin", "manager", "analyst"] },
  { area: "Create campaigns, tasks, reports & social", roles: ["admin", "manager"] },
  { area: "Manage users, roles & API connections", roles: ["admin"] },
];

type StandardConnection = {
  provider: string;
  category: string;
  description: string;
  sync_frequency: string;
  modules: string[];
};

/** Shown when `api_connections` is empty, so every standard source has a card. */
const STANDARD_CONNECTIONS: StandardConnection[] = [
  {
    provider: "Meta Business Suite",
    category: "Advertising",
    description: "Facebook Pages, Instagram Business and Meta Ads from one Business app.",
    sync_frequency: "Daily",
    modules: ["Google & Meta Ads", "Social Media", "CRM & Leads", "Executive Overview"],
  },
  {
    provider: "Google Ads",
    category: "Advertising",
    description: "Campaign spend, impressions, clicks, CPC and conversions from Google Ads.",
    sync_frequency: "Hourly",
    modules: ["Google & Meta Ads", "Campaigns", "Executive Overview"],
  },
  {
    provider: "Google Analytics 4",
    category: "Web Analytics",
    description: "Daily users, sessions, pageviews, bounce rate and landing pages from GA4.",
    sync_frequency: "Hourly",
    modules: ["Website & SEO", "Executive Overview"],
  },
  {
    provider: "YouTube",
    category: "Social",
    description: "Channel subscribers and views, daily view deltas and recent videos.",
    sync_frequency: "Daily",
    modules: ["Social Media"],
  },
  {
    provider: "WhatsApp Business",
    category: "CRM",
    description: "Conversation volume and pump inquiry conversations from the Cloud API.",
    sync_frequency: "Daily",
    modules: ["CRM & Leads", "Social Media"],
  },
  {
    provider: "Prakash Pump Website",
    category: "Web Analytics",
    description: "Direct telemetry from prakashpump.com: traffic, pages and inquiries.",
    sync_frequency: "Hourly",
    modules: ["Website & SEO", "CRM & Leads"],
  },
  {
    provider: "Snapchat",
    category: "Social",
    description: "Snap Ads spend, impressions and swipe-ups, plus profile reach.",
    sync_frequency: "Daily",
    modules: ["Social Media", "Google & Meta Ads"],
  },
  {
    provider: "X",
    category: "Social",
    description: "Follower count, recent post impressions, likes and reposts.",
    sync_frequency: "Daily",
    modules: ["Social Media"],
  },
  {
    provider: "TikTok",
    category: "Social",
    description: "Profile followers, profile views and video engagement.",
    sync_frequency: "Daily",
    modules: ["Social Media"],
  },
  {
    provider: "Google Search Console",
    category: "SEO",
    description: "Search queries, impressions and rankings from Search Console.",
    sync_frequency: "Daily",
    modules: ["Website & SEO"],
  },
];

const TABLES = [
  ["countries", "Markets & market intelligence"],
  ["products", "Product lines"],
  ["campaigns", "Campaign plans and budgets"],
  ["channel_daily_metrics", "Daily paid media by campaign × country × platform"],
  ["social_accounts / social_posts / social_account_daily", "Social audiences and posts"],
  ["web_daily_metrics / web_pages / seo_keywords", "Website traffic and SEO"],
  ["content_items", "Content pipeline"],
  ["leads / lead_activities", "CRM leads and activity"],
  ["competitors / competitor_monthly / competitor_activities", "Competitive intelligence"],
  ["team_members / team_tasks / team_monthly_kpis", "Team and performance"],
  ["ai_insights", "AI recommendations"],
  ["reports", "Report schedules"],
  ["api_connections", "Integrations"],
  [
    "workbook_imports / workbook_import_rows",
    "Full imported workbook data by sheet and API-style fields",
  ],
];

function AdminPage() {
  const me = useCurrentUser();
  const qc = useQueryClient();
  const connections = useConnections();
  const isSuperuser = me.data?.isSuperuser === true;
  const isAdmin = can(me.data?.roles ?? [], "admin.access") || isSuperuser;
  // The Data Import tab needs the ticketed flag; admins always hold it.
  const canImport =
    canUploadExcel(me.data?.roles ?? [], me.data?.canUploadExcel === true) || isSuperuser;

  const listAccess = useServerFn(listUserAccess);
  const changeRole = useServerFn(updateTeamUserRole);

  const users = useQuery({
    queryKey: ["admin-users"],
    enabled: isAdmin,
    queryFn: async () => {
      const [profiles, roles, access, members, tasks] = await Promise.all([
        supabase.from("profiles").select("*").order("created_at"),
        supabase.from("user_roles").select("user_id, role"),
        listAccess(),
        supabase.from("team_members").select("id, user_id"),
        supabase.from("team_tasks").select("member_id"),
      ]);
      if (profiles.error) throw profiles.error;
      if (roles.error) throw roles.error;
      if (members.error) throw members.error;
      if (tasks.error) throw tasks.error;
      // Group roles once (O(n + m)) instead of filtering the full role list for every profile.
      const byUser = new Map<string, AppRole[]>();
      for (const row of roles.data ?? []) {
        const list = byUser.get(row.user_id);
        if (list) list.push(row.role as AppRole);
        else byUser.set(row.user_id, [row.role as AppRole]);
      }
      // Module access lives on auth app metadata, so it arrives from the server.
      const modulesById = new Map(access.map((a) => [a.id, a.modules]));
      const signInById = new Map(access.map((a) => [a.id, a.lastSignInAt]));
      const uploadById = new Map(access.map((a) => [a.id, a.canUploadExcel]));
      const superuserById = new Map(access.map((a) => [a.id, a.isSuperuser]));
      const sessionById = new Map(access.map((a) => [a.id, a.activeSession]));
      // Map roster row -> sign-in, then count assigned tasks per sign-in.
      const memberUserById = new Map((members.data ?? []).map((m) => [m.id, m.user_id]));
      const taskCountByUser = new Map<string, number>();
      for (const t of tasks.data ?? []) {
        const uid = memberUserById.get(t.member_id);
        if (uid) taskCountByUser.set(uid, (taskCountByUser.get(uid) ?? 0) + 1);
      }
      return (profiles.data ?? []).map((u) => ({
        ...u,
        role: primaryRole(byUser.get(u.id) ?? []),
        modules: modulesById.get(u.id) ?? null,
        lastSignInAt: signInById.get(u.id) ?? null,
        canUploadExcel: uploadById.get(u.id) === true,
        isSuperuser: superuserById.get(u.id) === true,
        activeSession: sessionById.get(u.id) ?? null,
        tasks: taskCountByUser.get(u.id) ?? 0,
      }));
    },
  });

  const setRole = useMutation({
    // Role writes run server-side with the service role after checking the
    // caller is an admin, so they do not depend on an optional RPC migration.
    mutationFn: async ({ userId, role }: { userId: string; role: AppRole }) => {
      await changeRole({ data: { userId, role } });
    },
    onSuccess: () => {
      toast.success("Role updated");
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      qc.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (e) => toast.error(e.message),
  });

  const setSuperuser = useMutation({
    mutationFn: async ({ userId, status }: { userId: string; status: boolean }) => {
      const { error } = await supabase.rpc("set_superuser_status", {
        _target_user_id: userId,
        _status: status,
      });
      if (error) throw error;
    },
    onSuccess: (_data, vars) => {
      toast.success(vars.status ? "Superuser status granted" : "Superuser status removed");
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      qc.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (e) => toast.error(e.message),
  });

  const [resetOpen, setResetOpen] = useState(false);
  const [resetConfirm, setResetConfirm] = useState("");
  const resetData = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("reset_all_data_to_zero");
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("All data reset to 0");
      setResetOpen(false);
      setResetConfirm("");
      qc.invalidateQueries();
    },
    onError: (e) => toast.error(e.message),
  });

  const [deptFilter, setDeptFilter] = useState("all");
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");

  const allUsers = users.data ?? [];
  const visibleUsers = isSuperuser ? allUsers : allUsers.filter((u) => !u.isSuperuser);
  const availableRoles = isSuperuser ? ROLES : ROLES.filter((r) => r.id !== "superuser");
  const departments = useMemo(
    () =>
      Array.from(
        new Set(allUsers.map((u) => u.department).filter((d): d is string => Boolean(d))),
      ).sort(),
    [allUsers],
  );
  const filteredUsers = useMemo(
    () =>
      visibleUsers.filter((u) => {
        if (deptFilter !== "all" && (u.department ?? "") !== deptFilter) return false;
        if (roleFilter !== "all" && u.role !== roleFilter) return false;
        if (statusFilter !== "all" && (u.account_status || "Active") !== statusFilter) return false;
        return true;
      }),
    [visibleUsers, deptFilter, roleFilter, statusFilter],
  );

  if (me.isLoading) return null;
  if (!canImport) return <NoAccess what="Administration" />;

  const savedConnections = connections.data ?? [];
  const conn = savedConnections.length
    ? savedConnections.map((c) => ({
        id: c.id as number | null,
        provider: c.provider,
        category: c.category,
        status: c.status,
        description: c.description,
        accounts_linked: c.accounts_linked,
        last_sync_at: c.last_sync_at,
        sync_frequency: c.sync_frequency,
        modules: c.modules,
      }))
    : STANDARD_CONNECTIONS.map((c) => ({
        id: null as number | null,
        provider: c.provider,
        category: c.category,
        status: "Not connected",
        description: c.description,
        accounts_linked: 0,
        last_sync_at: null as string | null,
        sync_frequency: c.sync_frequency,
        modules: c.modules,
      }));

  return (
    <>
      <PageHeader
        eyebrow="13 · Administration"
        title="Administration & API connections"
        description="Manage who can do what, and the data sources that feed every module."
      />

      {isAdmin && (
        <KpiGrid cols={4}>
          <KpiCard label="Users" value={String(visibleUsers.length)} icon={Users} />
          <KpiCard
            label="Administrators"
            value={String(
              visibleUsers.filter((u) => u.role === "admin" || u.role === "superuser").length,
            )}
            icon={ShieldCheck}
          />
          <KpiCard
            label="Integrations"
            value={String(conn.length)}
            icon={Plug}
            hint={`${conn.filter((c) => c.status === "Demo data").length} on demo data`}
          />
          <KpiCard label="Shared data tables" value="22" icon={Database} />
        </KpiGrid>
      )}

      <Tabs defaultValue={isAdmin ? "users" : "import"}>
        <TabsList>
          {isAdmin && <TabsTrigger value="users">Users & roles</TabsTrigger>}
          {isAdmin && <TabsTrigger value="connections">API connections</TabsTrigger>}
          {isAdmin && <TabsTrigger value="data">Data architecture</TabsTrigger>}
          {canImport && (
            <TabsTrigger value="import">
              <FileSpreadsheet className="size-4" /> Data Import
            </TabsTrigger>
          )}
        </TabsList>

        {isAdmin && (
          <TabsContent value="users" className="space-y-4">
            <ChangeMyPasswordCard />
            <DataTable
              rows={filteredUsers}
              rowKey={(r) => r.id}
              searchKeys={[
                (r) => r.full_name,
                (r) => r.email,
                (r) => r.username ?? "",
                (r) => r.employee_id ?? "",
                (r) => r.department ?? "",
                (r) => r.designation ?? "",
              ]}
              exportName="users"
              toolbar={
                <>
                  <Select value={deptFilter} onValueChange={setDeptFilter}>
                    <SelectTrigger className="h-8 w-40">
                      <SelectValue placeholder="Department" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All departments</SelectItem>
                      {departments.map((d) => (
                        <SelectItem key={d} value={d}>
                          {d}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={roleFilter} onValueChange={setRoleFilter}>
                    <SelectTrigger className="h-8 w-36">
                      <SelectValue placeholder="Role" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All roles</SelectItem>
                      {availableRoles.map((r) => (
                        <SelectItem key={r.id} value={r.id}>
                          {r.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={statusFilter} onValueChange={setStatusFilter}>
                    <SelectTrigger className="h-8 w-36">
                      <SelectValue placeholder="Status" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All statuses</SelectItem>
                      {ACCOUNT_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <AddUserDialog />
                  <AddTeammateDialog />
                </>
              }
              columns={[
                {
                  key: "full_name",
                  header: "User",
                  cell: (r) => (
                    <div className="flex items-center gap-2">
                      <Avatar className="size-7">
                        <AvatarFallback className="bg-primary/15 text-xs text-primary">
                          {initials(r.full_name || r.email || "U")}
                        </AvatarFallback>
                      </Avatar>
                      <div>
                        <div className="font-medium">
                          {r.full_name}
                          {r.id === me.data?.id && (
                            <span className="eyebrow ml-2 text-primary">You</span>
                          )}
                          {r.isSuperuser && (
                            <Badge variant="signal" className="ml-2 rounded-full text-[10px]">
                              Superuser
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {r.username ? `@${r.username}` : r.email}
                          {r.username && r.email ? ` · ${r.email}` : ""}
                        </div>
                      </div>
                    </div>
                  ),
                },
                {
                  key: "employee_id",
                  header: "Employee ID",
                  cell: (r) => <span className="num text-xs">{r.employee_id || "—"}</span>,
                },
                {
                  key: "department",
                  header: "Department / Designation",
                  value: (r) => [r.department, r.designation].filter(Boolean).join(" · "),
                  cell: (r) => (
                    <div className="text-xs">
                      <div>{r.department || "—"}</div>
                      <div className="text-muted-foreground">{r.designation || "—"}</div>
                    </div>
                  ),
                },
                {
                  key: "account_status",
                  header: "Status",
                  cell: (r) => <StatusBadge value={r.account_status || "Active"} />,
                },
                {
                  key: "session",
                  header: "Session",
                  sortable: false,
                  cell: (r) =>
                    r.activeSession ? (
                      <Badge
                        variant="success"
                        className="gap-1.5 rounded-full"
                        title={r.activeSession.userAgent || "Unknown device or browser"}
                      >
                        <span className="size-1.5 rounded-full bg-success" aria-hidden /> Active
                        Online
                      </Badge>
                    ) : (
                      <Badge variant="muted" className="rounded-full">
                        Offline
                      </Badge>
                    ),
                },
                {
                  key: "tasks",
                  header: "Tasks",
                  align: "right",
                  value: (r) => r.tasks,
                  cell: (r) => <span className="num text-xs">{r.tasks}</span>,
                },
                {
                  key: "created_at",
                  header: "Joined",
                  cell: (r) => <span className="num text-xs">{fmtDate(r.created_at)}</span>,
                },
                {
                  key: "lastSignInAt",
                  header: "Last login",
                  cell: (r) => (
                    <span className="num text-xs">
                      {r.lastSignInAt ? fmtDate(r.lastSignInAt) : "Never"}
                    </span>
                  ),
                },
                {
                  key: "role",
                  header: "Role",
                  cell: (r) => (
                    <Select
                      value={r.role}
                      disabled={r.id === me.data?.id}
                      onValueChange={(v) => setRole.mutate({ userId: r.id, role: v as AppRole })}
                    >
                      <SelectTrigger className="h-8 w-48">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {availableRoles.map((x) => (
                          <SelectItem key={x.id} value={x.id}>
                            {x.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ),
                },
                {
                  key: "modules",
                  header: "Module access",
                  sortable: false,
                  cell: (r) => (
                    <div className="flex items-center gap-2">
                      <span className="whitespace-nowrap text-xs text-muted-foreground">
                        {r.role === "admin" || r.role === "superuser" || !r.modules
                          ? "All modules"
                          : `${r.modules.length} of ${GRANTABLE_MODULES.length}`}
                      </span>
                      {r.canUploadExcel && r.role !== "admin" && r.role !== "superuser" && (
                        <Badge variant="info" className="rounded-full text-[10px]">
                          Excel upload
                        </Badge>
                      )}
                      <ModuleAccessDialog
                        userId={r.id}
                        name={r.full_name || r.email || "this user"}
                        modules={r.modules}
                        canUploadExcel={r.canUploadExcel}
                      />
                    </div>
                  ),
                },
                {
                  key: "actions",
                  header: "Actions",
                  sortable: false,
                  cell: (r) => {
                    const label = r.full_name || r.email || "this user";
                    const isSelf = r.id === me.data?.id;
                    return (
                      <div className="flex items-center justify-end gap-1">
                        <EditUserDetailsDialog
                          userId={r.id}
                          name={label}
                          employeeId={r.employee_id}
                          department={r.department}
                          designation={r.designation}
                          accountStatus={(r.account_status || "Active") as AccountStatus}
                        />
                        <ResetPasswordDialog userId={r.id} name={label} />
                        {!isSelf && r.activeSession && (
                          <EndSessionAction userId={r.id} name={label} />
                        )}
                        {!isSelf && isSuperuser && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            disabled={setSuperuser.isPending}
                            onClick={() =>
                              setSuperuser.mutate({ userId: r.id, status: !r.isSuperuser })
                            }
                            title={
                              r.isSuperuser
                                ? `Remove superuser from ${label}`
                                : `Make ${label} a superuser`
                            }
                          >
                            {r.isSuperuser ? "Remove superuser" : "Make superuser"}
                          </Button>
                        )}
                        {!isSelf && (
                          <>
                            <AccountStatusAction
                              userId={r.id}
                              name={label}
                              active={(r.account_status || "Active") !== "Disabled"}
                            />
                            {!r.isSuperuser && <DeleteUserAction userId={r.id} name={label} />}
                          </>
                        )}
                      </div>
                    );
                  },
                },
              ]}
            />
            <div className="panel overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-surface-2/60">
                    <th className="eyebrow px-3 py-2 text-left">Permission</th>
                    {ROLES.map((r) => (
                      <th key={r.id} className="eyebrow px-3 py-2 text-center">
                        {r.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {MATRIX.map((m) => (
                    <tr key={m.area} className="border-b border-border/60 last:border-0">
                      <td className="px-3 py-2">{m.area}</td>
                      {ROLES.map((r) => (
                        <td key={r.id} className="px-3 py-2 text-center">
                          {m.roles.includes(r.id) ? (
                            <span className="text-success">●</span>
                          ) : (
                            <span className="text-muted-foreground/40">—</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">
              You can't change your own role. Use Add user to create a ready-to-use account, or let
              people sign up themselves — self sign-ups start as Viewer.{" "}
              <span className="text-foreground">Module access</span> is layered on top of the role:
              it decides which screens a person sees, while the role still decides what they can do
              there. Administrators always see every module.{" "}
              <span className="text-foreground">Session</span> shows Active Online while that person
              used the app in the last 5 minutes; End Session signs their browser out.{" "}
              <span className="text-foreground">Deactivate</span> blocks a sign-in immediately and
              keeps the record; <span className="text-foreground">Delete</span> removes the sign-in
              and profile for good. Neither is offered on your own row.
            </p>
          </TabsContent>
        )}

        {isAdmin && (
          <TabsContent value="connections" className="space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted-foreground">
                Connections are <span className="text-foreground">registration only</span>: adding
                one records the source and the modules it feeds, it does not create or import data.
                The Google Ads, GA4, YouTube, Snapchat, X, TikTok, WhatsApp, the website and Meta
                use <span className="text-foreground">Configure</span> for credentials and{" "}
                <span className="text-foreground">Sync Now</span> to import data. Removing a
                connection clears the table data of the modules it feeds; modules another connection
                still feeds keep their rows.
              </p>
              <AddConnectionDialog />
            </div>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {conn.map((c) => (
                <div key={c.id} className="panel p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-semibold">{c.provider}</div>
                      <div className="eyebrow">{c.category}</div>
                    </div>
                    <StatusBadge value={c.status === "Planned" ? "Planned" : c.status} />
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">{c.description}</p>
                  <div className="mt-3 flex flex-wrap gap-1">
                    {c.modules.map((m) => (
                      <Badge key={m} variant="muted" className="rounded-full text-[10px]">
                        {m}
                      </Badge>
                    ))}
                  </div>
                  <div className="mt-3 space-y-2 border-t border-border pt-3 text-xs text-muted-foreground">
                    <div className="flex items-center justify-between gap-2">
                      <span>
                        {c.accounts_linked} accounts · {c.sync_frequency} · {c.modules.length}{" "}
                        modules
                      </span>
                      {(() => {
                        const row =
                          c.id == null ? undefined : savedConnections.find((x) => x.id === c.id);
                        return row ? <RemoveConnectionAction connection={row} /> : null;
                      })()}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Last sync:{" "}
                        <span className="num text-foreground">
                          {c.last_sync_at ? fmtDateTime(c.last_sync_at) : "never"}
                        </span>
                      </span>
                      {/meta/i.test(c.provider) ? (
                        <MetaConnectorActions provider={c.provider} />
                      ) : findConnector(c.provider) ? (
                        <ConnectorActions provider={c.provider} />
                      ) : (
                        <SeedConnectionAction
                          provider={c.provider}
                          category={c.category}
                          description={c.description}
                          modules={c.modules}
                          syncFrequency={c.sync_frequency}
                        />
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </TabsContent>
        )}

        {isAdmin && (
          <TabsContent value="data" className="space-y-4">
            <div className="panel p-4">
              <p className="mb-3 text-sm text-muted-foreground">
                All modules read from one shared database. Campaigns, markets, products and team
                members are shared keys, so a lead links to its campaign, market, owner and product
                everywhere it appears.
              </p>
              <ul className="divide-y divide-border/60 text-sm">
                {TABLES.map(([t, d]) => (
                  <li key={t} className="flex justify-between gap-4 py-2">
                    <span className="num text-xs text-primary">{t}</span>
                    <span className="text-muted-foreground">{d}</span>
                  </li>
                ))}
              </ul>
            </div>

            {isSuperuser && (
              <div className="panel border-destructive/40 p-4">
                <div className="flex items-start gap-3">
                  <RotateCcw className="mt-0.5 size-5 text-destructive" />
                  <div className="flex-1">
                    <h3 className="text-sm font-semibold text-foreground">
                      Superuser System Reset
                    </h3>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Wipes all marketing, ad, social, web, lead, and team data back to 0 while
                      keeping your superuser login and permissions intact.
                    </p>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      className="mt-3"
                      onClick={() => {
                        setResetConfirm("");
                        setResetOpen(true);
                      }}
                    >
                      <RotateCcw /> Reset All Data to 0
                    </Button>
                  </div>
                </div>
              </div>
            )}

            <Dialog
              open={resetOpen}
              onOpenChange={(next) => {
                setResetOpen(next);
                if (!next) setResetConfirm("");
              }}
            >
              <DialogContent className="max-w-md">
                <DialogHeader>
                  <DialogTitle>Reset all data to 0?</DialogTitle>
                  <DialogDescription>
                    This permanently clears all marketing, ad, social, web, lead, and team records.
                    Your superuser login, permissions, roles and reference markets stay intact. This
                    cannot be undone.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-1.5">
                  <p className="text-xs text-muted-foreground">
                    Type <span className="font-semibold text-foreground">RESET</span> to confirm.
                  </p>
                  <Input
                    value={resetConfirm}
                    onChange={(e) => setResetConfirm(e.target.value)}
                    autoComplete="off"
                    placeholder="RESET"
                    aria-label="Type RESET to confirm"
                  />
                </div>
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setResetOpen(false)}
                    disabled={resetData.isPending}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={resetConfirm !== "RESET" || resetData.isPending}
                    onClick={() => resetData.mutate()}
                  >
                    {resetData.isPending ? "Resetting…" : "Reset All Data to 0"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </TabsContent>
        )}

        {canImport && (
          <TabsContent value="import" className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Upload the master marketing spreadsheet here. Sheets are checked in the browser first;
              nothing is written until you confirm. Importing needs the ticketed Excel upload
              access.
            </p>
            <ExcelImportPanel />
            <WorkbookRowsViewer />
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}
