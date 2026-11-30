import { randomBytes } from 'node:crypto';

/** 11-char URL-safe public identifier: 8 random bytes → base64url (phase-03-videos/TD-11). */
export function generatePublicId(): string {
  return randomBytes(8).toString('base64url');
}
