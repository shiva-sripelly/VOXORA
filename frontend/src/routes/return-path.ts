const workspacePath = /^\/(?:app|admin)(?:\/[a-z0-9-]+)*\/?$/;

export function safeReturnPath(value: unknown): string | undefined {
  return typeof value === "string" &&
    workspacePath.test(value) &&
    value.replace(/\/$/, "") !== "/admin/login" &&
    !/\s/.test(value)
    ? value
    : undefined;
}
