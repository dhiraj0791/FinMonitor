import type { RegisterInput } from "@/types/api";

/**
 * The registration body for a user a test creates. The throwaway live backend (scripts/live-backend.sh) runs with
 * EMAIL_VERIFICATION_REQUIRED=false, so the verification token is not checked there.
 */
export function registerInput(u: { name: string; email: string; password: string }): RegisterInput {
  const [first, ...rest] = u.name.split(" ");
  return {
    first_name: first || "Test", last_name: rest.join(" ") || "User",
    username: ("u_" + u.email.split("@")[0].toLowerCase().replace(/[^a-z0-9]/g, "_")).slice(0, 30),
    email: u.email, password: u.password, verification_token: "live-backend-skips-verification",
  };
}
