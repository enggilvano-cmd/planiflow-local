import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Settings, Trash2, Bell, Database, Shield } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { logger } from "@/lib/logger";
import type { AppSettings } from "@/context/SettingsContext";
import { offlineSync } from "@/lib/offlineSync";
import { ManualBackupCard } from "./ManualBackupCard";
import { ScheduledBackupsSection } from "./ScheduledBackupsSection";
import { AboutSection } from "./AboutSection";

interface SettingsPageProps {
  settings: AppSettings;
  onUpdateSettings: (settings: AppSettings) => void;
  onClearAllData: () => void;
}

export function SettingsPage({ settings, onUpdateSettings, onClearAllData }: SettingsPageProps) {
  const [localSettings, setLocalSettings] = useState(settings);
  const [clearDataConfirmation, setClearDataConfirmation] = useState("");
  const { toast } = useToast();

  // Sync local settings when props change
  useEffect(() => {
    logger.debug('Settings props updated:', settings);
    setLocalSettings(settings);
  }, [settings]);

  const handleSaveSettings = () => {
    try {
      // Validate settings before saving
      if (!localSettings.theme) {
        toast({
          title: 'Configurações inválidas',
          description: 'Por favor, preencha todos os campos obrigatórios',
          variant: "destructive"
        });
        return;
      }

      onUpdateSettings(localSettings);
      toast({
        title: 'Configurações salvas',
        description: 'Suas configurações foram atualizadas com sucesso',
      });
    } catch (error) {
      logger.error('Settings save error:', error);
      toast({
        title: 'Erro',
        description: 'Erro ao salvar configurações',
        variant: "destructive"
      });
    }
  };

  const handleClearData = () => {
    // A confirmação já é feita pelo input "APAGAR TUDO" e pelo confirm em Index.tsx
    onClearAllData();
    
    // Toast será mostrado pelo Index.tsx após limpeza bem-sucedida
  };

  const handleClearFailedSync = async () => {
    try {
      const count = await offlineSync.clearFailedOperations();
      if (count > 0) {
        logger.info(`Cleared ${count} failed sync operations`);
      }
    } catch (error) {
      logger.error('Failed to clear sync errors:', error);
    }
  };

  return (
    <div className="space-y-6 fade-in pb-6 sm:pb-8 max-w-[1400px] mx-auto spacing-responsive-md -mt-12 lg:mt-0">
      {/* Seção: Preferências */}
      <div>
        <h2 className="text-headline font-semibold mb-4 flex items-center gap-2">
          <Settings className="h-5 w-5" />
          Preferências
        </h2>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* General Settings */}
          <Card className="financial-card">
            <CardHeader>
              <CardTitle className="text-body-large">Aparência</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="theme">Tema</Label>
                <p className="text-caption text-muted-foreground mb-2">
                  Escolha a aparência do aplicativo
                </p>
                <Select 
                  value={localSettings.theme} 
                  onValueChange={(value) => setLocalSettings(prev => ({ ...prev, theme: value as typeof prev.theme }))}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="system">Sistema</SelectItem>
                    <SelectItem value="light">Claro</SelectItem>
                    <SelectItem value="dark">Escuro</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <Button onClick={handleSaveSettings} className="w-full">
                Salvar Configurações
              </Button>
            </CardContent>
          </Card>

          {/* Notifications */}
          <Card className="financial-card lg:col-span-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-body-large">
                <Bell className="h-5 w-5" />
                Notificações e Automação
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between p-4 rounded-lg border bg-card">
                <div className="space-y-1 flex-1">
                  <Label className="text-body-large">Notificações do Sistema</Label>
                  <p className="text-body text-muted-foreground">
                    Receber lembretes e alertas importantes
                  </p>
                </div>
                <Switch
                  checked={localSettings.notifications}
                  onCheckedChange={(checked) => setLocalSettings(prev => ({ ...prev, notifications: checked }))}
                />
              </div>

              <div className="flex items-center justify-between p-4 rounded-lg border bg-card">
                <div className="space-y-1 flex-1">
                  <Label className="text-body-large">Backup Automático</Label>
                  <p className="text-body text-muted-foreground">
                    Backup automático dos dados localmente
                  </p>
                </div>
                <Switch
                  checked={localSettings.autoBackup}
                  onCheckedChange={(checked) => setLocalSettings(prev => ({ ...prev, autoBackup: checked }))}
                />
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Seção: Gerenciamento de Dados */}
      <div>
        <h2 className="text-headline font-semibold mb-4 flex items-center gap-2">
          <Database className="h-5 w-5" />
          Gerenciamento de Dados
        </h2>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <ManualBackupCard />

          {/* Zona de Perigo */}
          <Card className="financial-card border-destructive/50">
            <CardHeader>
              <CardTitle className="text-body-large text-destructive flex items-center gap-2">
                <Trash2 className="h-5 w-5" />
                Zona de Perigo
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-3">
                <div>
                  <h4 className="text-body font-medium mb-2">Limpar Erros de Sincronização</h4>
                  <p className="text-body text-muted-foreground mb-3">
                    Remove operações com falha permanente que estão bloqueando a sincronização.
                  </p>
                  <Button 
                    onClick={handleClearFailedSync} 
                    variant="outline" 
                    className="gap-2 w-full border-warning text-warning hover:bg-warning hover:text-warning-foreground"
                  >
                    <Shield className="h-4 w-4" />
                    Limpar Erros de Sincronização
                  </Button>
                </div>

                <Separator className="my-4" />

                <div>
                  <h4 className="text-body font-medium mb-2">Apagar Todos os Dados</h4>
                  <p className="text-body text-muted-foreground mb-3">
                    Para apagar todos os dados, digite "APAGAR TUDO" no campo abaixo.
                  </p>
                  <Input
                    type="text"
                    value={clearDataConfirmation}
                    onChange={(e) => setClearDataConfirmation(e.target.value)}
                    placeholder='Digite "APAGAR TUDO"'
                    className="border-destructive mb-3"
                  />
                  <Button 
                    onClick={handleClearData} 
                    variant="destructive" 
                    className="gap-2 w-full"
                    disabled={clearDataConfirmation !== "APAGAR TUDO"}
                  >
                    <Trash2 className="h-4 w-4" />
                    Apagar Todos os Dados Permanentemente
                  </Button>
                  <p className="text-body text-muted-foreground mt-2">
                    Esta ação irá remover permanentemente todas as suas contas, lançamentos e configurações.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <ScheduledBackupsSection />

      <AboutSection />
    </div>
  );
}