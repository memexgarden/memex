import { getHostedMemexUrl } from "@/features/core/utils/memex-url-utils";

export function UsageDataExplanationLink() {
  return (
    <a
      className="whitespace-nowrap underline underline-offset-4"
      href={getHostedMemexUrl("/privacy#usage")}
      target="_blank"
      rel="noopener noreferrer"
    >
      How this works
    </a>
  );
}
