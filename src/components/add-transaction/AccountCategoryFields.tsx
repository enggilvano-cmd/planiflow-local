import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Account, Category } from "@/types";
import { ACCOUNT_TYPE_LABELS } from "@/types";
import { formatCurrency } from "@/lib/formatters";

interface AccountCategoryFieldsProps {
  accountId: string;
  categoryId: string;
  type: string;
  accounts: Account[];
  categories: Category[];
  validationErrors: Record<string, string>;
  onAccountChange: (value: string) => void;
  onCategoryChange: (value: string) => void;
}

export function AccountCategoryFields({
  accountId,
  categoryId,
  type,
  accounts,
  categories,
  validationErrors,
  onAccountChange,
  onCategoryChange,
}: AccountCategoryFieldsProps) {
  return (
    <>
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="category_id" className="text-caption">Categoria</Label>
          <Select
            value={categoryId}
            onValueChange={onCategoryChange}
          >
            <SelectTrigger>
              <SelectValue placeholder="Selecione uma categoria" />
            </SelectTrigger>
            <SelectContent>
              {[...categories].sort((a, b) => a.name.localeCompare(b.name)).map((category) => (
                <SelectItem key={category.id} value={category.id}>
                  <div className="flex items-center gap-2">
                    <div
                      className="w-3 h-3 rounded-full flex-shrink-0"
                      style={{ backgroundColor: category.color }}
                    />
                    <span>{category.name}</span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {validationErrors.category_id && (
            <p className="text-body text-destructive">{validationErrors.category_id}</p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="account_id" className="text-caption">Conta</Label>
          <Select
            value={accountId}
            onValueChange={onAccountChange}
          >
            <SelectTrigger className="h-auto min-h-11 md:h-auto md:min-h-10">
              <SelectValue placeholder="Selecione uma conta">
                {accountId && (() => {
                  const selectedAccount = accounts.find((acc) => acc.id === accountId);
                  if (!selectedAccount) {return null;}
                  return (
                      <div className="flex flex-col gap-1 w-full py-1">
                        <div className="flex items-center gap-2">
                          <div
                            className="w-3 h-3 rounded-full flex-shrink-0"
                            style={{
                              backgroundColor: selectedAccount.color || "#6b7280",
                            }}
                          />
                          <span className="text-body font-medium whitespace-normal line-clamp-2">{selectedAccount.name}</span>
                        </div>
                        <div className="text-caption text-muted-foreground pl-5 whitespace-normal">
                          {formatCurrency(Math.round((selectedAccount.balance ?? 0) * 100))}
                        {((selectedAccount.credit_limit ?? 0) > 0) ? (
                          <span className="text-primary font-semibold"> + {formatCurrency((selectedAccount.credit_limit ?? 0) * 100)} limite</span>
                        ) : null}
                      </div>
                    </div>
                  );
                })()}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {[...accounts].sort((a, b) => a.name.localeCompare(b.name)).map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  <div className="flex items-center gap-2 w-full">
                    <div
                      className="w-3 h-3 rounded-full flex-shrink-0"
                      style={{
                        backgroundColor: account.color || "#6b7280",
                      }}
                    />
                    <div className="flex flex-col flex-1 min-w-0">
                      <span className="font-medium text-body">{account.name}</span>
                      <span className="text-caption text-muted-foreground">
                        {formatCurrency(Math.round((account.balance ?? 0) * 100))}
                        {((account.credit_limit ?? 0) > 0) ? (
                          <span className="text-primary ml-1">
                            {' '}+ {formatCurrency((account.credit_limit ?? 0) * 100)} limite
                          </span>
                        ) : null}
                      </span>
                    </div>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {validationErrors.account_id && (
            <p className="text-body text-destructive">{validationErrors.account_id}</p>
          )}
        </div>
      </div>
    </>
  );
}
