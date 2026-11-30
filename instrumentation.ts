import * as Sentry from "@sentry/nextjs";

/**
 * Next.js instrumentation — validates env on server startup (production).
 * Sentry initializes only when a DSN env name is set.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
    const { validateEnv } = await import("@/lib/env");
    try {
      validateEnv({ strict: false });
    } catch (err) {
      console.error("[LTH] Environment validation failed:", err);
    }
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError = Sentry.captureRequestError;
