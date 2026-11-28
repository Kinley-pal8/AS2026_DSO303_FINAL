// Runtime settings from /config.json, written by the CDK Frontend stack at deploy time. Without it
// (local development) the app runs in local mode on the bundled CST seed data.
export interface RuntimeConfig {
  apiUrl?: string;
  graphqlUrl?: string;
  graphqlApiKey?: string;
  userPoolId?: string;
  userPoolClientId?: string;
  region?: string;
  tournamentId?: string;
}

let loaded: Promise<RuntimeConfig> | null = null;

export function runtimeConfig(): Promise<RuntimeConfig> {
  loaded ??= fetch("/config.json", { cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<RuntimeConfig>) : {}))
    .catch(() => ({}));
  return loaded;
}

export function isAwsMode(c: RuntimeConfig): c is Required<Pick<RuntimeConfig, "apiUrl" | "graphqlUrl" | "graphqlApiKey">> & RuntimeConfig {
  return !!(c.apiUrl && c.graphqlUrl && c.graphqlApiKey);
}

const TOURNAMENT_KEY = "matchday-tournament";

/**
 * Which tournament to show: ?t=<id> in the address (remembered for this tab, so links and reloads
 * keep it), then config, then the first one.
 */
export function tournamentId(c: RuntimeConfig): string {
  if (typeof window !== "undefined") {
    const fromUrl = new URLSearchParams(window.location.search).get("t");
    try {
      if (fromUrl && /^\d+$/.test(fromUrl)) {
        sessionStorage.setItem(TOURNAMENT_KEY, fromUrl);
        return fromUrl;
      }
      const remembered = sessionStorage.getItem(TOURNAMENT_KEY);
      if (remembered && /^\d+$/.test(remembered)) return remembered;
    } catch {
      if (fromUrl && /^\d+$/.test(fromUrl)) return fromUrl;
    }
  }
  return c.tournamentId ?? "1";
}
