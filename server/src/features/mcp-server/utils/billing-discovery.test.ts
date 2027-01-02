import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { openIsolatedDatabase } from "~/features/core/tests/isolated-database";
import { MemexServicesStorage } from "~/features/memex-services/storage/memex-services-storage";
import { createMcpDeps } from "../handlers/test-oauth-linking-harness";
import { buildMcpToolDefinitions } from "./register-tools-from-catalog";

it("offers checkout on hosted Memex and while the instance has a memex.garden account", async () => {
  const instance = await openIsolatedDatabase();
  onTestFinished(() => instance.close());
  const userId = await instance.createUser();
  const { db } = instance;
  const credentials = new MemexServicesStorage({ db });
  const deps = createMcpDeps({
    db,
    request: new Request("http://localhost/api/mcp"),
  });
  const toolsFor = (selfHosted: boolean) => {
    const userDeps = {
      ...deps,
      userId,
      mcpRuntimeWorkflow: {
        ...deps.mcpRuntimeWorkflow,
        selfHosted,
        readMemexServicesCredentialKind: () => credentials.readCredentialKind(),
      },
    };
    return (
      authType: "apiKey" | "runtime",
      grantedScopes = ["api:read", "api:write"],
    ) =>
      Effect.runPromise(
        buildMcpToolDefinitions({
          userDeps,
          authType,
          grantedScopes,
          enforceScopes: authType === "runtime",
        }),
      );
  };
  const local = toolsFor(true);
  const hosted = toolsFor(false);
  const check = async (
    tools: Awaited<ReturnType<typeof local>>,
    visible: boolean,
  ) => {
    const read = tools.find((tool) => tool.name === "read")!;
    for (const tool of tools) {
      expect(tool.description.includes("Buy credits")).toBe(visible);
    }
    const { sections } = (await read.execute({})).structuredContent;
    expect(
      (sections as { path: string }[]).some(
        (section) => section.path === "billing",
      ),
    ).toBe(visible);
    for (const path of ["billing", "billing.checkout"]) {
      const details = read.execute({ path });
      if (visible)
        await expect(details).resolves.toMatchObject({
          structuredContent: path === "billing" ? { section: path } : { path },
        });
      else
        await expect(details).rejects.toThrow(
          /not available|No Memex section|missing required scope/,
        );
    }
  };
  await check(await hosted("apiKey"), true);
  await check(await local("apiKey"), false);
  const agent = await local("runtime");
  await check(agent, false);
  const write = agent.find((tool) => tool.name === "write")!;
  await expect(
    write.execute({ path: "billing.checkout", input: {} }),
  ).rejects.toThrow("billing.checkout needs the user's approval");
  for (const kind of ["instance-token", "api-key"] as const) {
    await Effect.runPromise(
      credentials.saveEncryptedCredential({
        kind,
        encrypted: { ciphertext: crypto.randomUUID(), iv: crypto.randomUUID() },
      }),
    );
    await check(await local("apiKey"), true);
    await check(await local("runtime"), true);
    await check(await local("runtime", ["api:read"]), false);
    await Effect.runPromise(credentials.removeCredential());
    await check(await local("apiKey"), false);
  }
});
