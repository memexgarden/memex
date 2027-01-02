// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "fetch": { "disableSameOriginPolicy": true } } }
import { cleanup, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import youtubeVideoFixture from "@/features/testing/fixtures/content-types/youtube-video.json";
import type { getDatabaseClient } from "@/features/core/live/setup/database-client";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { BlogPostRoute } from "./blog-post-route";

const database = vi.hoisted(
  (): { client?: ReturnType<typeof getDatabaseClient> } => ({}),
);

// The website takes the address of its instance from the build.
vi.mock(
  import("@/features/core/live/setup/database-client"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    getDatabaseClient: () => database.client!,
  }),
);

afterEach(cleanup);

const { title } = youtubeVideoFixture.videoInfo;

const BlogSite = () => (
  <MemoryRouter initialEntries={["/blog/captured-post"]}>
    <Routes>
      <Route path="/blog/:slug" element={<BlogPostRoute />} />
    </Routes>
  </MemoryRouter>
);

it("keeps the shown post when the site renders again", async () => {
  const { sql, db, paths } = await setupSharedReadApp();
  // The setup brings its own window. React needs the one of this test.
  vi.unstubAllGlobals();
  database.client = db;
  await sql.query(
    "insert into public.blog_posts (slug, data) values ($1, $2)",
    ["captured-post", JSON.stringify({ slug: "captured-post", title })],
  );
  const { rerender } = renderInApp(<BlogSite />);
  const heading = await screen.findByRole(
    "heading",
    { name: title },
    { timeout: 10_000 },
  );

  rerender(<BlogSite />);

  expect(heading.isConnected).toBe(true);
  expect(screen.queryByText("Loading...")).toBeNull();
  expect(paths.filter((path) => path === "blog_posts")).toHaveLength(1);
}, 30_000);
