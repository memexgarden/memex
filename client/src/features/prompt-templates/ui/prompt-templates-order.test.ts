import { expect, it } from "vitest";
import { DEFAULT_PROMPTS } from "../utils/default-prompts";
import { setupTemplateList } from "./test-prompt-templates-app";

const [SUMMARY, FOLLOW_UPS, FACTS] = DEFAULT_PROMPTS.map(({ title }) => title);

it("stores the move of a favorite past the next favorite, across a hidden template", async () => {
  const { logic, sql, first } = await setupTemplateList();
  for (const [index, prompt] of DEFAULT_PROMPTS.entries()) {
    const id = crypto.randomUUID();
    const data = {
      ...prompt,
      id,
      orderPos: (index + 1) * 1000,
      isFavorite: prompt.title !== FOLLOW_UPS,
    };
    await sql.query(
      "insert into public.user_prompt_templates (id, user_id, data) values ($1, $2, $3)",
      [id, first.user.id, JSON.stringify(data)],
    );
  }
  const storedTitles = async () => {
    const { rows } = await sql.query<{ title: string }>(
      `select data->>'title' as title from public.user_prompt_templates
        where user_id = $1 and deleted_at is null
        order by (data->>'orderPos')::numeric`,
      [first.user.id],
    );
    return rows.map(({ title }) => title);
  };
  const favorites = () =>
    logic.getGroupedTemplates(true).find(({ title }) => title === "Favorites")
      ?.templates ?? [];
  const titles = () => favorites().map(({ title }) => title);
  const facts = () => favorites().find(({ title }) => title === FACTS)!.id;
  await logic.initialize();
  expect(titles()).toEqual([SUMMARY, FACTS]);

  await logic.moveTemplate(facts(), "up", favorites());
  expect(await storedTitles()).toEqual([FACTS, SUMMARY, FOLLOW_UPS]);

  // Another visit reads the stored list.
  await logic.cleanup();
  await logic.initialize();
  expect(titles()).toEqual([FACTS, SUMMARY]);

  await logic.moveTemplate(facts(), "down", favorites());
  expect(await storedTitles()).toEqual([SUMMARY, FACTS, FOLLOW_UPS]);
}, 30_000);
