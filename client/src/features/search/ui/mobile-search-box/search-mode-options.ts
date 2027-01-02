import {
  BotIcon,
  BrainIcon,
  FileTextIcon,
  SearchIcon,
} from "@/features/icons/ui";

export const pageSearchOption = {
  value: "page",
  label: "Page",
  menuLabel: "This page",
  description: "Search within this page",
  ariaLabel: "Search this page",
  icon: FileTextIcon,
  tooltip: "Searches only within the current page.",
} as const;

export const librarySearchOptions = [
  {
    value: "lexical",
    label: "Text",
    menuLabel: "Text Search",
    description: "Exact words or phrases",
    ariaLabel: "Use text search",
    icon: SearchIcon,
    tooltip: "Searches for exact words and phrases in your saved content.",
  },
  {
    value: "hybrid",
    label: "AI",
    menuLabel: "AI Search",
    description: "For meaning and vague memories",
    ariaLabel: "Use AI search",
    icon: BrainIcon,
    tooltip:
      "Searches by meaning, not just keywords. Best for broad, multilingual, or fuzzy queries when you’re not sure about how exactly things were written.",
  },
] as const;

export const askLibraryOption = {
  value: "ask",
  label: "Ask",
  menuLabel: "Ask your library",
  description: "Get answers from everything you saved",
  ariaLabel: "Ask AI",
  icon: BotIcon,
} as const;
