import { expect, it, onTestFinished } from "vitest";
import { createEnrichment } from "../../content-enrichment/logic/test-paid-enrichment";
import { createTestBackend } from "../../core/tests/api";
import { loadYoutubeChannelAboutFixture } from "../testing/fixtures";
import type { YoutubeChannelInfo } from "../types";

const { channelInfo: recorded, rawBody } = loadYoutubeChannelAboutFixture();
const channelInfo: YoutubeChannelInfo = {
  ...recorded,
  country: Reflect.get(rawBody, "country"),
};
const country = "belgium";

/** Enriches a stored channel. Returns the answer and the row after it. */
async function enrichChannel(metadata: object, answer: YoutubeChannelInfo) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const channel = await createEnrichment({
    backend,
    saved: {
      type: "youtubeChannel",
      isShared: true,
      metadata,
      overrides: { youtubeChannels: { fetchChannelInfo: async () => answer } },
    },
    faults: {},
  });
  const output =
    await channel.deps.contentEnrichmentWorkflow.enrichYoutubeChannelContent(
      { entity_id: channel.id },
      channel.deps,
    );
  return { id: channel.id, output, stored: (await channel.readRow()).metadata };
}

it("adds the country to a channel that was saved without it", async () => {
  const saved = {
    title: channelInfo.title,
    description: channelInfo.description,
    channel_handle: channelInfo.channelHandle,
    avatar: channelInfo.avatar,
  };

  const { output, stored } = await enrichChannel(saved, channelInfo);

  expect(output).toMatchObject({ success: true, updated: true });
  expect(stored).toMatchObject({ ...saved, country });
}, 60_000);

it("stores the text of a channel that has no images, and says so", async () => {
  const { output, stored } = await enrichChannel(
    { title: channelInfo.title },
    { ...channelInfo, avatar: [], banner: [] },
  );

  expect(output).toEqual({
    success: true,
    updated: true,
    message: "YouTube channel has no avatar or banner",
  });
  expect(stored).toMatchObject({ description: channelInfo.description });
  expect(stored).not.toHaveProperty("media");
}, 60_000);

it("keeps the stored text when YouTube answers without a title and description", async () => {
  const saved = {
    title: channelInfo.title,
    description: channelInfo.description,
  };

  const { stored } = await enrichChannel(saved, {
    id: channelInfo.id,
    title: " ",
    country: channelInfo.country,
  });

  expect(stored).toMatchObject({ ...saved, country });
}, 60_000);

it("names a channel by its ID when no title is known", async () => {
  const { id, stored } = await enrichChannel({}, { id: channelInfo.id });

  // The row has its own ID as the ID of the channel.
  expect(stored).toMatchObject({ title: id, description: "" });
}, 60_000);
