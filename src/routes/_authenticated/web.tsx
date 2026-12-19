import {
  createFileRoute,
  Outlet,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { useCallback } from "react";

import { DemoNote, PageHeader } from "@/components/app/page";
import { SeoFilterBar, SeoNav } from "@/components/app/seo-nav";
import {
  parseSeoSearch,
  seoSectionPath,
  SeoFiltersProvider,
  type SeoSearch,
} from "@/lib/seo-filters";

export const Route = createFileRoute("/_authenticated/web")({
  head: () => ({
    meta: [
      { title: "Website & SEO Intelligence \u2014 Prakash Pump" },
      {
        name: "description",
        content:
          "Website traffic and search rankings by keyword, country, state and city for Prakash Pump.",
      },
      { property: "og:title", content: "Website & SEO Intelligence \u2014 Prakash Pump" },
      {
        property: "og:description",
        content:
          "Website traffic and search rankings by keyword, country, state and city for Prakash Pump.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  // The SEO filters live here, so every section below shares one URL state.
  validateSearch: (raw: Record<string, unknown>) => parseSeoSearch(raw),
  component: WebLayout,
});

function WebLayout() {
  const search = useSearch({ from: "/_authenticated/web" });
  const section = seoSectionPath(useLocation({ select: (l) => l.pathname }));
  const navigate = useNavigate();

  // The filter bar navigates to the current section by name, so a filter change
  // stays on the same screen and only the search params change.
  const go = useCallback(
    (next: SeoSearch) => {
      void navigate({ to: section, search: next, replace: true });
    },
    [navigate, section],
  );

  const set = useCallback(
    (patch: Record<string, string | undefined>) => go(parseSeoSearch({ ...search, ...patch })),
    [go, search],
  );

  const reset = useCallback(() => go({}), [go]);

  return (
    <SeoFiltersProvider search={search} set={set} reset={reset}>
      <PageHeader
        eyebrow="04 · Website & SEO"
        title="Website & search intelligence"
        description="Traffic on prakashpump.com and the search positions behind it, by keyword, country, state and city. Each rank belongs to one place."
        filters={["date", "country"]}
      />
      <SeoNav />
      <SeoFilterBar />
      <Outlet />
      <DemoNote />
    </SeoFiltersProvider>
  );
}
