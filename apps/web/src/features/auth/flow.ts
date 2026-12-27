export const usernamePattern = /^[a-z0-9][a-z0-9-]{2,30}[a-z0-9]$/;

export function authDestination(path: string | null) {
  // The URL is user input. Keep the list small, even for same-origin paths.
  if (!path) return "/me";
  if (
    path === "/me/?create=1" ||
    /^\/help\/\?category=(?:ACCOUNT|BILLING|SAFETY|APPEAL|CLOSURE)$/.test(path) ||
    /^\/orbits\/\?add=[a-z0-9][a-z0-9-]{2,30}[a-z0-9]$/.test(path) ||
    /^\/(?:(?:explore|orbits|activity|saved|help|moderation)\/?|me(?:\/subscriptions)?\/?)?$/.test(path) ||
    /^\/\?(?:tab=following|orbit=[1-8]|post=[a-zA-Z0-9_-]{1,100})$/.test(path)
  ) return path;
  const match = path.match(
    /^\/profiles\/([a-zA-Z0-9-]+)(?:\/posts\/[a-zA-Z0-9_-]{1,100})?\/?$/,
  );
  return match && usernamePattern.test(match[1].toLowerCase())
    ? path
    : "/me";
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
