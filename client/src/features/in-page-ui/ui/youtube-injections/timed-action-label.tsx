/**
 * Shows the time when the person comes to the button. In a narrow bar only the
 * tooltip shows it, because a wider button would push others to the next row.
 */
export function TimedActionLabel({
  label,
  timestamp,
}: {
  label: string;
  timestamp: string;
}) {
  return (
    <span className="inline-flex min-w-0 items-center">
      <span className="truncate">{label}</span>
      <span
        aria-hidden="true"
        className="inline-flex max-w-0 shrink-0 overflow-hidden whitespace-nowrap opacity-0 tabular-nums @4xl:group-hover/timed-action:max-w-20 @4xl:group-hover/timed-action:opacity-100 @4xl:group-focus-visible/timed-action:max-w-20 @4xl:group-focus-visible/timed-action:opacity-100 motion-safe:transition-all motion-safe:duration-200 motion-safe:ease-out"
      >
        <span className="ms-2 text-muted-foreground">{timestamp}</span>
      </span>
    </span>
  );
}
