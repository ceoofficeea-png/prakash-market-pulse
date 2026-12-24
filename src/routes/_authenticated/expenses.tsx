import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { BarList, ChartCard } from "@/components/app/charts";
import { DataTable } from "@/components/app/data-table";
import { KpiCard } from "@/components/app/kpi-card";
import { KpiGrid, PageHeader } from "@/components/app/page";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useExpenses, type ExpenseRow } from "@/lib/api";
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

function ExpensesPage() {
  const expenses = useExpenses();
  const [category, setCategory] = useState(ALL);

  const rows = expenses.data ?? [];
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

      {rows.length === 0 ? (
        <div className="panel p-8 text-center">
          <p className="text-sm font-medium text-foreground">No expenses yet</p>
          <p className="mx-auto mt-1 max-w-xl text-xs text-muted-foreground">
            Import the master workbook in Administration → Data Import after running migration 0029.
            Expense lines from the Expenses sheet then appear here.
          </p>
        </div>
      ) : (
        <>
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
        </>
      )}
    </>
  );
}
