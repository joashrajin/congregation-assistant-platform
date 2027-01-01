import { LoginForm, type LoginProps } from "spacepress/app";
import { AppShell } from "../components/AppShell";

export const metadata = { title: "Sign in" };

// The link uses Sign in with Spacefast. LoginForm is for local accounts.
export default function Login({ user }: LoginProps) {
  return (
    <AppShell currentPath="/login" user={user}>
      <section>
        <h1>Sign in</h1>
        <p>
          <a href="/__spacefast/sign-in?return=/account/">Sign in with Spacefast</a>
        </p>
        <LoginForm />
      </section>
    </AppShell>
  );
}
