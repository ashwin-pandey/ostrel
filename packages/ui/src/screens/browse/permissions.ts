import type { Permission } from '@ostrel/shared';

/** What each permission means for a person, in the words shown on the install and update sheets. */
export const PERMISSION_TEXT: Record<Permission, { label: string; detail: string }> = {
  net: { label: 'Network', detail: 'Limited to the domains above' },
  storage: { label: 'Storage', detail: 'Its own settings only' },
  cookies: { label: 'Cookies', detail: 'Its own cookies for the domains above' },
  captcha: { label: 'Verification', detail: 'It may ask you to pass a human check' },
};
