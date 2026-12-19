import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vitest";

import { routeTree } from "@/routeTree.gen";
import { SEO_SECTIONS, seoSectionPath } from "@/lib/seo-filters";

// The authenticated layout asks Supabase for the current user. A stub keeps this
// routing test off the network; no data query runs in these cases.
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "test-user", app_metadata: {} } } }) },
  },
}));

const routerAt = (path: string) =>
  createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient: new QueryClient() },
  });

describe("SEO filter routing", () => {
  it("keeps every section path, including a trailing slash", () => {
    for (const section of SEO_SECTIONS) {
      expect(seoSectionPath(section.to)).toBe(section.to);
    }
    expect(seoSectionPath("/web/")).toBe("/web");
    expect(seoSectionPath("/overview")).toBe("/web");
  });

  it("stays on the current section when a filter changes", async () => {
    const router = routerAt("/web/keywords");
    await router.load();

    // What the layout does on a filter change.
    await router.navigate({
      to: seoSectionPath(router.state.location.pathname),
      search: { engine: "google" },
    });

    expect(router.state.location.pathname).toBe("/web/keywords");
    expect(router.state.location.search).toEqual({ engine: "google" });
  });
});
