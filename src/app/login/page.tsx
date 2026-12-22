import { LogIn } from "lucide-react";
import { login } from "./actions";
import { LoginShell } from "@/components/login-shell";
import { FormField } from "@/components/layout";
import { PasswordInput } from "@/components/password-input";
import { ResultForm } from "@/components/result-form";
import { SubmitButton } from "@/components/submit-button";
import { Input } from "@/components/ui/input";
import { loginErrorMessage } from "@/lib/domain/login-error";

export const metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;

  return (
    <LoginShell>
      <div className="space-y-6">
        <div className="space-y-1.5">
          <h2 className="text-2xl font-bold tracking-tight">Welcome back</h2>
          <p className="text-sm text-muted-foreground">
            Sign in with your staff email and password to continue.
          </p>
        </div>

        <ResultForm action={login} error={loginErrorMessage(error)} className="space-y-5">
          <FormField label="Email address" htmlFor="email">
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              autoCapitalize="none"
              placeholder="you@bsssolar.in"
              className="h-11 md:h-11"
              required
            />
          </FormField>

          <FormField label="Password" htmlFor="password">
            <PasswordInput
              id="password"
              name="password"
              autoComplete="current-password"
              placeholder="Enter your password"
              className="h-11 md:h-11"
              required
            />
          </FormField>

          <SubmitButton size="lg" className="h-11 w-full gap-2 md:h-11" loadingText="Signing in…">
            <LogIn className="h-4 w-4" />
            Sign in
          </SubmitButton>
        </ResultForm>

        <p className="text-center text-xs text-muted-foreground">
          Staff accounts are created by your administrator.
          <br />
          Contact the office if you need access.
        </p>
      </div>
    </LoginShell>
  );
}
