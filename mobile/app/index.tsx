import { Redirect } from "expo-router";

import { ErrorState } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { SecondaryButton } from "@/components/ui/Button";
import { useAuth } from "@/hooks/useAuth";

/** Auth gate (the root layout already waited for the session check): login, main tabs, or retry. */
export default function Index() {
  const { status, retry, signOut, startupError } = useAuth();
  if (status === "signedOut") return <Redirect href="/login" />;
  if (status === "signedIn") return <Redirect href="/home" />;
  return (
    <ScreenContainer scroll={false}>
      <ErrorState message={`Couldn't restore your session. ${startupError ?? ""}`.trim()} onRetry={retry} />
      <SecondaryButton title="Sign out" onPress={signOut} />
    </ScreenContainer>
  );
}
