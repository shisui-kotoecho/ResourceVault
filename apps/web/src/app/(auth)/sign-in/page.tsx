import { resolveActorFromHeaders } from "@rv/auth";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SignInForm } from "@/components/auth/sign-in-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign In — ResourceVault",
};

export default async function SignInPage() {
  const actor = await resolveActorFromHeaders(await headers()).catch(() => null);
  if (actor) {
    redirect("/");
  }

  return <SignInForm />;
}
