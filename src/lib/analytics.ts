import { after } from "next/server";
import { PostHog } from "posthog-node";

import { createClient } from "@/lib/supabase/server";

type EventProperties = Record<string, string | number | boolean | null | undefined>;

let client: PostHog | null | undefined;

function getClient(): PostHog | null {
  if (client !== undefined) return client;
  const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
  client = token
    ? new PostHog(token, {
        host: process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim() || "https://us.i.posthog.com",
      })
    : null;
  return client;
}

/** Sends queued events once the response is out, so serverless functions don't drop them. */
function flushAfterResponse(posthog: PostHog) {
  try {
    after(() => posthog.flush());
  } catch {
    // Outside a request (e.g. a script): flush right away.
    void posthog.flush();
  }
}

function groupsFor(properties: EventProperties) {
  const companyId = properties.company_id;
  return companyId ? { company: String(companyId) } : undefined;
}

/**
 * Records an action by a signed-in staff member (ops, supervisor or admin).
 * Pass `userId` when the action already has it; otherwise the current user is looked up.
 * Never throws: analytics must not break the action.
 */
export async function trackStaffEvent(
  event: string,
  properties: EventProperties = {},
  userId?: string,
) {
  const posthog = getClient();
  if (!posthog) return;
  try {
    let distinctId = userId;
    if (!distinctId) {
      const supabase = await createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      distinctId = user?.id;
    }
    if (!distinctId) return;

    posthog.capture({ distinctId, event, properties, groups: groupsFor(properties) });
    flushAfterResponse(posthog);
  } catch (error) {
    console.error("[posthog] capture failed:", error);
  }
}

/**
 * Records an action by a doctor on a public review link. Doctors are anonymous:
 * no person profile, and never the link token.
 */
export function trackDoctorEvent(
  event: string,
  requestId: string,
  properties: EventProperties = {},
) {
  const posthog = getClient();
  if (!posthog) return;
  try {
    const allProperties = { ...properties, request_id: requestId };
    posthog.capture({
      distinctId: `doctor:${requestId}`,
      event,
      properties: { ...allProperties, $process_person_profile: false },
      groups: groupsFor(allProperties),
    });
    flushAfterResponse(posthog);
  } catch (error) {
    console.error("[posthog] capture failed:", error);
  }
}
