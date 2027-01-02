import { connect } from "node:net";
import { Effect } from "effect";

const ADMIN_SOCKET = "/run/memex-admin.sock";

export function requestAdmin(request, socketPath = ADMIN_SOCKET) {
  return Effect.callback((resume) => {
    const socket = connect(socketPath);
    let response = "";
    socket.setEncoding("utf8");
    socket.setTimeout(request.operation === "restart" ? 15_000 : 31 * 60_000);
    socket.once("timeout", () =>
      socket.destroy(new Error("Memex admin request timed out")),
    );
    socket.once("error", (error) => resume(Effect.fail(error)));
    socket.on("data", (chunk) => {
      response += chunk;
    });
    socket.once("end", () => {
      if (response === "ok\n") resume(Effect.void);
      else
        resume(
          Effect.fail(
            new Error(response.trim() || "Memex admin closed the connection"),
          ),
        );
    });
    socket.end(JSON.stringify(request));
    return Effect.sync(() => socket.destroy());
  });
}
