export function listMembers(): string {
  return "members";
}

export function listRoles(): string {
  return "roles";
}

export function memberTitle(): string {
  return "Member";
}

export function roleTitle(): string {
  return "Role";
}

export function afterMembers(): void {}

export function afterRoles(): void {}

export function refreshMembers(): void {}

export function flushMembers(): void {}

export const memberApi = { listMembers };

export const roleApi = { listRoles };
