import { CommentIcon, type AppIcon } from "@/features/icons/ui";

// Lucide draws the bubble first, then the three text strokes. Keep a
// contrasting edge on dark surfaces without changing the black interior.
export function filledCommentClass(icon: AppIcon, filled?: boolean) {
  return filled && icon === CommentIcon
    ? "opacity-100 contrast-200 fill-foreground stroke-foreground dark:fill-background [&>path:not(:first-child)]:stroke-background dark:[&>path:not(:first-child)]:stroke-foreground"
    : undefined;
}
