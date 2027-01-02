import { Effect } from "effect";

export const load = <Module>(importModule: () => Promise<Module>) =>
  Effect.tryPromise({ try: importModule, catch: (error) => error });
