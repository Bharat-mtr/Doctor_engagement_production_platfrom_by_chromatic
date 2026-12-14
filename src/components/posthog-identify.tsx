"use client";

import posthog from "posthog-js";
import { useEffect } from "react";

import type { UserRole } from "@/lib/types";

interface PostHogIdentifyProps {
  userId: string;
  email: string;
  name: string | null;
  role: UserRole;
  companyId: string | null;
}

/** Ties this browser's events to the signed-in staff member. */
export function PostHogIdentify({
  userId,
  email,
  name,
  role,
  companyId,
}: PostHogIdentifyProps) {
  useEffect(() => {
    if (!posthog.__loaded) return;
    // A different person signed in on this browser: start a fresh identity.
    const current = posthog.get_distinct_id();
    if (posthog._isIdentified() && current !== userId) {
      posthog.reset();
    }
    posthog.identify(userId, {
      email,
      name: name ?? undefined,
      role,
      company_id: companyId ?? undefined,
    });
    if (companyId) {
      posthog.group("company", companyId);
    }
  }, [userId, email, name, role, companyId]);

  return null;
}

/** Clears the identity once someone lands on the login page (after sign-out). */
export function PostHogReset() {
  useEffect(() => {
    if (posthog.__loaded && posthog._isIdentified()) {
      posthog.reset();
    }
  }, []);

  return null;
}
