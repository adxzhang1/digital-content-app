export const usernamePattern = /^[a-z0-9][a-z0-9-]{2,30}[a-z0-9]$/;
// A search can end mid-handle, including just after a hyphen.
export const usernamePrefixPattern = /^[a-z0-9][a-z0-9-]{1,31}$/;

export const displayNameLimit = 80;
export const bioLimit = 160;
