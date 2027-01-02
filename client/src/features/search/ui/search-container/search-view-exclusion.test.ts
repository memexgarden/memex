import { expect, it } from "vitest";
import { runOnTestServer } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import webFixture from "@/features/testing/fixtures/content-types/web.json";
import youtubeVideoFixture from "@/features/testing/fixtures/content-types/youtube-video.json";
import { setupSearchApp } from "./test-search-app";

runOnTestServer();

it("keeps the PDFs that a stored view excludes out of a narrower filter", async () => {
  const { logic, sql, firstUser, bgModules } = await setupSearchApp();
  const save = async (type: string, metadata: object) => {
    const { rows } = await sql.query<{ id: string }>(
      "insert into public.content_entities (user_id, type, metadata) values ($1, $2, $3) returning id",
      [firstUser.id, type, JSON.stringify(metadata)],
    );
    await sql.query(
      "insert into public.user_content_entities (user_id, content_id) values ($1, $2)",
      [firstUser.id, rows[0].id],
    );
    return rows[0].id;
  };
  const web = await save("web", { url: webFixture.url });
  const pdf = await save("pdf", { url: "https://arxiv.org/pdf/2302.13971" });
  const video = await save("youtube", {
    title: youtubeVideoFixture.videoInfo.title,
  });
  await bgModules.search.createView({
    title: "Without PDFs",
    scope: {
      version: 1,
      expression: {
        type: "not",
        child: { type: "contentType", contentType: "pdf" },
      },
    },
  });
  const shownIds = () =>
    logic.state.loadState === "success"
      ? logic.state.filteredResults.map(({ id }) => id).sort()
      : logic.state.loadState;
  await logic.initialize();
  await expect
    .poll(shownIds, { timeout: 10_000 })
    .toEqual([web, pdf, video].sort());

  const { views } = await bgModules.search.listViews({});
  const [view] = views;
  await logic.selectDashboardView(view.id, { view });
  await expect.poll(shownIds, { timeout: 10_000 }).toEqual([web, video].sort());

  await logic.toggleContentType("web");
  await expect.poll(shownIds, { timeout: 10_000 }).toEqual([web]);

  // The filter of the user cannot bring back what the view excludes.
  await logic.toggleContentType("pdf");
  await logic.toggleContentType("pdf");
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(shownIds()).toEqual([web]);
  expect(logic.state).toMatchObject({
    contentTypes: ["web"],
    excludedContentTypes: ["pdf"],
  });
}, 60_000);
