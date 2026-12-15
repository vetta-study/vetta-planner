// 403 from the guide API (06-spec §4.2): the signed-in account is not a
// member of this tenant. Names the account (an ID account by its pseudonym,
// never "anonymous") and offers [Switch account], which signs out and comes
// back to this same URL.

import { useClerk, useUser } from "@clerk/clerk-react";
import { useGuideView } from "../../hooks/studyguide/useGuideView.js";
import { t } from "../../lib/i18n.js";
import { pseudonymLabel } from "../../lib/pseudonymous.js";
import { ghostButtonStyle, StateCard } from "./GuideParts.jsx";

function accountLabelOf(user) {
  const email = user?.primaryEmailAddress?.emailAddress || "";
  return pseudonymLabel(email) || email || user?.username || "";
}

export function NonMemberCard({ tenantName }) {
  const { user } = useUser();
  const { signOut } = useClerk();
  useGuideView("not_member");
  return (
    <StateCard
      title={t("You're signed in as {x}, which isn't part of {tenant}.", {
        x: accountLabelOf(user),
        tenant: tenantName,
      })}
      action={
        <button type="button" style={ghostButtonStyle()} onClick={() => signOut({ redirectUrl: window.location.href })}>
          {t("Switch account")}
        </button>
      }
    />
  );
}
