import { cva } from "class-variance-authority";

/** Keeps the text styles of the page out of everything below it. */
export const shadowRootIsolationVariants = cva(
  "block relative font-sans text-base text-foreground **:box-border",
  {
    variants: {
      touchPassthrough: {
        true: "size-full overflow-visible pointer-events-none select-none",
        false: "size-full pointer-events-auto select-auto",
      },
    },
  },
);
