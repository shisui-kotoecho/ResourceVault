import { createAuthClient } from "better-auth/react";

export function createResourceVaultAuthClient(baseURL?: string) {
  return createAuthClient({
    baseURL: baseURL ?? process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
  });
}

export const authClient = createResourceVaultAuthClient();
