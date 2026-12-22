import { FileText, Shield } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { usePWAUpdate } from "@/hooks/usePWAUpdate";

/** "Sobre o Aplicativo": versão, autoria e funcionalidades. Extraído de SettingsPage. */
export function AboutSection(): JSX.Element {
  const { status: pwaStatus } = usePWAUpdate();

  return (
      <div>
        <h2 className="text-headline font-semibold mb-4 flex items-center gap-2">
          <FileText className="h-5 w-5" />
          Sobre o Aplicativo
        </h2>
        <Card className="financial-card">
          <CardContent className="pt-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              <div className="space-y-4">
                <div>
                  <h4 className="text-xl font-bold">PlaniFlow</h4>
                  <div className="flex flex-col gap-1">
                    {pwaStatus.currentBuildTime ? (
                       <p className="text-sm text-muted-foreground">
                         Versão: {pwaStatus.currentBuildTime}
                       </p>
                    ) : (
                      <p className="text-sm text-muted-foreground">Versão {pwaStatus.currentVersion || '1.0.0'}</p>
                    )}
                  </div>
                </div>
                
                <p className="text-sm text-muted-foreground leading-relaxed">
                  Aplicativo completo para gestão financeira pessoal, desenvolvido para 
                  ajudar você a controlar suas finanças de forma simples e eficiente.
                </p>
  
                <div className="pt-4 mt-2 border-t border-border/40">
                  <p className="text-sm font-medium text-foreground mb-1">Desenvolvido por:</p>
                  <p className="text-sm text-muted-foreground">Gilvano de Almeida Pinheiro, Eng., MSc</p>
                  <p className="text-sm text-muted-foreground">CREASP - 5.062.231.028</p>
                  <a href="mailto:contato@planiflow.com.br" className="text-sm text-primary hover:underline">
                    contato@planiflow.com.br
                  </a>
                </div>
              </div>
  
              <div className="space-y-4">
                <div>
                  <p className="text-sm font-semibold mb-3">Funcionalidades:</p>
                  <div className="grid grid-cols-1 gap-2">
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <div className="w-1.5 h-1.5 rounded-full bg-primary" />
                      Gestão de contas bancárias e cartões
                    </div>
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <div className="w-1.5 h-1.5 rounded-full bg-primary" />
                      Controle de receitas e despesas
                    </div>
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <div className="w-1.5 h-1.5 rounded-full bg-primary" />
                      Transferências entre contas
                    </div>
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <div className="w-1.5 h-1.5 rounded-full bg-primary" />
                      Relatórios e análises detalhadas
                    </div>
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <div className="w-1.5 h-1.5 rounded-full bg-primary" />
                      Backup e restauração de dados
                    </div>
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <div className="w-1.5 h-1.5 rounded-full bg-primary" />
                      Interface responsiva para todos os dispositivos
                    </div>
                  </div>
                </div>
  
                <div className="p-4 bg-muted rounded-lg border">
                  <div className="flex items-center gap-2 mb-2">
                    <Shield className="h-4 w-4 text-success" />
                    <span className="text-sm font-semibold">Privacidade e Segurança</span>
                  </div>
                  <p className="text-sm text-muted-foreground leading-relaxed">
                    Todos os seus dados são armazenados no Supabase com segurança e criptografia. 
                    Você pode acessar seus dados de qualquer dispositivo com sua conta.
                  </p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
  );
}
