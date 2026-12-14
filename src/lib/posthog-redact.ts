import type { CaptureResult } from "posthog-js";

// Doctor review links carry a secret token in the path. It must never reach PostHog.
const DOCTOR_LINK = /\/(doctor-review|doctor-storyboard-review)\/[^/?#\s"]+/g;

export const DOCTOR_PAGE = /^\/(doctor-review|doctor-storyboard-review)\//;

function redact<T>(value: T): T {
  if (typeof value === "string") {
    return value.replace(DOCTOR_LINK, "/$1/[token]") as T;
  }
  if (Array.isArray(value)) {
    return value.map(redact) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, redact(inner)]),
    ) as T;
  }
  return value;
}

/** PostHog `before_send` hook: strips doctor review tokens from every URL-like value. */
export function redactDoctorTokens(event: CaptureResult | null): CaptureResult | null {
  if (!event) return event;
  event.properties = redact(event.properties);
  if (event.$set) event.$set = redact(event.$set);
  if (event.$set_once) event.$set_once = redact(event.$set_once);
  return event;
}
