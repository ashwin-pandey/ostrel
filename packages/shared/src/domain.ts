import { z } from 'zod';

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';

/**
 * A hostname a source may contact: lowercase ASCII, at least one dot, alphabetic TLD, optional leading `*.`
 * for subdomains. No scheme, port, path, userinfo, IP literal or `localhost`.
 */
export const DOMAIN_RE = new RegExp(`^(?:\\*\\.)?(?:${LABEL}\\.)+[a-z]{2,63}$`);

export const DomainSchema = z.string().max(253).regex(DOMAIN_RE, 'not a valid domain');
