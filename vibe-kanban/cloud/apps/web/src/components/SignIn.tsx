import { useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Field, Panel } from './Primitives';
import type { ApiClient } from '../lib/api-client';
import type { AuthSession } from '../types/api';

export const SignIn = ({
  client,
  onSignedIn,
}: {
  client: ApiClient;
  onSignedIn: (session: AuthSession) => void;
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      onSignedIn(
        mode === 'login'
          ? await client.login(email, password)
          : await client.register(email, displayName, password),
      );
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : String(signInError));
    } finally {
      setPassword('');
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto mt-24 w-full max-w-sm">
      <Panel title={mode === 'login' ? 'Sign in' : 'Create an account'}>
        <form onSubmit={submit}>
          <Field label="Email" type="email" value={email} onChange={setEmail} required />
          {mode === 'register' ? (
            <Field label="Display name" value={displayName} onChange={setDisplayName} required />
          ) : null}
          <Field
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            required
            placeholder={mode === 'register' ? 'At least 12 characters' : undefined}
          />
          {error ? <p className="mb-3 text-xs text-rose-600">{error}</p> : null}
          <div className="flex items-center justify-between">
            <button
              type="button"
              className="text-xs text-[var(--color-muted)] underline"
              onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
            >
              {mode === 'login' ? 'Create an account' : 'I already have an account'}
            </button>
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? 'Working…' : mode === 'login' ? 'Sign in' : 'Register'}
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  );
};
