import type { BackendProbe, TestAccount } from "./fixtures.ts";

interface AnnotationLink {
  source_id: string;
}

/** Ids of the account's notes linked to the page. */
export async function noteIdsOf(
  backend: BackendProbe,
  account: TestAccount,
  pageId: string,
): Promise<string[]> {
  const links = await backend.rows<AnnotationLink>(
    account,
    "content_entities_relationships",
    { select: "source_id", target_id: `eq.${pageId}` },
  );
  if (links.length === 0) return [];
  const rows = await backend.rows<{ id: string }>(account, "content_entities", {
    select: "id",
    type: "eq.annotation",
    id: `in.(${links.map((link) => link.source_id).join(",")})`,
  });
  return rows.map((row) => row.id).sort();
}

export async function noteText(
  backend: BackendProbe,
  account: TestAccount,
  noteId: string,
): Promise<string> {
  const rows = await backend.rows<Record<string, unknown>>(
    account,
    "content_entities",
    { select: "*", id: `eq.${noteId}` },
  );
  return JSON.stringify(rows[0] ?? null);
}
