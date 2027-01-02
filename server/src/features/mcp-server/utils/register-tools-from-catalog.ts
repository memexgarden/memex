import { Effect } from "effect";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { getMemexActionApprovalMode } from "@app/common/features/core/utils/agent-actions/agent-action-discovery";
import { buildMemexMcpTools } from "@app/common/features/core/utils/agent-actions/agent-action-mcp-tools";
import {
  createMemexActionInputError,
  getMemexActionPath,
  getMemexActionSection,
  isMemexActionRun,
  MemexActionInputError,
  resolveMemexActionCall,
  type MemexActionTreeView,
} from "@app/common/features/core/utils/agent-actions/agent-action-tree";
import { MEMEX_ACTION_TREE_ENTRIES } from "@app/common/features/core/utils/agent-actions/agent-action-tree-entries";
import type {
  MemexActionDefinition,
  MemexMcpToolDefinition,
  MemexMcpToolName,
} from "@app/common/features/agent-actions/types";
import {
  AI_RUNTIME_SOURCE_REGISTRATION_ENVELOPE_META_KEY,
  AI_RUNTIME_SOURCE_REGISTRATION_ENVELOPE_VERSION,
} from "@app/common/features/ai-runtime/types";
import {
  isProviderNotConfiguredError,
  SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
} from "@app/common/features/self-hosting/types";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { getErrorMessage } from "../../core/utils/error-message";
import type { McpRuntimeContext } from "../types";
import { MCP_BACKEND_TARGET } from "./mcp-backend-actions";
import {
  buildSourceRegistrationEnvelope,
  getSourceBearingPayload,
  summarizeSourcePayload,
} from "./mcp-source-result";
import { buildMcpResponse, type McpToolResponse } from "./mcp-tool-response";
import {
  isInputErrorStatus,
  labelUntrustedContent,
} from "./register-tools-from-catalog-helpers";

type McpToolDefinition = MemexMcpToolDefinition & {
  execute: (args: Record<string, unknown>) => Promise<McpToolResponse>;
};

function requireRuntimeAuthority(
  action: MemexActionDefinition,
  context: McpRuntimeContext,
) {
  if (
    context.authType === "runtime" &&
    getMemexActionApprovalMode(action, "agent") === "required"
  ) {
    throw new Error(
      `${action.id} needs the user's approval, which an agent run cannot give. It was not performed. Tell the user to do it in Memex.`,
    );
  }
}

function requireSourceProtocol(
  action: MemexActionDefinition,
  context: McpRuntimeContext,
) {
  if (
    action.sourceProjection &&
    context.authType === "runtime" &&
    context.sourceProtocolVersion !==
      AI_RUNTIME_SOURCE_REGISTRATION_ENVELOPE_VERSION
  ) {
    throw new Error(
      `Runtime full-content fetch requires source protocol version ${AI_RUNTIME_SOURCE_REGISTRATION_ENVELOPE_VERSION}`,
    );
  }
}

/**
 * Discovery may hide an action that an explicit request can still name.
 * Keep the caller's scopes and approval rules for those requests.
 */
function getActionTreeView(
  context: McpRuntimeContext,
): Effect.Effect<MemexActionTreeView, unknown> {
  return Effect.gen(function* () {
    const grantedScopes = context.enforceScopes
      ? (context.grantedScopes ?? [])
      : undefined;
    if (context.authType === "runtime") {
      return {
        actions: MCP_BACKEND_TARGET.actions,
        grantedScopes,
        surface: "agent" as const,
      };
    }

    const external = MCP_BACKEND_TARGET.actions.filter(
      (action) => MEMEX_ACTION_TREE_ENTRIES[action.id].external,
    );
    const { userId, mcpRuntimeWorkflow } = context.userDeps;
    const flags = new Set(
      external.flatMap(
        (action) => getMemexActionSection(action.id).featureFlagId ?? [],
      ),
    );
    const enabledFlags = new Set<string>();
    for (const flagId of flags) {
      const isEnabled = userId
        ? yield* Effect.tryPromise({
            try: () =>
              mcpRuntimeWorkflow.isFeatureEnabledForUser(
                context.userDeps,
                userId,
                flagId,
              ),
            catch: (error) => error,
          })
        : false;
      if (isEnabled) enabledFlags.add(flagId);
    }
    return {
      actions: external.filter((action) => {
        const { featureFlagId } = getMemexActionSection(action.id);
        return !featureFlagId || enabledFlags.has(featureFlagId);
      }),
      grantedScopes,
      surface: "mcp" as const,
    };
  });
}

function buildActionResponse(
  action: MemexActionDefinition,
  result: Effect.Success<ReturnType<typeof MCP_BACKEND_TARGET.executeAction>>,
  context: McpRuntimeContext,
): McpToolResponse {
  if (result.status !== "completed") {
    throw new Error(
      result.status === "input_required"
        ? `${action.id} requires input: ${result.question}`
        : `${action.id} requires approval before it can complete`,
    );
  }
  const sourcePayload = getSourceBearingPayload({ action, result });
  if (sourcePayload == null) {
    return buildMcpResponse(labelUntrustedContent(result));
  }
  if (
    context.sourceProtocolVersion !==
    AI_RUNTIME_SOURCE_REGISTRATION_ENVELOPE_VERSION
  ) {
    return buildMcpResponse(
      labelUntrustedContent(sourcePayload.output),
      undefined,
      summarizeSourcePayload(sourcePayload),
    );
  }
  return buildMcpResponse(
    labelUntrustedContent(sourcePayload.output),
    undefined,
    summarizeSourcePayload(sourcePayload),
    {
      [AI_RUNTIME_SOURCE_REGISTRATION_ENVELOPE_META_KEY]:
        buildSourceRegistrationEnvelope({
          action,
          result,
          payload: sourcePayload,
        }),
    },
  );
}

const MCP_SOCIAL_PROVIDER_NOT_CONFIGURED_MESSAGE =
  "Saving YouTube and X content is not set up on this server. Ask the server admin to set up a social provider.";

function isSocialProviderNotConfiguredToolError(
  error: unknown,
): Effect.Effect<boolean> {
  if (isProviderNotConfiguredError(error, "social"))
    return Effect.succeed(true);
  const response = (error as { context?: unknown } | null)?.context;
  if (!(response instanceof Response)) return Effect.succeed(false);
  return Effect.tryPromise({
    try: () => response.clone().json(),
    catch: (cause) => cause,
  }).pipe(
    Effect.map(
      (body) => body?.errorCode === SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
    ),
    // A non-JSON error still goes through the original tool error handler.
    Effect.catch(() => Effect.succeed(false)),
  );
}

function callTool(
  toolName: MemexMcpToolName,
  args: Record<string, unknown>,
  view: MemexActionTreeView,
  context: McpRuntimeContext,
): Effect.Effect<McpToolResponse, unknown> {
  return Effect.gen(function* () {
    const call = yield* Effect.try({
      try: () => {
        const resolved = resolveMemexActionCall(args, view);
        if (resolved.kind === "run") {
          requireRuntimeAuthority(resolved.action, context);
          requireSourceProtocol(resolved.action, context);
        }
        return resolved;
      },
      catch: (error) => error,
    });
    if (call.kind === "answer") {
      return buildMcpResponse(call.answer);
    }

    const { action, input } = call;
    const result = yield* MCP_BACKEND_TARGET.executeAction(
      { toolName, actionId: action.id, input, surface: view.surface },
      context,
    ).pipe(
      Effect.catch((error) =>
        isSocialProviderNotConfiguredToolError(error).pipe(
          Effect.flatMap((isNotConfigured) => {
            if (isNotConfigured) {
              return Effect.fail(
                new Error(MCP_SOCIAL_PROVIDER_NOT_CONFIGURED_MESSAGE),
              );
            }
            return error instanceof MemexActionInputError ||
              !isInputErrorStatus(error)
              ? Effect.fail(error)
              : Effect.promise(() => getErrorMessage(error)).pipe(
                  Effect.flatMap((message) =>
                    Effect.fail(
                      createMemexActionInputError(
                        message,
                        action,
                        view.surface,
                      ),
                    ),
                  ),
                );
          }),
        ),
      ),
    );
    return yield* Effect.try({
      try: () => buildActionResponse(action, result, context),
      catch: (error) => error,
    });
  });
}

function needsDiscovery(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => {
    if (message?.method === "tools/list") return true;
    if (message?.method !== "tools/call") return false;
    const { name, arguments: args = {} } = message.params ?? {};
    return (
      (name === "read" || name === "write") &&
      !MCP_BACKEND_TARGET.actions.some((action) =>
        isMemexActionRun(name, args ?? {}, action),
      )
    );
  });
}

export function buildMcpToolDefinitions(
  context: McpRuntimeContext,
  discover = true,
): Effect.Effect<McpToolDefinition[], unknown> {
  return Effect.gen(function* () {
    const view = yield* getActionTreeView(context);
    const { mcpRuntimeWorkflow } = context.userDeps;
    const hideBilling =
      discover &&
      mcpRuntimeWorkflow.selfHosted &&
      (view.grantedScopes == null ||
        view.grantedScopes.includes("api:write")) &&
      (yield* mcpRuntimeWorkflow.readMemexServicesCredentialKind()) === null;
    const discovery = hideBilling
      ? {
          ...view,
          actions: view.actions.filter(
            (action) => action.id !== "billing.checkout",
          ),
        }
      : view;
    return buildMemexMcpTools(discovery).map((tool) => ({
      ...tool,
      execute: (args: Record<string, unknown>) => {
        // Discovery does not change the authority of an explicit checkout.
        const checkout =
          getMemexActionPath(args) === "billing.checkout" &&
          args.input !== undefined;
        return runBoundaryEffect(
          callTool(tool.name, args, checkout ? view : discovery, context),
        );
      },
    }));
  });
}

export function registerMcpToolsFromCatalog(
  server: McpServer,
  context: McpRuntimeContext,
  parsedBody: unknown,
): Effect.Effect<void, unknown> {
  return buildMcpToolDefinitions(context, needsDiscovery(parsedBody)).pipe(
    Effect.map((tools) => {
      for (const tool of tools) {
        server.registerTool(
          tool.name,
          {
            title: tool.title,
            description: tool.description,
            annotations: tool.annotations,
            inputSchema: tool.inputSchema,
          },
          async (args) => {
            try {
              return await tool.execute(args);
            } catch (error) {
              const message = await getErrorMessage(error);
              if (error instanceof Error && error.message === message) {
                throw error;
              }
              throw new Error(message);
            }
          },
        );
      }
      if (context.authType === "runtime") {
        server.server.setRequestHandler(ListToolsRequestSchema, async () => ({
          tools: tools.map(
            ({ name, title, description, annotations, jsonSchema }) => ({
              name,
              title,
              description,
              annotations,
              inputSchema: { ...jsonSchema, type: "object" as const },
            }),
          ),
        }));
      }
    }),
  );
}
