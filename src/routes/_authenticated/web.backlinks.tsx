import { createFileRoute } from "@tanstack/react-router";

import { KpiCard } from "@/components/app/kpi-card";
import { KpiGrid } from "@/components/app/page";
import { SeoEmpty, SeoSection } from "@/components/app/seo-nav";
import { useSeoBacklinks } from "@/lib/api";
import { fmtCompact, fmtDate, fmtNum } from "@/lib/format";
import { seoSourceLabel, useSeoFilters } from "@/lib/seo-filters";

export const Route = createFileRoute("/_authenticated/web/backlinks")({
  head: () => ({ meta: [{ title: "Backlinks \u2014 Prakash Pump" }] }),
  component: BacklinksPage,
});

function BacklinksPage() {
  const seo = useSeoFilters();
  const summary = useSeoBacklinks({ source: seo.source || undefined });
  const b = summary.data;
  const change = (now: number | null, before: number | null) =>
    now == null || before == null ? null : now - before;

  return (
    <>
      <SeoSection
        title="Backlinks"
        description="One summary row per day from the link provider or a CSV import. A day without a row leaves the totals empty."
      />

      {!b ? (
        <SeoEmpty
          title="No backlink rows in this date range"
          detail="This section reads seo_backlink_daily. No import or provider sync has written a row for the selected dates, so no totals are shown."
        />
      ) : (
        <>
          <KpiGrid cols={5}>
            <KpiCard
              label="Total backlinks"
              value={fmtCompact(b.total_backlinks)}
              delta={change(b.total_backlinks, b.prev_total_backlinks)}
              hint={fmtDate(b.date)}
            />
            <KpiCard
              label="Referring domains"
              value={fmtNum(b.referring_domains)}
              delta={change(b.referring_domains, b.prev_referring_domains)}
            />
            <KpiCard
              label="Authority score"
              value={
                b.authority_score == null ? "Not available" : Number(b.authority_score).toFixed(0)
              }
            />
            <KpiCard label="New links" value={fmtNum(b.new_backlinks)} color="var(--chart-3)" />
            <KpiCard label="Lost links" value={fmtNum(b.lost_backlinks)} color="var(--chart-5)" />
          </KpiGrid>

          <div className="panel p-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <div className="eyebrow">Follow links</div>
                <div className="num text-lg font-semibold">{fmtCompact(b.follow_links)}</div>
              </div>
              <div>
                <div className="eyebrow">Nofollow links</div>
                <div className="num text-lg font-semibold">{fmtCompact(b.nofollow_links)}</div>
              </div>
              <div>
                <div className="eyebrow">Summary date</div>
                <div className="num text-lg font-semibold">{fmtDate(b.date)}</div>
              </div>
              <div>
                <div className="eyebrow">Source</div>
                <div className="text-lg font-semibold">{seoSourceLabel(b.data_source)}</div>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
