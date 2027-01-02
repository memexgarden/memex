import { expect } from "e2e";
import { test, signIn } from "../../fixtures.ts";
import { videoNote } from "../../fixtures-video-note.ts";
import { EmbeddedNotePageObject } from "../../page-objects/embedded-note-page-object.ts";

for (const { title, withTranscript } of [
  {
    title:
      "a shared note keeps its transcript player and the next range in its sentence",
    withTranscript: true,
  },
  {
    title:
      "a shared note shows a player above the sentence containing its first range",
    withTranscript: false,
  },
]) {
  test(title, async ({ accounts, browser, evidence, app }) => {
    const account = await accounts.create();
    await videoNote(account, browser, withTranscript);
    await signIn(app, browser, account);
    const note = new EmbeddedNotePageObject(app, browser);
    await note.open();
    if (withTranscript) await expect(note.transcriptControl).toBeVisible();
    await expect(note.sentence).toContainText("this exchange.");
    await expect(note.time("Jump to start time 08:12")).toBeVisible();
    await expect(
      note.time(
        "Jump to end time 08:20 on How I Learned to Stop Worrying and Love Nuclear Waste",
      ),
    ).toBeVisible();
    await expect.poll(() => note.playerVisible()).toBe(true);
    await evidence.capture(
      withTranscript ? "embedded-video-note" : "first-inline-range",
      note.article,
    );
  });
}
