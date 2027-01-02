/**
 * The logger of the app is TypeScript that needs a build. This service has
 * none, and its package holds only this folder. Callers give the output of
 * `formatDatabaseError`, because an error can contain credentials.
 */
export class ConsoleLogger {
  /**
   * @param {string} message
   * @param {string} error
   */
  warn(message, error) {
    console.warn(message, error);
  }

  /**
   * @param {string} message
   * @param {string} error
   */
  error(message, error) {
    console.error(message, error);
  }
}
