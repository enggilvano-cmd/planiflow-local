import React from "react";
import { Home, CreditCard, ArrowLeftRight, BarChart3, Settings, Tag, Users, LogOut, User, Receipt, Calendar } from "lucide-react";
import { BrandSymbol } from "@/components/brand/BrandSymbol";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { useOfflineAuth } from "@/hooks/useOfflineAuth";
import { useSafeSignOut } from "@/components/auth/useSafeSignOut";
import { NotificationBell } from "@/components/NotificationBell";
import { InstallPWA } from "@/components/InstallPWA";
import { useExpirationNotifications } from "@/hooks/useExpirationNotifications";
import { DashboardHeader } from "@/components/dashboard/DashboardHeader";
import { useScrollDirection } from "@/hooks/use-scroll-direction";

interface LayoutProps {
  children: React.ReactNode;
  currentPage: string;
  onNavigate?: (page: string) => void;
  onPageChange?: (page: string) => void;
  onClearAllData?: () => Promise<void>;
  loading?: boolean;
  dashboardHeaderCallbacks?: {
    onTransfer: () => void;
    onAddExpense: () => void;
    onAddIncome: () => void;
    onAddCreditExpense: () => void;
  };
  pageHeaderButtons?: React.ReactNode;
}

const getFirstName = (fullName?: string | null) => {
  if (!fullName) {return null;}
  return fullName.split(' ')[0];
};

const menuItems = [
  { id: "dashboard", label: "Início", icon: Home },
  { id: "accounts", label: "Contas", icon: CreditCard },
  { id: "categories", label: "Categorias", icon: Tag },
  { id: "credit-bills", label: "Cartões", icon: Receipt },
  { id: "transactions", label: "Lançamentos", icon: ArrowLeftRight },
  { id: "fixed", label: "Planejamento", icon: Calendar },
  { id: "analytics", label: "Análises", icon: BarChart3 },
];

function AppSidebar({ currentPage, onPageChange }: { currentPage: string; onPageChange: (page: string) => void }) {
  const { profile, isAdmin, signOut, getSubscriptionTimeRemaining } = useOfflineAuth();
  const { requestSignOut, signOutDialog } = useSafeSignOut(signOut);
  const { state: sidebarState, setOpenMobile } = useSidebar();
  const isMobile = useIsMobile();
  const isCollapsed = sidebarState === "collapsed";
  const timeRemaining = getSubscriptionTimeRemaining();

  const handlePageChange = (page: string) => {
    onPageChange(page);
    // Auto-close sidebar after selecting menu item on mobile only
    if (isMobile) {
      setOpenMobile(false);
    }
    // On desktop, keep sidebar expanded after menu selection
  };

  return (
    <>
    {signOutDialog}
    <Sidebar 
      className={cn(
        "transition-all duration-300 ease-out",
        isMobile 
          ? "fixed inset-y-0 left-0 w-[280px] max-w-[85vw] z-[70]" 
          : isCollapsed 
            ? "w-[72px] z-[50] top-14 h-[calc(100svh-3.5rem)]" 
            : "w-56 lg:w-64 xl:w-72 z-[50] top-14 h-[calc(100svh-3.5rem)]"
      )}
      collapsible={isMobile ? "offcanvas" : "icon"}
      variant={isMobile ? "floating" : "sidebar"}
    >
      <SidebarContent 
        className={cn(
          "backdrop-blur-xl border-r shadow-lg h-full bg-sidebar border-sidebar-border"
        )}
      >
        {/* Header - Responsive design (no computador o botão de menu fica no topo azul) */}
        {isMobile ? (
        <div className={cn(
          "border-b border-border/30 flex items-center justify-end",
          isMobile 
            ? "px-4 py-4" 
            : isCollapsed 
              ? "px-3 pt-6 pb-4" 
              : "px-4 pt-6 pb-4"
        )}>
          <SidebarTrigger className={cn(
            "hover:bg-accent hover:text-accent-foreground rounded-xl transition-all duration-200 hover:scale-105 hover:shadow-md",
            isMobile ? "h-8 w-8" : "h-9 w-9"
          )} />
        </div>
        ) : (
          <div className="pt-4" />
        )}

        <SidebarGroup>
          <SidebarGroupContent className={cn(
            isMobile 
              ? "px-4" 
              : isCollapsed 
                ? "px-0" 
                : "px-4"
          )}>
            <SidebarMenu className={cn(
              "space-y-2", 
              isCollapsed && !isMobile && "space-y-3 items-center"
            )}>
              {menuItems.map((item, index) => {
                const Icon = item.icon;
                const isActive = currentPage === item.id;
                
                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      onClick={() => handlePageChange(item.id)}
                      isActive={isActive}
                      className={cn(
                        "w-full transition-all duration-300 group relative overflow-hidden",
                        isMobile
                          ? "h-12 rounded-2xl"
                          : isCollapsed 
                            ? "h-14 w-14 rounded-2xl justify-center items-center p-0 mx-auto flex shrink-0" 
                            : "h-12 rounded-2xl",
                        isActive
                          ? isMobile
                            ? "bg-primary text-primary-foreground shadow-sm data-[active=true]:bg-primary data-[active=true]:text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
                            : isCollapsed
                              ? "bg-primary text-primary-foreground shadow-sm data-[active=true]:bg-primary data-[active=true]:text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
                              : "bg-primary text-primary-foreground shadow-sm data-[active=true]:bg-primary data-[active=true]:text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
                          : isMobile
                            ? "text-muted-foreground hover:bg-accent hover:text-accent-foreground hover:scale-[1.01] hover:shadow-md"
                            : isCollapsed
                              ? "text-muted-foreground hover:bg-accent hover:text-accent-foreground hover:scale-110 hover:shadow-lg"
                              : "text-muted-foreground hover:bg-accent hover:text-accent-foreground hover:scale-[1.01] hover:shadow-md"
                      )}
                      tooltip={isCollapsed && !isMobile ? item.label : undefined}
                    >
                      {isCollapsed && !isMobile ? (
                        <div className="flex w-full items-center justify-center">
                          <Icon
                            className={cn(
                              "h-6 w-6 flex-shrink-0 transition-all duration-300",
                              isActive
                                ? "text-primary-foreground"
                                : "text-muted-foreground group-hover:text-foreground"
                            )}
                          />
                        </div>
                      ) : (
                        <Icon
                          className={cn(
                            "transition-all duration-300",
                            isMobile ? "h-5 w-5 mr-3" : "h-5 w-5 mr-3",
                            isActive
                              ? "text-primary-foreground"
                              : "text-muted-foreground group-hover:text-foreground"
                          )}
                        />
                      )}
                      
                      {(!isCollapsed || isMobile) && (
                        <>
                          <span className={cn(
                            "font-medium transition-all duration-300",
                            isMobile ? "text-sm" : "text-sm"
                          )}>
                            {item.label}
                          </span>
                          {/* Active indicator for expanded state */}
                          {isActive && (
                            <div className="absolute right-3 w-2 h-2 rounded-full bg-primary-foreground/80" />
                          )}
                        </>
                      )}
                      
                      {/* Active indicator for collapsed state */}
                      {isActive && isCollapsed && !isMobile && (
                        <div className="absolute -right-1 top-1/2 -translate-y-1/2 w-1 h-8 bg-primary-foreground rounded-l-full" />
                      )}
                    </SidebarMenuButton>
                    
                    {/* Separator between items when collapsed */}
                    {isCollapsed && !isMobile && index < menuItems.length - 1 && (
                      <div className="flex justify-center py-1">
                        <div className="w-6 h-px bg-border/50"></div>
                      </div>
                    )}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {/* User Profile Section */}
        <div className={cn(
          "mt-auto border-t border-border/30",
           isMobile 
             ? "px-4 py-4" 
             : isCollapsed 
               ? "px-0 py-4 flex justify-center" 
               : "px-4 py-4"
        )}>
          <div className="mb-2">
            <InstallPWA />
          </div>
          {profile && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button 
                  variant="ghost" 
                  className={cn(
                    "transition-all duration-200 hover:bg-accent hover:text-accent-foreground hover:shadow-md hover:scale-[1.02]",
                    isMobile
                      ? "w-full h-12 rounded-2xl justify-start gap-3"
                      : isCollapsed 
                        ? "h-14 w-14 rounded-2xl p-0 flex items-center justify-center"
                        : "w-full h-12 rounded-2xl justify-start gap-3"
                  )}
                >
                  <Avatar className={cn(
                    isMobile ? "h-8 w-8" : isCollapsed ? "h-10 w-10" : "h-8 w-8"
                  )}>
                    <AvatarImage src={profile.avatar_url} />
                    <AvatarFallback className="bg-primary text-primary-foreground">
                      {profile.full_name?.charAt(0) || profile.email.charAt(0)}
                    </AvatarFallback>
                  </Avatar>
                  {(!isCollapsed || isMobile) && (
                    <div className="flex-1 text-left">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium truncate text-foreground">
                          {getFirstName(profile.full_name) || 'Usuário'}
                        </p>
                        <span className="text-xs text-muted-foreground">
                          {profile.role === 'admin' && '• Administrador'}
                          {profile.role === 'user' && '• Vitalício'}
                          {profile.role === 'subscriber' && '• Assinante'}
                          {profile.role === 'trial' && '• Teste grátis'}
                        </span>
                      </div>
                      {!isAdmin() && timeRemaining && (
                        <span className="text-xs text-muted-foreground mt-0.5">
                          {timeRemaining}
                        </span>
                      )}
                    </div>
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onClick={() => handlePageChange('profile')}>
                  <User className="mr-2 h-4 w-4" />
                  Perfil
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handlePageChange('settings')}>
                  <Settings className="mr-2 h-4 w-4" />
                  Configurações
                </DropdownMenuItem>
                {isAdmin() && (
                  <>
                    <DropdownMenuItem onClick={() => handlePageChange('users')}>
                      <Users className="mr-2 h-4 w-4" />
                      Usuários
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handlePageChange('system-settings')}>
                      <Settings className="mr-2 h-4 w-4" />
                      Configurações do Sistema
                    </DropdownMenuItem>
                  </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void requestSignOut()} className="text-destructive">
                  <LogOut className="mr-2 h-4 w-4" />
                  Sair
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </SidebarContent>
    </Sidebar>
    </>
  );
}

function LayoutContent({ children, currentPage, onPageChange, onNavigate, dashboardHeaderCallbacks, pageHeaderButtons }: LayoutProps) {
  const isMobile = useIsMobile();
  const { profile, isAdmin, signOut } = useOfflineAuth();
  const { requestSignOut, signOutDialog } = useSafeSignOut(signOut);
  const mainRef = React.useRef<HTMLElement>(null);
  const { isVisible } = useScrollDirection(mainRef.current);
  
  // Use onNavigate if provided, otherwise use onPageChange
  const handlePageChange = onNavigate || onPageChange || (() => {});

  return (
    <>
      {signOutDialog}
      {/* Mobile Header - Fixed with safe area */}
      {isMobile && (
        <header className={cn(
          "safe-top fixed top-0 left-0 right-0 z-[60] h-14 bg-brand-night shadow-sm transition-transform duration-300",
          !isVisible ? "-translate-y-full" : "translate-y-0"
        )}>
          <div className="flex items-center justify-between h-full px-4">
            <div className="flex items-center gap-3">
              <SidebarTrigger className="h-10 w-10 text-white hover:bg-white/10 hover:text-white rounded-xl transition-all duration-200 hover:scale-105 hover:shadow-md flex items-center justify-center touch-target">
                <div className="w-5 h-5 flex flex-col justify-center gap-1">
                  <div className="w-full h-0.5 bg-white rounded-full"></div>
                  <div className="w-full h-0.5 bg-white rounded-full"></div>
                  <div className="w-full h-0.5 bg-white rounded-full"></div>
                </div>
              </SidebarTrigger>
              <div 
                className="flex items-center gap-2 cursor-pointer touch-target"
                onClick={() => handlePageChange('dashboard')}
              >
                <BrandSymbol variant="onDark" className="h-7 w-7" />
                <div>
                  <h1 className="text-base font-bold tracking-tight text-white">
                    PlaniFlow
                  </h1>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="text-white [&_button:hover]:bg-white/10 [&_button:hover]:text-white">
                <NotificationBell />
              </div>
              {profile && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Avatar className="h-8 w-8 touch-target cursor-pointer">
                      <AvatarImage src={profile.avatar_url} />
                      <AvatarFallback className="bg-white text-brand-night text-xs font-semibold">
                        {profile.full_name?.charAt(0) || profile.email.charAt(0)}
                      </AvatarFallback>
                    </Avatar>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuItem onClick={() => handlePageChange('profile')}>
                      <User className="mr-2 h-4 w-4" />
                      Perfil
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handlePageChange('settings')}>
                      <Settings className="mr-2 h-4 w-4" />
                      Configurações
                    </DropdownMenuItem>
                    {isAdmin() && (
                      <>
                        <DropdownMenuItem onClick={() => handlePageChange('users')}>
                          <Users className="mr-2 h-4 w-4" />
                          Usuários
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => handlePageChange('system-settings')}>
                          <Settings className="mr-2 h-4 w-4" />
                          Configurações do Sistema
                        </DropdownMenuItem>
                      </>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => void requestSignOut()} className="text-destructive">
                      <LogOut className="mr-2 h-4 w-4" />
                      Sair
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
        </header>
      )}

      <div className={cn(
        "flex flex-1 w-full",
        isMobile ? "pt-14" : "min-h-screen"
      )}>
        <AppSidebar currentPage={currentPage} onPageChange={handlePageChange} />
        
        {/* Main content with responsive padding and safe areas */}
          <main ref={mainRef} className={cn(
            "flex-1 w-full overflow-x-hidden overflow-y-auto",
            "safe-bottom"
          )}>
          {/* Desktop Header - Fixed bar with same style as mobile */}
          {!isMobile && (
            <header className="fixed top-0 left-0 right-0 z-[60] h-14 bg-brand-night shadow-sm">
              {/* Igual ao celular: menu e marca à esquerda, ações no centro, sino à direita (faixa na largura toda) */}
              <div className="grid h-full grid-cols-[1fr_auto_1fr] items-center gap-3 px-4">
                <div className="flex items-center gap-3 justify-self-start">
                  <SidebarTrigger className="h-10 w-10 text-white hover:bg-white/10 hover:text-white rounded-xl transition-all duration-200 flex items-center justify-center">
                    <div className="w-5 h-5 flex flex-col justify-center gap-1">
                      <div className="w-full h-0.5 bg-white rounded-full"></div>
                      <div className="w-full h-0.5 bg-white rounded-full"></div>
                      <div className="w-full h-0.5 bg-white rounded-full"></div>
                    </div>
                  </SidebarTrigger>
                  <div className="flex items-center gap-2 cursor-pointer" onClick={() => handlePageChange('dashboard')}>
                    <BrandSymbol variant="onDark" className="h-7 w-7" />
                    <h1 className="text-base font-bold tracking-tight text-white">PlaniFlow</h1>
                  </div>
                </div>

                <div className="flex items-center justify-self-center">
                  {currentPage === 'dashboard' && dashboardHeaderCallbacks && (
                    <div className="topbar-actions">
                      <DashboardHeader
                        onTransfer={dashboardHeaderCallbacks.onTransfer}
                        onAddExpense={dashboardHeaderCallbacks.onAddExpense}
                        onAddIncome={dashboardHeaderCallbacks.onAddIncome}
                        onAddCreditExpense={dashboardHeaderCallbacks.onAddCreditExpense}
                        isHeaderVersion={true}
                      />
                    </div>
                  )}
                  {currentPage !== 'dashboard' && pageHeaderButtons && (
                    <div className="topbar-actions flex items-center gap-1 [&>button]:h-8 [&>button]:text-xs [&>button]:px-2">
                      {pageHeaderButtons}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-self-end text-white [&_button:hover]:bg-white/10 [&_button:hover]:text-white">
                  <NotificationBell />
                </div>
              </div>
            </header>
          )}
          
          {/* Mobile Header Buttons */}
          {isMobile && pageHeaderButtons && (
            <div className={cn(
              "fixed left-0 right-0 z-40 flex items-center justify-center gap-1 px-2 py-1 border-b h-[58px] bg-background/95 backdrop-blur-xl transition-all duration-300",
              !isVisible ? "top-0" : "top-14"
            )}>
              <div className="flex items-center gap-1.5 [&>button]:h-11 [&>button]:min-w-11 [&>button]:text-xs [&>button]:px-2">
                {pageHeaderButtons}
              </div>
            </div>
          )}
          
          <div className={cn(
            "w-full h-full transition-all duration-300",
            isMobile 
              ? "px-3 py-1 pt-[72px]" 
              : "px-[52px] py-[52px] pt-[72px]"
          )}
          >
            <div className={cn(
              "mx-auto w-full",
              isMobile 
                ? "max-w-full" 
                : "max-w-7xl 2xl:max-w-[1600px]"
            )}>
              {children}
            </div>
          </div>
        </main>
      </div>
    </>
  );
}

export function Layout({ children, currentPage, onPageChange, onNavigate, dashboardHeaderCallbacks, ...rest }: LayoutProps) {
  const isMobile = useIsMobile();
  useExpirationNotifications();
  
  return (
    <SidebarProvider defaultOpen={!isMobile}>
      <div className="h-screen flex w-full bg-background dark:bg-gradient-surface overflow-hidden">
        <LayoutContent 
          currentPage={currentPage} 
          onPageChange={onPageChange} 
          onNavigate={onNavigate}
          dashboardHeaderCallbacks={dashboardHeaderCallbacks}
          {...rest}
        >
          {children}
        </LayoutContent>
      </div>
    </SidebarProvider>
  );
}