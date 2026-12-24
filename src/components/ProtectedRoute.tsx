import { useState, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Shield, LogOut, AlertTriangle, RefreshCw } from 'lucide-react';
import { TwoFactorVerify } from '@/components/TwoFactorVerify';
import { useMfaRequired } from '@/hooks/useMfaRequired';

interface ProtectedRouteProps {
  children: ReactNode;
  requireAdmin?: boolean;
  allowedRoles?: ('admin' | 'user' | 'subscriber' | 'trial')[];
}

export function ProtectedRoute({ 
  children, 
  requireAdmin = false, 
  allowedRoles = ['admin', 'user', 'subscriber', 'trial'] 
}: ProtectedRouteProps) {
  const { user, session, profile, loading, profileStatus, profileError, retryProfile, signOut } = useAuth();
  const [retrying, setRetrying] = useState(false);
  const mfaRequired = useMfaRequired(session ?? null);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await retryProfile();
    } finally {
      setRetrying(false);
    }
  };

  const loadingScreen = (text: string) => (
    <div className="min-h-screen bg-gradient-surface flex items-center justify-center" role="status" aria-live="polite">
      <Card className="financial-card p-4 sm:p-6">
        <CardContent className="flex flex-col items-center space-y-3">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
          <p className="text-muted-foreground">{text}</p>
        </CardContent>
      </Card>
    </div>
  );

  if (loading) {
    return loadingScreen('Verificando permissões...');
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  // Verificação em duas etapas: antes só a tela de login pedia o código, e
  // recarregar a página entrava direto só com a senha
  if (mfaRequired) {
    return (
      <TwoFactorVerify
        onVerified={() => { void retryProfile(); }}
        onCancel={() => { void signOut(); }}
      />
    );
  }

  // Antes: `if (user && !profile) return null` — se a busca do perfil falhasse
  // (rede, app aberto offline, papéis ilegíveis, perfil inexistente) a tela
  // ficava em branco para sempre, sem saída.
  if (!profile) {
    if (profileStatus === 'error' || profileStatus === 'missing') {
      const isMissing = profileStatus === 'missing';
      return (
        <div className="min-h-screen bg-gradient-surface flex items-center justify-center p-4">
          <Card className="financial-card p-4 sm:p-6 max-w-md w-full">
            <CardContent className="flex flex-col items-center space-y-3 text-center" role="alert">
              <AlertTriangle className="h-12 w-12 text-warning" />
              <div>
                <h3 className="text-lg font-semibold">
                  {isMissing ? 'Perfil não encontrado' : 'Não foi possível carregar seu perfil'}
                </h3>
                <p className="text-muted-foreground">
                  {isMissing
                    ? 'Sua conta existe, mas o perfil não foi criado. Tente novamente; se continuar, fale com o suporte.'
                    : 'Verifique sua conexão e tente novamente.'}
                </p>
                {!isMissing && profileError && (
                  <p className="text-xs text-muted-foreground mt-2 break-words">Detalhe: {profileError}</p>
                )}
              </div>
              <div className="flex flex-col sm:flex-row gap-2 pt-2 w-full sm:w-auto">
                <Button onClick={() => void handleRetry()} disabled={retrying}>
                  <RefreshCw className={`mr-2 h-4 w-4 ${retrying ? 'animate-spin' : ''}`} />
                  Tentar novamente
                </Button>
                <Button variant="outline" onClick={() => void signOut()}>
                  <LogOut className="mr-2 h-4 w-4" />
                  Sair da conta
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      );
    }
    // 'idle' (um instante antes de a busca começar) ou 'loading'
    return loadingScreen('Carregando seu perfil...');
  }

  if (!profile.is_active) {
    return (
      <div className="min-h-screen bg-gradient-surface flex items-center justify-center">
        <Card className="financial-card p-4 sm:p-6">
          <CardContent className="flex flex-col items-center space-y-3 text-center">
            <Shield className="h-12 w-12 text-destructive" />
            <div>
              <h3 className="text-lg font-semibold">Conta Desativada</h3>
              <p className="text-muted-foreground">
                Sua conta foi desativada. Entre em contato com o administrador 
                para reativar o acesso.
              </p>
            </div>
            <Button 
              variant="outline" 
              className="mt-4"
              onClick={() => void signOut()}
            >
              <LogOut className="mr-2 h-4 w-4" />
              Sair da Conta
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (requireAdmin && profile.role !== 'admin') {
    return (
      <div className="min-h-screen bg-gradient-surface flex items-center justify-center">
        <Card className="financial-card p-4 sm:p-6">
          <CardContent className="flex flex-col items-center space-y-3 text-center">
            <Shield className="h-12 w-12 text-warning" />
            <div>
              <h3 className="text-lg font-semibold">Acesso Restrito</h3>
              <p className="text-muted-foreground">
                Você precisa de permissões de administrador para acessar esta área.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!allowedRoles.includes(profile.role)) {
    return (
      <div className="min-h-screen bg-gradient-surface flex items-center justify-center">
        <Card className="financial-card p-4 sm:p-6">
          <CardContent className="flex flex-col items-center space-y-3 text-center">
            <Shield className="h-12 w-12 text-warning" />
            <div>
              <h3 className="text-lg font-semibold">Permissões Insuficientes</h3>
              <p className="text-muted-foreground">
                Seu nível de acesso não permite visualizar este conteúdo.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return <>{children}</>;
}