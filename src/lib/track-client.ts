import posthog from "posthog-js";

/** Sends a PostHog event from the browser. Does nothing when PostHog is not set up. */
export function capture(event: string, properties?: Record<string, unknown>) {
  try {
    if (posthog.__loaded) {
      posthog.capture(event, properties);
    }
  } catch {
    // Analytics must never break the page.
  }
}
