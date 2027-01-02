import { toSafeRecordingEvent } from "./recording-privacy";
import {
  getSafeCampaign,
  getSafeReferrer,
  toSafeHost,
  toSafePageUrl,
  toSafePath,
  toSafeWord,
} from "./safe-values";
import type { IsStyleClass } from "./style-classes";

type Properties = Record<string, unknown>;

export interface OutgoingEvent {
  event: string;
  properties: Properties;
  $set?: Properties;
  $set_once?: Properties;
}

/** The events of the PostHog library that Memex uses. It drops all others. */
const LIBRARY_EVENTS = new Set([
  "$pageview",
  "$pageleave",
  "$autocapture",
  "$rageclick",
  "$dead_click",
  "$identify",
  "$snapshot",
]);

/** Technical values that say nothing about saved content. */
const KEPT_PROPERTIES = new Set([
  "token",
  "distinct_id",
  "$anon_distinct_id",
  "$device_id",
  "$session_id",
  "$window_id",
  "$pageview_id",
  "$insert_id",
  "$time",
  "$lib",
  "$lib_version",
  "$browser",
  "$browser_version",
  "$os",
  "$os_version",
  "$device_type",
  "$screen_height",
  "$screen_width",
  "$viewport_height",
  "$viewport_width",
  "$event_type",
  "$is_identified",
  "$process_person_profile",
  "$cookieless_mode",
  "$recording_status",
  "$snapshot_bytes",
  "$snapshot_source",
  "$prev_pageview_id",
  "$prev_pageview_duration",
  "$prev_pageview_last_scroll_percentage",
  "$prev_pageview_max_scroll_percentage",
  "$dead_click_event_timestamp",
  "$dead_click_absolute_delay_ms",
  "$dead_click_absolute_timeout",
]);

/** The values of Memex's own events. */
const WORD_PROPERTIES = new Set([
  "screen",
  "step",
  "provider",
  "content_type",
  "mode",
  "outcome",
  "context",
  "severity",
  "action",
  "server",
  "surface",
  "release",
  "control",
]);
const FIGURE_PROPERTIES = new Set([
  "extension_installed",
  "result_count",
  "succeeded",
  "duration_ms",
]);

interface EventRules {
  isKnownEvent: (name: string) => boolean;
  /**
   * The page before Memex. Left out where its site says too much: before a
   * self-hosted server it is often on the same private network, and before
   * the address of a saved page it can be that page.
   */
  referrer?: string;
  /** Only for a page that records. */
  isStyleClass?: IsStyleClass;
}

function safeProperty(
  name: string,
  value: unknown,
  { isStyleClass = () => false }: EventRules,
): unknown {
  if (KEPT_PROPERTIES.has(name)) return value;
  if (WORD_PROPERTIES.has(name)) return toSafeWord(value) || undefined;
  if (FIGURE_PROPERTIES.has(name))
    return typeof value === "number" || typeof value === "boolean"
      ? value
      : undefined;
  switch (name) {
    case "$host":
      return toSafeHost(value);
    case "$current_url":
      return toSafePageUrl(String(value));
    case "$pathname":
    case "$prev_pageview_pathname":
      return typeof value === "string" ? toSafePath(value) : undefined;
    case "$snapshot_data":
      return (Array.isArray(value) ? value : [value]).flatMap(
        (event) => toSafeRecordingEvent(event, isStyleClass) ?? [],
      );
    default:
      return undefined;
  }
}

/**
 * The last step before anything is sent. Each property must be on a list
 * above. The library sends more, such as page titles and the text and links
 * of a clicked element.
 */
export function toSafeEvent<Event extends OutgoingEvent>(
  event: Event,
  rules: EventRules,
): Event | null {
  if (!LIBRARY_EVENTS.has(event.event) && !rules.isKnownEvent(event.event))
    return null;
  // The library would read both from every address, and send them again with
  // later pages.
  const properties: Properties = {
    $geoip_disable: true,
    ...getSafeCampaign(event.properties.$current_url),
    ...(rules.referrer === undefined ? {} : getSafeReferrer(rules.referrer)),
  };
  for (const [name, value] of Object.entries(event.properties)) {
    const safe = safeProperty(name, value, rules);
    if (safe !== undefined) properties[name] = safe;
  }
  // PostHog needs the browser name to count visitors without a stored ID. It
  // deletes this value after it made its daily code.
  if (event.properties.$cookieless_mode === true)
    properties.$raw_user_agent = event.properties.$raw_user_agent;
  if (Array.isArray(properties.$snapshot_data)) {
    if (properties.$snapshot_data.length === 0) return null;
  }
  const { $set: _set, $set_once: _setOnce, ...rest } = event;
  return { ...rest, properties } as Event;
}
