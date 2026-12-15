// /<slug>/lti/complete — where an LTI 1.3 launch (Moodle, Brightspace) lands in
// a top-level tab (docs/integrations/03-spec.md §I5.4 step 5). The server set
// an HttpOnly hand-off cookie; this page redeems it at /api/lti/redeem for a
// 60-second Clerk ticket, exactly like the university-login completion page,
// whose flow it reuses. A launch never creates an account (decision F3): an
// unlinked student signs in once and the identity is connected.

import SsoComplete from "./SsoComplete.jsx";

export default function LtiComplete() {
  return <SsoComplete variant="lti" />;
}
