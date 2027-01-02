export const steps: string[];
export function databaseLabel(url: string): string;
export function authorize(options: {
  step: string;
  apply: boolean;
  urls: { source: string; target: string };
  confirmed: { source?: string; target?: string };
}): string[];
