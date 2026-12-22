import { homedir } from 'node:os';
import { isInside } from './path-guard.js';

/** True when `p` lies inside the user's profile folder. Such paths carry the user name and are not sent to a cloud model. */
export function isUnderProfile(p: string, profileDir: string = homedir()): boolean {
  try {
    return isInside(profileDir, p);
  } catch {
    return true; // cannot tell: treat as personal
  }
}
