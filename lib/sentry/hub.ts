/** lender hub policy for the shared TrustHub Sentry module. No DSN values. */
export const SENTRY_HUB = {
  id: "lender",
  siteOrigin: "https://www.lendertrusthub.com",
  traceHost: /^https:\/\/(www\.)?lendertrusthub\.com/,
  privatePathPrefixes: ["/claim", "/auth", "/account", "/api/claim", "/api/auth", "/admin", "/my"],
  /** Senior and Insurance stay errors-only. Other hubs use the low Ask/Move trace rate. */
  errorsOnly: false,
} as const;
