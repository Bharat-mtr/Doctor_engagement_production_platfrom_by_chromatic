import posthog from "posthog-js";

import { DOCTOR_PAGE, redactDoctorTokens } from "@/lib/posthog-redact";

const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();

const onDoctorPage =
  typeof window !== "undefined" && DOCTOR_PAGE.test(window.location.pathname);

if (token) {
  posthog.init(token, {
    api_host: "/ingest",
    ui_host: "https://us.posthog.com",
    defaults: "2026-08-30",
    capture_pageleave: true,
    // Only signed-in staff get person profiles; doctors stay anonymous.
    person_profiles: "identified_only",
    session_recording: { maskAllInputs: true },
    // No session replay or flag requests on the public doctor review pages.
    disable_session_recording: onDoctorPage,
    advanced_disable_flags: onDoctorPage,
    before_send: redactDoctorTokens,
  });
}
