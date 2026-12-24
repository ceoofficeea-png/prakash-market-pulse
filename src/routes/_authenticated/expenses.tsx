import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { BarList, ChartCard } from "@/components/app/charts";
import { DataTable } from "@/components/app/data-table";
import { KpiCard } from "@/components/app/kpi-card";
import { KpiGrid, PageHeader } from "@/components/app/page";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useExpenseMonthly, useExpenses, type ExpenseRow } from "@/lib/api";
import { fmtAed, fmtNum } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/expenses")({
  head: () => ({
    meta: [
      { title: "Expenses \u2014 Prakash Pump" },
      {
        name: "description",
        content: "All marketing expenses: paid advertising, software and content production in AED.",
      },
    ],
  }),
  component: ExpensesPage,
});

const ALL = "__all";

function monthLabel(ym: string) {
  const [y, m] = ym.split("-");
  const d = new Date(Number(y), Number(m) - 1, 1);
  return d.toLocaleDateString("en-GB", { month: "short", year: "numeric" });
}

function quarterOf(ym: string) {
  const [y, m] = ym.split("-");
  return `${y} Q${Math.floor((Number(m) - 1) / 3) + 1}`;
}

function ExpensesPage() {
  const expenses = useExpenses();
  const monthly = useExpenseMonthly();
  const [category, setCategory] = useState(ALL);
  const [period, setPeriod] = useState<"month" | "quarter">("month");
  const [year, setYear] = useState(ALL);

  const rows = expenses.data ?? [];
  const monthlyRows = monthly.data ?? [];
  const categories = useMemo(
    () => Array.from(new Set(rows.map((r) => r.category))).sort(),
    [rows],
  );
  const filtered = useMemo(
    () => (category === ALL ? rows : rows.filter((r) => r.category === category)),
    [rows, category],
  );

  const total = rows.reduce((sum, r) => sum + Number(r.total_aed ?? 0), 0);
  const excluded = rows.filter((r) => r.total_aed == null || r.category === "Excluded");
  const byCategory = categories
    .map((name, i) => {
      const list = rows.filter((r) => r.category === name);
      const value = list.reduce((sum, r) => sum + Number(r.total_aed ?? 0), 0);
      return { id: name, label: name, value, count: list.length, idx: i };
    })
    .filter((c) => c.value > 0)
    .sort((a, b) => b.value - a.value);
  const top = byCategory[0];

  const years = useMemo(
    () => Array.from(new Set(monthlyRows.map((r) => r.month.slice(0, 4)))).sort(),
    [monthlyRows],
  );
  const scopedMonthly = useMemo(
    () => (year === ALL ? monthlyRows : monthlyRows.filter((r) => r.month.startsWith(year))),
    [monthlyRows, year],
  );

  const periodRows = useMemo(() => {
    const map = new Map<
      string,
      { label: string; google: number; meta: number; boost: number; paid: number; publications: number }
    >();
    for (const r of scopedMonthly) {
      const ym = r.month.slice(0, 7);
      const key = period === "month" ? ym : quarterOf(ym);
      const label = period === "month" ? monthLabel(ym) : key;
      const cur =
        map.get(key) ??
        { label, google: 0, meta: 0, boost: 0, paid: 0, publications: 0 };
      cur.google += Number(r.google_ads_aed ?? 0);
      cur.meta += Number(r.meta_ads_aed ?? 0);
      cur.boost += Number(r.boost_aed ?? 0);
      cur.paid += Number(r.paid_spend_aed ?? 0);
      cur.publications += Number(r.total_publications ?? 0);
      map.set(key, cur);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, v]) => ({ key, ...v }));
  }, [scopedMonthly, period]);

  const paidTotal = periodRows.reduce((s, r) => s + r.paid, 0);
  const latest = periodRows[periodRows.length - 1];
  const previous = periodRows[periodRows.length - 2];
  const changePct =
    latest && previous && previous.paid > 0
      ? ((latest.paid - previous.paid) / previous.paid) * 100
      : null;

  return (
    <>
      <PageHeader
        eyebrow="14 · Expenses"
        title="Expenses"
        description="Every expense line from the Expenses sheet of the master workbook: paid advertising, software, content production and more, shown in AED."
      />

      <KpiGrid cols={4}>
        <KpiCard
          label="Total recorded"
          value={fmtAed(total, true)}
          hint={`${rows.length} expense lines`}
        />
        <KpiCard
          label="Top category"
          value={top?.label ?? "—"}
          hint={top ? fmtAed(top.value, true) : "No expense rows yet"}
        />
        <KpiCard label="Categories" value={String(categories.length)} />
        <KpiCard
          label="Excluded / no amount"
          value={String(excluded.length)}
          hint="not counted in total"
        />
      </KpiGrid>

      {rows.length === 0 && monthlyRows.length === 0 ? (
        <div className="panel p-8 text-center">
          <p className="text-sm font-medium text-foreground">No expenses yet</p>
          <p className="mx-auto mt-1 max-w-xl text-xs text-muted-foreground">
            Import the master workbook in Administration → Data Import after running migration 0030.
            Expense lines from the Expenses and Monthly master sheets then appear here.
          </p>
        </div>
      ) : (
        <>
          {monthlyRows.length > 0 && (
            <div className="mb-4">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-0.5 rounded-md border border-border bg-surface p-0.5">
                  <Button
                    variant={period === "month" ? "default" : "ghost"}
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => setPeriod("month")}
                  >
                    Monthly
                  </Button>
                  <Button
                    variant={period === "quarter" ? "default" : "ghost"}
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => setPeriod("quarter")}
                  >
                    Quarterly
                  </Button>
                </div>
                <Select value={year} onValueChange={setYear}>
                  <SelectTrigger className="h-8 w-28" aria-label="Year">
                    <SelectValue placeholder="Year" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>All years</SelectItem>
                    {years.map((y) => (
                      <SelectItem key={y} value={y}>
                        {y}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-xs text-muted-foreground">
                  Paid media spend · {period === "month" ? "monthly" : "quarterly"} comparison
                </span>
              </div>

              <KpiGrid cols={4}>
                <KpiCard
                  label="Paid media spend"
                  value={fmtAed(paidTotal, true)}
                  hint={`${periodRows.length} ${period === "month" ? "months" : "quarters"}`}
                />
                <KpiCard
                  label="Latest period"
                  value={latest ? fmtAed(latest.paid, true) : "—"}
                  hint={latest?.label ?? "No data"}
                />
                <KpiCard
                  label="Period change"
                  value={changePct == null ? "—" : `${changePct >= 0 ? "+" : ""}${changePct.toFixed(1)}%`}
                  hint={previous ? `vs ${previous.label}` : "Need two periods"}
                />
                <KpiCard
                  label="Publications"
                  value={fmtNum(periodRows.reduce((s, r) => s + r.publications, 0))}
                  hint="total in scope"
                />
              </KpiGrid>

              <div className="mt-4 grid gap-4 xl:grid-cols-2">
                <ChartCard
                  title={`Paid media spend by ${period}`}
                  subtitle="AED · Google Ads + Meta Ads + Boost"
                >
                  <BarList
                    items={periodRows.map((r) => ({
                      id: r.key,
                      label: r.label,
                      value: r.paid,
                    }))}
                    fmt={(v) => fmtAed(v, true)}
                  />
                </ChartCard>
                <ChartCard
                  title={`Channel split by ${period}`}
                  subtitle="AED · Google Ads, Meta Ads and Boost"
                >
                  <BarList
                    items={[
                      {
                        id: "google",
                        label: "Google Ads",
                        value: periodRows.reduce((s, r) => s + r.google, 0),
                      },
                      {
                        id: "meta",
                        label: "Meta Ads",
                        value: periodRows.reduce((s, r) => s + r.meta, 0),
                      },
                      {
                        id: "boost",
                        label: "Boost",
                        value: periodRows.reduce((s, r) => s + r.boost, 0),
                      },
                    ]}
                    fmt={(v) => fmtAed(v, true)}
                  />
                </ChartCard>
              </div>
            </div>
          )}

          {rows.length > 0 && (
            <div className="mb-4 grid gap-4 xl:grid-cols-3">
              <ChartCard title="Expenses by category" subtitle="Total AED · click to filter" className="xl:col-span-1">
                <BarList
                  items={byCategory.map((c) => ({
                    id: c.id,
                    label: (
                      <>
                        {c.label}{" "}
                        <span className="text-xs text-muted-foreground">({c.count})</span>
                      </>
                    ),
                    value: c.value,
                  }))}
                  fmt={(v) => fmtAed(v, true)}
                  onSelect={(id) => setCategory((cur) => (cur === id ? ALL : id))}
                />
              </ChartCard>
              <div className="xl:col-span-2">
                <DataTable
                  rows={filtered}
                  rowKey={(r) => r.id}
                  searchKeys={[(r) => r.expense, (r) => r.category, (r) => r.basis ?? ""]}
                  searchPlaceholder="Search expenses…"
                  exportName="expenses"
                  pageSize={10}
                  initialSort={{ key: "total_aed", dir: "desc" }}
                  toolbar={
                    <Select value={category} onValueChange={setCategory}>
                      <SelectTrigger className="h-8 w-44" aria-label="Expense category">
                        <SelectValue placeholder="Category" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={ALL}>All categories</SelectItem>
                        {categories.map((c) => (
                          <SelectItem key={c} value={c}>
                            {c}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  }
                  columns={[
                    {
                      key: "expense",
                      header: "Expense",
                      value: (r) => r.expense,
                      cell: (r: ExpenseRow) => <span className="font-medium">{r.expense}</span>,
                    },
                    {
                      key: "category",
                      header: "Category",
                      value: (r) => r.category,
                      cell: (r) => <span className="text-xs">{r.category}</span>,
                    },
                    { key: "currency", header: "Currency", value: (r) => r.currency },
                    {
                      key: "unit_amount",
                      header: "Unit amount",
                      align: "right",
                      value: (r) => Number(r.unit_amount),
                      cell: (r) => fmtNum(Number(r.unit_amount), 2),
                    },
                    {
                      key: "occurrences",
                      header: "Occurrences",
                      align: "right",
                      value: (r) => r.occurrences,
                      cell: (r) => (r.occurrences ? String(r.occurrences) : "—"),
                    },
                    {
                      key: "basis",
                      header: "Basis",
                      value: (r) => r.basis ?? "",
                      cell: (r) => (
                        <span className="text-xs text-muted-foreground">{r.basis || "—"}</span>
                      ),
                    },
                    {
                      key: "fx_to_aed",
                      header: "FX to AED",
                      align: "right",
                      value: (r) => Number(r.fx_to_aed),
                      cell: (r) => fmtNum(Number(r.fx_to_aed), 4),
                    },
                    {
                      key: "total_aed",
                      header: "Total AED",
                      align: "right",
                      value: (r) => (r.total_aed == null ? null : Number(r.total_aed)),
                      cell: (r) =>
                        r.total_aed == null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          fmtAed(Number(r.total_aed))
                        ),
                    },
                  ]}
                />
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
