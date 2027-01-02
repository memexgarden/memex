import { expect, it, onTestFinished } from "vitest";
import type { DemoShadowUpdate } from "../services/types";
import { InMemoryDemoStorage } from "../storage/in-memory-demo-storage";
import { createDemoTagEntity } from "../types";
import {
  addDemoContentEntities,
  addDemoReferences,
  createDemoAnnotationEntity,
} from "../utils/shadow-store";
import { DemoShadowBackgroundLogic } from "./demo-shadow-background-logic";

/** Tabs of one demo. A saved state reaches the other tabs in `deliver`. */
async function openTabs() {
  const sent: { from: number; update: DemoShadowUpdate }[] = [];
  const listeners: ((update: DemoShadowUpdate) => void)[] = [];
  const openTab = async (index: number) => {
    const tab = new DemoShadowBackgroundLogic({
      demoMode: { shadowSessionId: "demo-session" } as never,
      storage: new InMemoryDemoStorage(),
      syncService: {
        listen: (listener) => {
          listeners[index] = listener;
          return () => {};
        },
        notifyUpdate: (update) => sent.push({ from: index, update }),
        dispose: () => {},
      },
    });
    await tab.initialize();
    onTestFinished(() => tab.cleanup());
    return tab;
  };
  const tabs = [await openTab(0), await openTab(1)] as const;
  const deliver = () => {
    for (const { from, update } of sent.splice(0)) listeners[1 - from](update);
  };
  return { tabs, deliver };
}

const note = (id: string) =>
  createDemoAnnotationEntity({ id, metadata: {}, tagIds: [] });

it("keeps the saves that two tabs made at the same time", async () => {
  const { tabs, deliver } = await openTabs();
  for (const [index, tab] of tabs.entries()) {
    addDemoContentEntities(tab, [note(`note-${index}`)]);
    addDemoReferences({
      store: tab,
      sourceId: "page",
      targetIds: [`note-${index}`],
    });
    tab.update((state) => ({
      ...state,
      tagEntities: {
        ...state.tagEntities,
        [`tag-${index}`]: createDemoTagEntity({
          id: `tag-${index}`,
          name: `Tag ${index}`,
        }),
      },
      tagFolders: Object.fromEntries(
        Object.entries(state.tagFolders).map(([id, folder]) => [
          id,
          {
            ...folder,
            members: [{ id: `tag-${index}`, type: "tag", position: 1 }],
          },
        ]),
      ),
    }));
  }
  deliver();

  for (const tab of tabs) {
    const state = tab.getState();
    expect(Object.keys(state.contentEntities).sort()).toEqual([
      "note-0",
      "note-1",
    ]);
    expect(Object.keys(state.tagEntities).sort()).toEqual(["tag-0", "tag-1"]);
    expect(
      Object.values(state.tagFolders)[0]
        .members.map(({ id }) => id)
        .sort(),
    ).toEqual(["tag-0", "tag-1"]);
    expect(
      state.referencesByContentEntityId.page.contentEntityIds
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["note-0", "note-1"]);
  }
});

it("keeps the later change of one note in both tabs", async () => {
  const { tabs, deliver } = await openTabs();
  const [first, second] = tabs;
  addDemoContentEntities(first, [note("note")]);
  deliver();
  const saved = first.getState().contentEntities.note;
  addDemoContentEntities(first, [
    { ...saved, private: true, updated_at: saved.updated_at + 2 } as never,
  ]);
  addDemoContentEntities(second, [
    { ...saved, updated_at: saved.updated_at + 1 },
  ]);
  deliver();

  for (const tab of tabs)
    expect(tab.getState().contentEntities.note).toMatchObject({
      private: true,
      updated_at: saved.updated_at + 2,
    });
});
