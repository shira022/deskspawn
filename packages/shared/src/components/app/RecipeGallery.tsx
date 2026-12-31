import { useTranslation } from "react-i18next";
import {
  FileText,
  Package,
  Users,
  CalendarDays,
  Wallet,
  BookOpen,
  Flame,
  ListChecks,
  type LucideIcon,
} from "lucide-react";
import { RECIPES, type Recipe } from "../../lib/recipes";

const ICONS: Record<Recipe["icon"], LucideIcon> = {
  FileText,
  Package,
  Users,
  CalendarDays,
  Wallet,
  BookOpen,
  Flame,
  ListChecks,
};

export function RecipeGallery({ onPick }: { onPick: (prompt: string) => void }) {
  const { t } = useTranslation();

  return (
    <div className="w-full max-w-lg">
      <p className="mb-2 text-xs text-muted-foreground/80">{t("recipes.heading")}</p>
      <div className="grid w-full max-w-lg grid-cols-1 gap-2 sm:grid-cols-2">
        {RECIPES.map((recipe) => {
          const Icon = ICONS[recipe.icon];
          return (
            <button
              key={recipe.id}
              type="button"
              className="flex items-center gap-2 rounded-lg border border-border/60 px-3 py-2 text-left transition-colors hover:bg-muted"
              onClick={() => onPick(t(`recipes.${recipe.id}.prompt`))}
            >
              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-xs font-medium">{t(`recipes.${recipe.id}.title`)}</div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {t(`recipes.${recipe.id}.description`)}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
