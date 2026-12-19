import "@lovable.dev/cloud-auth-js/styles.css";

import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { z } from "zod";

import heroImg from "@/assets/auth-hero.webp";
import { PasswordInput } from "@/components/app/password-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { lovable } from "@/integrations/lovable";
import { supabase } from "@/integrations/supabase/client";
import {
  clearSessionToken,
  SESSION_LOCKED_MESSAGE,
  startActiveSession,
} from "@/lib/active-session";
import { signInEmail } from "@/lib/login-identifier";

const searchSchema = z.object({ redirect: z.string().optional() });

export const Route = createFileRoute("/auth")({
  validateSearch: searchSchema,
  head: () => ({
    meta: [
      { title: "Sign in — Prakash Pump Marketing Command Center" },
      {
        name: "description",
        content: "Sign in to the Prakash Pump marketing operations platform.",
      },
      { property: "og:title", content: "Sign in — Prakash Pump Marketing Command Center" },
      {
        property: "og:description",
        content: "Sign in to the Prakash Pump marketing operations platform.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

const safePath = (p?: string) => {
  if (!p) return "/overview";
  try {
    const u = new URL(p, window.location.origin);
    return u.origin === window.location.origin ? u.pathname + u.search : "/overview";
  } catch {
    return "/overview";
  }
};

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden>
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.8-5.5 3.8-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.2 14.6 2.2 12 2.2 6.6 2.2 2.2 6.6 2.2 12s4.4 9.8 9.8 9.8c5.7 0 9.4-4 9.4-9.6 0-.6-.1-1.1-.2-1.6H12Z"
      />
    </svg>
  );
}

function AuthPage() {
  const { redirect: redirectTo } = Route.useSearch();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">("signin");
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  // While a password sign-in runs its session gate, auth events must not
  // redirect yet: a blocked login has to stay on this page.
  const manualAuth = useRef(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (!manualAuth.current && data.session) {
        navigate({ to: safePath(redirectTo), replace: true });
      }
    });
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN" && session && !manualAuth.current) {
        navigate({ to: safePath(redirectTo), replace: true });
      }
    });
    return () => data.subscription.unsubscribe();
  }, [navigate, redirectTo]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === "signin") {
        manualAuth.current = true;
        const { data: signed, error } = await supabase.auth.signInWithPassword({
          email: signInEmail(form.email),
          password: form.password,
        });
        if (error) throw error;
        const user = signed.user;
        if (!user) throw new Error("Sign-in did not return a user.");

        // Single active login (Option A): lock the account while another
        // browser holds a session that was active in the last 5 minutes.
        const session = await startActiveSession(user.id);
        if (!session.ok) {
          await supabase.auth.signOut();
          clearSessionToken();
          if (session.reason === "locked") {
            toast.error(SESSION_LOCKED_MESSAGE);
            return;
          }
          throw new Error(session.message || "Could not start your session.");
        }
        navigate({ to: safePath(redirectTo), replace: true });
        return;
      } else if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email: form.email,
          password: form.password,
          options: { emailRedirectTo: window.location.origin, data: { full_name: form.name } },
        });
        if (error) throw error;
        if (!data.session) toast.success("Check your inbox to confirm your email, then sign in.");
      } else {
        if (!form.email.includes("@")) {
          toast.error(
            "Ask an administrator to reset your password — reset links need a work email.",
          );
          return;
        }
        const { error } = await supabase.auth.resetPasswordForEmail(form.email, {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) throw error;
        toast.success("Password reset link sent. Check your inbox.");
        setMode("signin");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      manualAuth.current = false;
      setBusy(false);
    }
  };

  const oauth = async (provider: "google" | "lovable") => {
    setBusy(true);
    const result = await lovable.auth.signInWithOAuth(provider, {
      redirect_uri: window.location.origin + "/auth",
    });
    if (result.error) {
      toast.error(result.error.message ?? "Sign-in failed");
      setBusy(false);
      return;
    }
    if (result.redirected) return;
    navigate({ to: safePath(redirectTo), replace: true });
  };

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[1.1fr_1fr]">
      <div className="relative hidden overflow-hidden border-r border-border lg:flex">
        <div className="grid-bg absolute inset-0" aria-hidden />
        <div className="relative flex min-h-screen w-full flex-col justify-center gap-7 p-10">
          <div className="flex min-h-0 items-center justify-center">
            <img
              src={heroImg}
              alt="Prakash Pump submersible, monoblock and solar pump range"
              className="mx-auto max-h-[56vh] w-full max-w-[42rem] rounded-2xl object-contain"
            />
          </div>
          <div className="flex items-center gap-3">
            <img src="/prakash-logo.svg" alt="Prakash Pump" className="h-14 w-auto" />
            <div className="border-l border-border pl-3">
              <div className="text-sm font-semibold tracking-[0.08em] text-foreground">
                PRAKASH PUMP
              </div>
              <div className="eyebrow">Marketing Command Center</div>
            </div>
          </div>
          <h1 className="max-w-xl text-4xl font-semibold leading-tight text-foreground">
            Every market, campaign and lead — in one place.
          </h1>
        </div>
      </div>

      <div className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <img src="/prakash-logo.svg" alt="Prakash Pump" className="h-9 w-auto" />
            <span className="text-sm font-semibold tracking-[0.08em]">PRAKASH PUMP</span>
          </div>

          {mode === "forgot" ? (
            <form onSubmit={onSubmit} className="space-y-4">
              <h2 className="text-xl font-semibold">Reset your password</h2>
              <p className="text-sm text-muted-foreground">
                We'll email you a secure link to set a new password.
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="email">Work email</Label>
                <Input
                  id="email"
                  type="text"
                  required
                  placeholder="work email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                />
              </div>
              <Button type="submit" className="w-full" disabled={busy}>
                {busy && <Loader2 className="animate-spin" />} Send reset link
              </Button>
              <button
                type="button"
                className="text-sm text-muted-foreground hover:text-foreground"
                onClick={() => setMode("signin")}
              >
                ← Back to sign in
              </button>
            </form>
          ) : (
            <Tabs value={mode} onValueChange={(v) => setMode(v as "signin" | "signup")}>
              <TabsList className="mb-5 grid w-full grid-cols-2">
                <TabsTrigger value="signin">Sign in</TabsTrigger>
                <TabsTrigger value="signup">Create account</TabsTrigger>
              </TabsList>

              <div className="space-y-2">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => oauth("google")}
                  disabled={busy}
                >
                  <GoogleIcon /> Continue with Google
                </Button>
                <button
                  type="button"
                  className="lovable-auth-button w-full"
                  onClick={() => oauth("lovable")}
                  disabled={busy}
                >
                  Continue with Lovable
                </button>
              </div>

              <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" /> or with your account{" "}
                <span className="h-px flex-1 bg-border" />
              </div>

              <form onSubmit={onSubmit} className="space-y-4">
                <TabsContent value="signup" className="m-0 space-y-1.5">
                  <Label htmlFor="name">Full name</Label>
                  <Input
                    id="name"
                    required={mode === "signup"}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </TabsContent>
                <div className="space-y-1.5">
                  <Label htmlFor="email">Work email</Label>
                  <Input
                    id="email"
                    type="text"
                    autoComplete="username"
                    required
                    placeholder="username or work email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password">Password</Label>
                    {mode === "signin" && (
                      <button
                        type="button"
                        className="text-xs text-muted-foreground hover:text-primary"
                        onClick={() => setMode("forgot")}
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <PasswordInput
                    id="password"
                    minLength={8}
                    autoComplete={mode === "signin" ? "current-password" : "new-password"}
                    required
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                  />
                </div>
                <Button type="submit" className="w-full" disabled={busy}>
                  {busy && <Loader2 className="animate-spin" />}
                  {mode === "signin" ? "Sign in" : "Create account"}
                </Button>
              </form>
            </Tabs>
          )}
        </div>
      </div>
    </div>
  );
}
