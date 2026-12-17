import type { RequestRow } from "@/lib/types";

export function isReturnedForEditsRequest(
  request: Pick<RequestRow, "status" | "admin_rejection_reason">,
): boolean {
  return (
    request.status === "draft" &&
    Boolean(String(request.admin_rejection_reason ?? "").trim())
  );
}

/** 0 = returned by admin, 1 = other unsubmitted draft, 2 = everything else. */
function opsDashboardRank(request: RequestRow) {
  if (isReturnedForEditsRequest(request)) {
    return 0;
  }
  return request.status === "draft" ? 1 : 2;
}

/** Puts admin-returned drafts first, then other unsubmitted drafts; then newest by submit/created time. */
export function sortOpsDashboardRequests(requests: RequestRow[]): RequestRow[] {
  return [...requests].sort((a, b) => {
    const rankDifference = opsDashboardRank(a) - opsDashboardRank(b);
    if (rankDifference !== 0) {
      return rankDifference;
    }
    const at = new Date(a.form_submitted_at ?? a.created_at).getTime();
    const bt = new Date(b.form_submitted_at ?? b.created_at).getTime();
    return bt - at;
  });
}
