import { resolveActorFromHeaders } from "@rv/auth";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SignUpForm } from "@/components/auth/sign-up-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Create Account — ResourceVault",
};

export default async function SignUpPage() {
  const actor = await resolveActorFromHeaders(await headers()).catch(() => null);
  if (actor) {
    redirect("/");
  }

  return <SignUpForm />;
}
