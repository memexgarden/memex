/** A fake `chrome.*` event that keeps its listeners in the given array. */
export function createMockChromeEvent<Listener>(listeners: Listener[]) {
  return {
    addListener: (listener: Listener): void => {
      listeners.push(listener);
    },
    removeListener: (listener: Listener): void => {
      const index = listeners.indexOf(listener);
      if (index > -1) {
        listeners.splice(index, 1);
      }
    },
    hasListener: (): boolean => listeners.length > 0,
  };
}
