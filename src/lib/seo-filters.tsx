import { createContext, useContext, useMemo, type ReactNode } from "react";

import { useSeoLocations, type SeoLocationRow } from "@/lib/api";
import { useFilters } from "@/lib/filters";

/**
 * SEO filters are extra to the global date and country filters. They live in
 * the URL so a filtered ranking view can be shared, and so moving between the
 * /web sections keeps the same engine, device, place and keyword.
 *
 * A ranking always belongs to one place. `locationId` is the id of the one
 * seo_locations row that matches the chosen region/city, never a name match
 * that could pull two countries together.
 */
export interface SeoSearch {
  engine?: string;
  device?: string;
  language?: string;
  state?: string;
  city?: string;
  source?: string;
  q?: string;
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Validate the URL search params; empty values are dropped from the URL. */
export function parseSeoSearch(raw: Record<string, unknown>): SeoSearch {
  const out: SeoSearch = {};
  const engine = text(raw["engine"]);
  const device = text(raw["device"]);
  const language = text(raw["language"]);
  const state = text(raw["state"]);
  const city = text(raw["city"]);
  const source = text(raw["source"]);
  const q = text(raw["q"]);
  if (engine) out.engine = engine;
  if (device) out.device = device;
  if (language) out.language = language;
  if (state) out.state = state;
  if (city) out.city = city;
  if (source) out.source = source;
  if (q) out.q = q;
  return out;
}

export const SEO_ENGINES = [
  { id: "google", label: "Google" },
  { id: "bing", label: "Bing" },
  { id: "yandex", label: "Yandex" },
];

export const SEO_DEVICES = [
  { id: "desktop", label: "Desktop" },
  { id: "mobile", label: "Mobile" },
  { id: "tablet", label: "Tablet" },
];

export const SEO_LANGUAGES = [
  { id: "en", label: "English" },
  { id: "hi", label: "Hindi" },
  { id: "ar", label: "Arabic" },
  { id: "de", label: "German" },
  { id: "fr", label: "French" },
  { id: "es", label: "Spanish" },
  { id: "it", label: "Italian" },
  { id: "nl", label: "Dutch" },
  { id: "pl", label: "Polish" },
  { id: "pt", label: "Portuguese" },
  { id: "ru", label: "Russian" },
];

/** Where a rank came from. "manual" is a CSV import; nothing is scraped. */
export const SEO_SOURCES = [
  { id: "gsc", label: "Search Console" },
  { id: "manual", label: "CSV import" },
  { id: "semrush", label: "Semrush" },
  { id: "dataforseo", label: "DataForSEO" },
  { id: "demo", label: "Demo" },
];

/** The eight SEO screens. One sidebar item opens all of them. */
export const SEO_SECTIONS = [
  { to: "/web", label: "Overview" },
  { to: "/web/keywords", label: "Keywords" },
  { to: "/web/locations", label: "Locations" },
  { to: "/web/organic", label: "Organic traffic" },
  { to: "/web/opportunities", label: "Opportunities" },
  { to: "/web/backlinks", label: "Backlinks" },
  { to: "/web/audit", label: "Technical audit" },
  { to: "/web/workbook", label: "Search Console sheets" },
  { to: "/web/reports", label: "Reports" },
] as const;

export type SeoPath = (typeof SEO_SECTIONS)[number]["to"];

/**
 * The section a filter change must stay on. A filter update navigates to this
 * path, so changing the engine on the keywords screen cannot send the reader
 * back to the overview. An unknown path falls back to the overview.
 */
export function seoSectionPath(pathname: string): SeoPath {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const hit = SEO_SECTIONS.find(
    (section) =>
      section.to !== "/web" && (path === section.to || path.startsWith(`${section.to}/`)),
  );
  return hit?.to ?? "/web";
}

export const seoSourceLabel = (id: string) => SEO_SOURCES.find((s) => s.id === id)?.label ?? id;

const uniqueNames = (values: (string | null)[]) =>
  Array.from(new Set(values.filter((v): v is string => Boolean(v)))).sort();

/** Region and city names that hold a saved place for the chosen countries. */
export function placeOptions(locations: SeoLocationRow[], countries: string[], state: string) {
  const rows = locations.filter((l) => !countries.length || countries.includes(l.country_code));
  return {
    states: uniqueNames(rows.filter((l) => l.location_type !== "country").map((l) => l.state_name)),
    cities: uniqueNames(
      rows
        .filter((l) => l.location_type === "city" && (!state || l.state_name === state))
        .map((l) => l.city_name),
    ),
  };
}

/**
 * Turn a region/city name into one location id. If the name fits more than one
 * country, no place filter is applied and the screen says why: mixing two
 * cities would produce a rank that belongs to neither.
 */
export function resolveSeoLocation(
  locations: SeoLocationRow[],
  opts: { countries: string[]; state: string; city: string },
): { locationId: number | undefined; note: string | undefined } {
  if (!opts.city && !opts.state) return { locationId: undefined, note: undefined };
  const inCountries = (l: SeoLocationRow) =>
    !opts.countries.length || opts.countries.includes(l.country_code);
  const rows = opts.city
    ? locations.filter(
        (l) =>
          l.location_type === "city" &&
          l.city_name === opts.city &&
          inCountries(l) &&
          (!opts.state || l.state_name === opts.state),
      )
    : locations.filter(
        (l) => l.location_type === "state" && l.state_name === opts.state && inCountries(l),
      );

  const only = rows.length === 1 ? rows[0] : undefined;
  if (only) return { locationId: only.id, note: undefined };
  if (!rows.length) {
    return {
      locationId: undefined,
      note: "No place with this name is saved for the selected countries, so the place filter is not applied.",
    };
  }
  return {
    locationId: undefined,
    note: "This place name exists in more than one country. Choose one country to filter by place.",
  };
}

export interface SeoFiltersValue {
  search: SeoSearch;
  engine: string;
  device: string;
  language: string;
  state: string;
  city: string;
  source: string;
  q: string;
  /** One place, resolved from region/city. Undefined means all places. */
  locationId: number | undefined;
  locationNote: string | undefined;
  active: boolean;
  set: (patch: Record<string, string | undefined>) => void;
  reset: () => void;
}

const SeoFiltersContext = createContext<SeoFiltersValue | null>(null);

export function SeoFiltersProvider({
  search,
  set,
  reset,
  children,
}: {
  search: SeoSearch;
  set: (patch: Record<string, string | undefined>) => void;
  reset: () => void;
  children: ReactNode;
}) {
  const filters = useFilters();
  const locations = useSeoLocations();

  const value = useMemo<SeoFiltersValue>(() => {
    const place = resolveSeoLocation(locations.data ?? [], {
      countries: filters.countries,
      state: search.state ?? "",
      city: search.city ?? "",
    });
    return {
      search,
      engine: search.engine ?? "",
      device: search.device ?? "",
      language: search.language ?? "",
      state: search.state ?? "",
      city: search.city ?? "",
      source: search.source ?? "",
      q: search.q ?? "",
      locationId: place.locationId,
      locationNote: place.note,
      active: Object.keys(search).length > 0,
      set,
      reset,
    };
  }, [search, locations.data, filters.countries, set, reset]);

  return <SeoFiltersContext.Provider value={value}>{children}</SeoFiltersContext.Provider>;
}

export function useSeoFilters() {
  const ctx = useContext(SeoFiltersContext);
  if (!ctx) throw new Error("useSeoFilters must be used inside SeoFiltersProvider");
  return ctx;
}

/** Hook options shared by the SEO queries: empty strings become undefined. */
export function seoQueryFilters(seo: SeoFiltersValue) {
  return {
    engine: seo.engine || undefined,
    device: seo.device || undefined,
    language: seo.language || undefined,
    locationId: seo.locationId,
    source: seo.source || undefined,
    search: seo.q || undefined,
  };
}
