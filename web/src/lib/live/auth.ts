// Staff sign-in with Amazon Cognito (user pool, USER_PASSWORD_AUTH over HTTPS). Fans never sign in.
// The id token is kept in sessionStorage only, so closing the tab signs out.
import type { RuntimeConfig } from "./config";

const KEY = "matchday-staff-session";

export interface Session {
  idToken: string;
  email: string;
  expiresAt: number;
}

async function cognito<T>(c: RuntimeConfig, action: string, body: Record<string, unknown>): Promise<T> {
  if (!c.region || !c.userPoolClientId) throw new Error("Sign-in isn't set up here (local mode needs no sign-in)");
  const res = await fetch(`https://cognito-idp.${c.region}.amazonaws.com/`, {
    method: "POST",
    headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `AWSCognitoIdentityProviderService.${action}` },
    body: JSON.stringify({ ClientId: c.userPoolClientId, ...body }),
  });
  const json = (await res.json()) as T & { message?: string };
  if (!res.ok) throw new Error(json.message ?? `Sign-in failed (${res.status})`);
  return json;
}

export async function signIn(c: RuntimeConfig, email: string, password: string): Promise<Session> {
  const out = await cognito<{ AuthenticationResult?: { IdToken: string; ExpiresIn: number }; ChallengeName?: string }>(c, "InitiateAuth", {
    AuthFlow: "USER_PASSWORD_AUTH",
    AuthParameters: { USERNAME: email, PASSWORD: password },
  });
  if (!out.AuthenticationResult) throw new Error(out.ChallengeName ? `Finish setting up your account first (${out.ChallengeName})` : "Sign-in failed");
  const session = { idToken: out.AuthenticationResult.IdToken, email, expiresAt: Date.now() + out.AuthenticationResult.ExpiresIn * 1000 };
  sessionStorage.setItem(KEY, JSON.stringify(session));
  return session;
}

export async function signUp(c: RuntimeConfig, email: string, password: string): Promise<void> {
  await cognito(c, "SignUp", { Username: email, Password: password, UserAttributes: [{ Name: "email", Value: email }] });
}

export async function confirmSignUp(c: RuntimeConfig, email: string, code: string): Promise<void> {
  await cognito(c, "ConfirmSignUp", { Username: email, ConfirmationCode: code });
}

export function currentSession(): Session | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? "") as Session;
    return s.expiresAt > Date.now() + 60_000 ? s : null;
  } catch {
    return null;
  }
}

export function signOut() {
  sessionStorage.removeItem(KEY);
}
