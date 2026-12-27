export const usernamePattern = /^[a-z0-9][a-z0-9-]{2,30}[a-z0-9]$/;

function allowedDestination(path: string) {
  // The URL is user input. Keep the list small, even for same-origin paths.
  if (
    path === "/me/?create=1" ||
    path === "/activity/?notices=1" ||
    /^\/explore\/\?(?:creator=[a-z0-9][a-z0-9-]{2,30}[a-z0-9]|view=creators|search=1)$/.test(path) ||
    /^\/explore\/\?topic=(?:Photography|Music|Travel|Style|Outdoors|Art)(?:&view=creators)?$/.test(path) ||
    /^\/help\/\?category=(?:ACCOUNT|BILLING|SAFETY|APPEAL|CLOSURE)$/.test(path) ||
    /^\/orbits\/\?add=[a-z0-9][a-z0-9-]{2,30}[a-z0-9]$/.test(path) ||
    /^\/(?:(?:about|explore|orbits|activity|saved|help|moderation)\/?|me(?:\/subscriptions)?\/?)?$/.test(path) ||
    /^\/\?(?:tab=following|orbit=(?:[1-8]|sunset|night|coast)|post=[a-zA-Z0-9_-]{1,100})$/.test(path)
  ) return true;
  const match = path.match(
    /^\/profiles\/([a-zA-Z0-9-]+)(?:\/posts\/[a-zA-Z0-9_-]{1,100})?\/?$/,
  );
  return !!match && usernamePattern.test(match[1].toLowerCase());
}

export function authDestination(path: string | null) {
  return path && allowedDestination(path) ? path : "/me";
}

// Use the same destination in the header and the mobile menu. Never
// propagate arbitrary query text, payment callbacks or case references.
export function navigationSignInLink(pathname: string, query: string) {
  if (pathname === "/auth/") {
    return signInLink(new URLSearchParams(query).get("next") || "/");
  }
  const current = pathname + "?" + query;
  return signInLink(query && allowedDestination(current) ? current : pathname);
}

export function signInLink(path: string) {
  return "/auth/?next=" + encodeURIComponent(authDestination(path));
}

export function authMessage(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error ? error.code : "";
  switch (code) {
    case "auth/invalid-email":
      return "Enter a valid email address.";
    case "auth/wrong-password":
    case "auth/user-not-found":
    case "auth/invalid-credential":
      return "The email or password is incorrect. Try again or reset your password.";
    case "auth/email-already-in-use":
      return "This email already has an account. Sign in or reset your password.";
    case "auth/weak-password":
    case "auth/password-does-not-meet-requirements":
      return "Try a longer password with uppercase and lowercase letters, numbers and symbols.";
    case "auth/too-many-requests":
      return "Too many attempts. Wait a few minutes before trying again.";
    case "auth/network-request-failed":
      return "Check your internet connection and try again.";
    default:
      return "Something went wrong. Please try again.";
  }
}
