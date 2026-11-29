/** 64 hex characters as groups of four, so a person can compare them. */
export function groupHex(hex: string): string {
  return (hex.match(/.{1,4}/g) ?? []).join(' ');
}

const languageNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' });
  } catch {
    return null;
  }
})();

/** "es" becomes "Spanish"; "all" (a multi-language source) becomes "Multi-language". */
export function languageName(code: string): string {
  if (code === 'all') return 'Multi-language';
  try {
    return languageNames?.of(code) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

export const languageTag = (code: string): string => (code === 'all' ? 'ALL' : code.toUpperCase());

/** "just now", "5 min ago", "2 h ago", "3 d ago". */
export function formatAgo(now: number, then: number): string {
  const minutes = Math.floor(Math.max(0, now - then) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export const formatDate = (ms: number): string => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** The host of a stored repository address, for display. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** Only an https address with a host passes; core validates strictly again. */
export const looksLikeHttpsUrl = (value: string): boolean => /^https:\/\/[^\s/?#]+\S*$/i.test(value.trim());

const KIB = 1024;
/** Sizes as the app counts them (binary units, shown as KB, MB, GB): "5 GB", "1.2 GB", "320 MB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes >= KIB ** 3) return `${String(Math.round((bytes / KIB ** 3) * 10) / 10)} GB`;
  if (bytes >= KIB ** 2) return `${Math.round(bytes / KIB ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / KIB))} KB`;
}
