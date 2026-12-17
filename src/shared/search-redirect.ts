import { ANT_LINK_PREFIX, STREAM_PATH_PREFIX, VIEWER_PAGE } from "./constants.js";

/**
 * When the browser searches for an `ant://` link typed in the address bar,
 * redirect the search to the extension before the request leaves the browser.
 *
 * The pattern is RE2 (declarativeNetRequest's dialect) and also valid in
 * JavaScript, which lets the tests check it. It matches the query parameters
 * that common search engines use for the search text.
 */
export const SEARCH_QUERY_PARAMETERS = ["q", "query", "p", "text", "wd", "search_query", "searchTerm"] as const;

const SEARCH_PREFIX = `^https?://[^/?#]+/[^?#]*\\?(?:[^#]*&)?(?:${SEARCH_QUERY_PARAMETERS.join("|")})=`;
const SCHEME_SEPARATOR = "(?::|%3[Aa])(?:/|%2[Ff])(?:/|%2[Ff])";
// Strip legacy filename hints before the redirect loses the original scheme.
// Leave address length validation to the client. A 64-digit repetition puts
// the compiled expression over Chromium's 2 KiB limit for redirect rules.
const PATTERNS = [
  { id: 1, priority: 1, pattern: `(?:ant|autonomi)${SCHEME_SEPARATOR}([^&#]+)` },
  { id: 2, priority: 2, pattern: `autonomi${SCHEME_SEPARATOR}([0-9a-f]+)(?:[?&]|%3[Ff]|%26)` },
];

/**
 * Use the runtime origin, including the installation-specific Firefox UUID.
 * Firefox opens its viewer directly and Chrome serves the file at /ant/.
 * Use literal rule values because Firefox lacks Chrome's runtime enum objects.
 */
export function searchRedirectRules(extensionOrigin: string): chrome.declarativeNetRequest.Rule[] {
  const path = extensionOrigin.startsWith("moz-extension:") ? `/${VIEWER_PAGE}#${ANT_LINK_PREFIX}` : STREAM_PATH_PREFIX;
  return PATTERNS.map(({ id, priority, pattern }) => ({
    id,
    priority,
    action: {
      type: "redirect" as chrome.declarativeNetRequest.RuleActionType,
      redirect: { regexSubstitution: `${extensionOrigin}${path}\\1` },
    },
    condition: {
      // The substitution replaces only what matched, so consume the rest of the URL.
      regexFilter: `${SEARCH_PREFIX}${pattern}.*$`,
      resourceTypes: ["main_frame" as chrome.declarativeNetRequest.ResourceType],
    },
  }));
}
