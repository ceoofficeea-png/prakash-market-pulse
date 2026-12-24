import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { DataTable } from "@/components/app/data-table";
import { SeoEmpty, SeoSection } from "@/components/app/seo-nav";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useLookups,
  useSeoWorkbookMetrics,
  type SeoWorkbookMetricRow,
} from "@/lib/api";
import { fmtCompact, fmtPct } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/web/workbook")({
  head: () => ({ meta: [{ title: "Search Console sheets \u2014 Prakash Pump" }] }),
  component: WorkbookSeoPage,
});

const DATASETS = {
  pages: "seo_pages",
  countries: "seo_countries",
  devices: "seo_devices",
  appearance: "seo_search_appearance",
  filters: "seo_filters",
} as const;

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function metricColumns(labelHeader: string, labelCell: (r: SeoWorkbookMetricRow) => ReactNode) {
  return [
    {
      key: "label",
      header: labelHeader,
      value: (r: SeoWorkbookMetricRow) => r.label,
      cell: labelCell,
    },
    {
      key: "clicks",
      header: "Clicks",
      align: "right" as const,
      value: (r: SeoWorkbookMetricRow) => Number(r.clicks),
      cell: (r: SeoWorkbookMetricRow) => fmtCompact(Number(r.clicks)),
    },
    {
      key: "impressions",
      header: "Impressions",
      align: "right" as const,
      value: (r: SeoWorkbookMetricRow) => Number(r.impressions),
      cell: (r: SeoWorkbookMetricRow) => fmtCompact(Number(r.impressions)),
    },
    {
      key: "ctr",
      header: "CTR",
      align: "right" as const,
      value: (r: SeoWorkbookMetricRow) => Number(r.ctr),
      cell: (r: SeoWorkbookMetricRow) => fmtPct(Number(r.ctr), 2),
    },
    {
      key: "position",
      header: "Position",
      align: "right" as const,
      value: (r: SeoWorkbookMetricRow) => Number(r.position),
      cell: (r: SeoWorkbookMetricRow) => Number(r.position).toFixed(1),
    },
  ];
}

function WorkbookSeoPage() {
  const metrics = useSeoWorkbookMetrics();
  const { country } = useLookups();
  const rows = metrics.data ?? [];
  const byDataset = (dataset: string) => rows.filter((r) => r.dataset === dataset);
  const none = rows.length === 0;

  const tabs: { value: string; label: string; dataset: string }[] = [
    { value: "pages", label: "SEO Pages", dataset: DATASETS.pages },
    { value: "countries", label: "SEO Countries", dataset: DATASETS.countries },
    { value: "devices", label: "SEO Devices", dataset: DATASETS.devices },
    { value: "appearance", label: "Search appearance", dataset: DATASETS.appearance },
    { value: "filters", label: "Filters", dataset: DATASETS.filters },
  ];

  return (
    <>
      <SeoSection
        title="Search Console sheets"
        description="SEO Pages, Countries, Devices, Search appearance and Filters from the master workbook. These rows are separate from the daily totals, so nothing is counted twice."
      />

      {none ? (
        <SeoEmpty
          title="No Search Console sheet rows yet"
          detail="Import the master workbook in Administration → Data Import after running migration 0028. The five dimension sheets then appear here."
        />
      ) : (
        <Tabs defaultValue="pages">
          <TabsList className="h-auto flex-wrap">
            {tabs.map((t) => (
              <TabsTrigger key={t.value} value={t.value}>
                {t.label} ({byDataset(t.dataset).length})
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="pages">
            <DataTable
              rows={byDataset(DATASETS.pages)}
              rowKey={(r) => r.id}
              searchKeys={[(r) => r.label]}
              searchPlaceholder="Search pages…"
              exportName="seo-pages"
              pageSize={15}
              initialSort={{ key: "clicks", dir: "desc" }}
              columns={metricColumns("Page", (r) => (
                <span className="block max-w-xl truncate font-medium">{r.label}</span>
              ))}
            />
          </TabsContent>

          <TabsContent value="countries">
            <DataTable
              rows={byDataset(DATASETS.countries)}
              rowKey={(r) => r.id}
              searchKeys={[(r) => r.label, (r) => r.country_code ?? ""]}
              searchPlaceholder="Search countries…"
              exportName="seo-countries"
              pageSize={15}
              initialSort={{ key: "clicks", dir: "desc" }}
              columns={metricColumns("Country", (r) => (
                <>
                  {r.country_code ? `${country(r.country_code)?.flag ?? ""} ` : ""}
                  {country(r.country_code)?.name ?? r.label}
                </>
              ))}
            />
          </TabsContent>

          <TabsContent value="devices">
            <DataTable
              rows={byDataset(DATASETS.devices)}
              rowKey={(r) => r.id}
              searchKeys={[(r) => r.label]}
              exportName="seo-devices"
              pageSize={15}
              initialSort={{ key: "clicks", dir: "desc" }}
              columns={metricColumns("Device", (r) => <span className="font-medium">{cap(r.label)}</span>)}
            />
          </TabsContent>

          <TabsContent value="appearance">
            <DataTable
              rows={byDataset(DATASETS.appearance)}
              rowKey={(r) => r.id}
              searchKeys={[(r) => r.label]}
              searchPlaceholder="Search appearances…"
              exportName="seo-search-appearance"
              pageSize={15}
              initialSort={{ key: "impressions", dir: "desc" }}
              columns={metricColumns("Search appearance", (r) => (
                <span className="font-medium">{r.label}</span>
              ))}
            />
          </TabsContent>

          <TabsContent value="filters">
            <DataTable
              rows={byDataset(DATASETS.filters)}
              rowKey={(r) => r.id}
              searchKeys={[(r) => r.label, (r) => r.value ?? ""]}
              searchPlaceholder="Search filters…"
              exportName="seo-filters"
              pageSize={15}
              empty="No filters saved in this import."
              columns={[
                {
                  key: "label",
                  header: "Filter",
                  value: (r) => r.label,
                  cell: (r) => <span className="font-medium">{r.label}</span>,
                },
                {
                  key: "value",
                  header: "Value",
                  value: (r) => r.value ?? "",
                  cell: (r) => r.value ?? "—",
                },
              ]}
            />
          </TabsContent>
        </Tabs>
      )}
    </>
  );
}
