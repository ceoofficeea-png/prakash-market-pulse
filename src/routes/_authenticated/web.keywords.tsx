import { createFileRoute } from "@tanstack/react-router";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useState } from "react";

import { ChartCard, LinesChart } from "@/components/app/charts";
import { DataTable } from "@/components/app/data-table";
import { KpiCard } from "@/components/app/kpi-card";
import { KpiGrid } from "@/components/app/page";
import { SeoEmpty, SeoSection } from "@/components/app/seo-nav";
import { useLookups, useSeoKeywordHistory, useSeoRankings, type SeoRankingRow } from "@/lib/api";
import { fmtCompact, fmtShortDate } from "@/lib/format";
import { seoQueryFilters, useSeoFilters } from "@/lib/seo-filters";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/web/keywords")({
  head: () => ({ meta: [{ title: "SEO keywords \u2014 Prakash Pump" }] }),
  component: KeywordsPage,
});

const fmtPosition = (v: number | null | undefined) =>
  v == null ? "Not available" : Number(v).toFixed(1);

function KeywordsPage() {
  const seo = useSeoFilters();
  const filters = seoQueryFilters(seo);
  const { country } = useLookups();
  const rankings = useSeoRankings(filters);
  const [picked, setPicked] = useState<SeoRankingRow | null>(null);
  // The history query uses the picked row's own place, engine and device, so a
  // city chart can never show a country rank.
  const history = useSeoKeywordHistory(picked?.keyword_id ?? null, {
    locationId: picked?.location_id ?? undefined,
    engine: picked?.search_engine,
    device: picked?.device,
    language: picked?.language,
  });

  const rows = rankings.data ?? [];
  const ranked = rows.filter((r) => r.position != null);
  const top3 = ranked.filter((r) => Number(r.position) <= 3).length;
  const top10 = ranked.filter((r) => Number(r.position) <= 10).length;
  const average = ranked.length
    ? ranked.reduce((sum, r) => sum + Number(r.position), 0) / ranked.length
    : null;

  const place = (r: SeoRankingRow) =>
    [r.city_name, r.state_name, country(r.country_code)?.name ?? r.country_code]
      .filter(Boolean)
      .join(", ");

  const historyPoints = (history.data ?? [])
    .filter((h) => h.position != null)
    .map((h) => ({ key: h.checked_at, position: Number(h.position) }));

  return (
    <>
      <SeoSection
        title="Keyword rankings"
        description="The latest stored snapshot for each keyword and place. A missing position stays empty; it is never filled with a traffic number."
      />

      <KpiGrid cols={4}>
        <KpiCard label="Tracked keywords" value={String(rows.length)} />
        <KpiCard label="Top 3 positions" value={String(top3)} hint={`${top10} in top 10`} />
        <KpiCard
          label="Average position"
          value={average == null ? "Not available" : average.toFixed(1)}
          hint={`${ranked.length} ranked`}
        />
        <KpiCard
          label="Without a position"
          value={String(rows.length - ranked.length)}
          hint="waiting for a check"
        />
      </KpiGrid>

      <DataTable
        rows={rows}
        rowKey={(r) =>
          `${r.keyword_id}-${r.search_engine}-${r.device}-${r.language}-${r.location_id ?? 0}`
        }
        onRowClick={(r) => setPicked(r)}
        searchKeys={[(r) => r.keyword, place]}
        searchPlaceholder="Search keywords…"
        exportName="seo-keyword-rankings"
        pageSize={15}
        initialSort={{ key: "position", dir: "asc" }}
        empty="No keyword snapshots for this filter and date range."
        columns={[
          {
            key: "keyword",
            header: "Keyword",
            value: (r) => r.keyword,
            cell: (r) => (
              <div>
                <div className="font-medium">{r.keyword}</div>
                <div className="text-xs text-muted-foreground">{place(r)}</div>
              </div>
            ),
          },
          {
            key: "engine",
            header: "Engine / device",
            value: (r) => `${r.search_engine} ${r.device}`,
            cell: (r) => (
              <span className="text-xs text-muted-foreground capitalize">
                {r.search_engine} · {r.device}
              </span>
            ),
          },
          {
            key: "position",
            header: "Position",
            align: "right",
            value: (r) => (r.position == null ? null : Number(r.position)),
            cell: (r) => fmtPosition(r.position),
          },
          {
            key: "position_change",
            header: "Change",
            align: "right",
            value: (r) => (r.position_change == null ? null : Number(r.position_change)),
            cell: (r) => {
              if (r.position_change == null)
                return <span className="text-muted-foreground">—</span>;
              const d = Number(r.position_change);
              return (
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5",
                    d > 0 ? "text-success" : d < 0 ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {d > 0 ? (
                    <ArrowUp className="size-3" />
                  ) : d < 0 ? (
                    <ArrowDown className="size-3" />
                  ) : null}
                  {Math.abs(d).toFixed(1)}
                </span>
              );
            },
          },
          {
            key: "search_volume",
            header: "Volume",
            align: "right",
            value: (r) => r.search_volume,
            cell: (r) => fmtCompact(r.search_volume),
          },
          { key: "difficulty", header: "KD", align: "right", value: (r) => r.difficulty },
          {
            key: "cpc",
            header: "CPC",
            align: "right",
            value: (r) => r.cpc,
            cell: (r) => (r.cpc == null ? "—" : `$${Number(r.cpc).toFixed(2)}`),
          },
          {
            key: "clicks",
            header: "Clicks",
            align: "right",
            value: (r) => Number(r.clicks),
            cell: (r) => fmtCompact(r.clicks),
          },
          {
            key: "checked_at",
            header: "Checked",
            value: (r) => r.checked_at,
            cell: (r) => (
              <span className="num text-xs text-muted-foreground">
                {fmtShortDate(r.checked_at)}
              </span>
            ),
          },
        ]}
      />

      <div className="mt-4">
        {picked ? (
          <ChartCard
            title={`Position history · ${picked.keyword}`}
            subtitle={`${place(picked)} · ${picked.search_engine} · ${picked.device} · ${picked.language}`}
          >
            {historyPoints.length > 1 ? (
              <LinesChart
                data={historyPoints}
                series={[{ key: "position", label: "Position" }]}
                fmt={(v) => v.toFixed(1)}
                height={220}
                showComparison={false}
              />
            ) : (
              <p className="py-10 text-center text-xs text-muted-foreground">
                {historyPoints.length === 1
                  ? "One snapshot is stored. A second check is needed before a trend can be drawn."
                  : "No stored snapshot for this date range."}
              </p>
            )}
          </ChartCard>
        ) : (
          <SeoEmpty
            title="Position history"
            detail="Pick a row in the table to see that keyword's stored positions over time. Each point is one check; nothing is overwritten."
          />
        )}
      </div>
    </>
  );
}
