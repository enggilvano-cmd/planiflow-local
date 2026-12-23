import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { logger } from '@/lib/logger';
import { TwoFactorVerify } from '@/components/TwoFactorVerify';

const MIN_LENGTH = 6;

interface ResetPasswordCardProps {
  /** Há sessão de recuperação (link válido) */
  hasSession: boolean;
  /** Erro devolvido pelo link (vencido, já usado...) */
  linkError: string | null;
  onDone: () => void;
  onBackToLogin: () => void;
}

/** Tela "Definir nova senha", aberta pelo link do e-mail de recuperação. */
export function ResetPasswordCard({ hasSession, linkError, onDone, onBackToLogin }: ResetPasswordCardProps): JSX.Element {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // Conta com verificação em duas etapas: o servidor só troca a senha depois
  // do código do autenticador (sessão AAL2); o link do e-mail dá só AAL1
  const [needsMfa, setNeedsMfa] = useState(false);

  if (!hasSession) {
    return (
      <Card className="financial-card">
        <CardHeader className="text-center">
          <CardTitle className="flex items-center justify-center gap-2">
            <KeyRound className="h-5 w-5" />
            Link inválido ou expirado
          </CardTitle>
          <CardDescription>
            {linkError || 'Não foi possível validar o link de recuperação.'} Peça um novo link na tela de login,
            em “Esqueci minha senha”.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button className="w-full" onClick={onBackToLogin}>Pedir novo link</Button>
        </CardContent>
      </Card>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < MIN_LENGTH) {
      setError(`A senha deve ter pelo menos ${MIN_LENGTH} caracteres.`);
      return;
    }
    if (password !== confirm) {
      setError('As senhas não coincidem.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') {
        setNeedsMfa(true);
        return;
      }
      await save();
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        logger.error('Erro ao definir nova senha:', updateError);
        if (updateError.code === 'insufficient_aal' || /aal2/i.test(updateError.message)) {
          setNeedsMfa(true);
          return;
        }
        setError(/same|different/i.test(updateError.message)
          ? 'A nova senha precisa ser diferente da atual.'
          : `Não foi possível salvar a senha: ${updateError.message}`);
        return;
      }
      setSaved(true);
      setTimeout(onDone, 1200);
    } finally {
      setSaving(false);
    }
  };

  if (needsMfa) {
    return (
      <TwoFactorVerify
        onVerified={() => { setNeedsMfa(false); void save(); }}
        onCancel={() => setNeedsMfa(false)}
      />
    );
  }

  return (
    <Card className="financial-card">
      <CardHeader className="text-center">
        <CardTitle className="flex items-center justify-center gap-2">
          <KeyRound className="h-5 w-5" />
          Definir nova senha
        </CardTitle>
        <CardDescription>Escolha a nova senha da sua conta.</CardDescription>
      </CardHeader>
      <CardContent>
        {saved ? (
          <Alert>
            <AlertDescription>Senha alterada. Entrando no app…</AlertDescription>
          </Alert>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-password">Nova senha</Label>
              <div className="relative">
                <Input
                  id="new-password"
                  type={show ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder={`Mínimo ${MIN_LENGTH} caracteres`}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="absolute right-0 top-0 h-full px-3 py-2 hover:bg-transparent"
                  onClick={() => setShow(!show)}
                  aria-label={show ? 'Ocultar senha' : 'Mostrar senha'}
                >
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm-new-password">Confirmar nova senha</Label>
              <Input
                id="confirm-new-password"
                type={show ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="Repita a nova senha"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </div>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" className="w-full floating-action" disabled={saving}>
              {saving ? 'Salvando…' : 'Salvar nova senha'}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
