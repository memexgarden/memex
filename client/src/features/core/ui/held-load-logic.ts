import { Logic } from "@app/common/features/core/logic/logic";

type Deps<Key> = {
  reader: { hold(key: Key): () => void; ensure(key: Key): Promise<void> };
  scope: Key;
  /** Re-acquire after GlobalLogic resets the reader on a session change. */
  userId: string | null;
};

/** Keeps shared server data fresh while at least one view displays it. */
export class HeldLoadLogic<Key> extends Logic<
  Deps<Key>,
  Record<string, never>
> {
  constructor(deps: Deps<Key>) {
    super({ deps, initialState: {} });
  }
  protected override async onInitialize() {
    const { reader, scope } = this.deps;
    this.registerCleanup(reader.hold(scope));
    await reader.ensure(scope);
  }
}
