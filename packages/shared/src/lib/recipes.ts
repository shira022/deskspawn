export type RecipeCategory = "business" | "personal" | "utility";

export interface Recipe {
  /** Stable id. Also the i18n key segment: recipes.<id>.title/.description/.prompt */
  id: string;
  /** lucide-react icon name rendered by RecipeGallery */
  icon:
    | "FileText"
    | "Package"
    | "Users"
    | "CalendarDays"
    | "Wallet"
    | "BookOpen"
    | "Flame"
    | "ListChecks";
  category: RecipeCategory;
}

export const RECIPES: readonly Recipe[] = [
  { id: "invoice-maker", icon: "FileText", category: "business" },
  { id: "inventory-tracker", icon: "Package", category: "business" },
  { id: "customer-ledger", icon: "Users", category: "business" },
  { id: "booking-manager", icon: "CalendarDays", category: "business" },
  { id: "expense-tracker", icon: "Wallet", category: "personal" },
  { id: "reading-log", icon: "BookOpen", category: "personal" },
  { id: "habit-tracker", icon: "Flame", category: "personal" },
  { id: "task-board", icon: "ListChecks", category: "utility" },
];
