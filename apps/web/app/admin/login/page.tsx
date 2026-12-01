import Image from "next/image";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/admin/Forms";
import { adminConfigured, clearSessionCookie, sessionToken } from "@/lib/admin/session";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; expired?: string }> }) {
  const { next, expired } = await searchParams;
  // A cookie that the API rejected (expired=1) is cleared via the sign-in action; here we only
  // skip the form when a cookie is present and we weren't just bounced for it.
  if (!expired && (await sessionToken())) redirect("/admin");
  return (
    <main className="login">
      <div className="login-card">
        <div className="logo">
          <Image className="m" src="/brand/logo-mark.png" alt="" width={710} height={512} priority />
          <Image className="w" src="/brand/logo-word.png" alt="Capital Lane" width={1111} height={118} priority />
        </div>
        <h1>Operations</h1>
        {adminConfigured() ? (
          <LoginForm next={next} expired={Boolean(expired)} />
        ) : (
          <p className="err">The booking system is not connected on this server yet (API_URL and API_SERVICE_TOKEN in web.env).</p>
        )}
      </div>
    </main>
  );
}
