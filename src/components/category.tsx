import {
  Scissors,
  Sparkles,
  ShoppingBag,
  Bike,
  Wrench,
  Cross,
  Utensils,
  type LucideIcon,
} from "lucide-react";
import type { Category } from "@/lib/types";
export const categoryStyles: Record<
  Category,
  { icon: LucideIcon; color: string; background: string }
> = {
  Barbershops: { icon: Scissors, color: "#95631e", background: "#fcf0ca" },
  Salons: { icon: Sparkles, color: "#9a4869", background: "#f8e7ee" },
  "Boutique & Tailoring": { icon: ShoppingBag, color: "#7f5ca0", background: "#eee8f7" },
  "Bike repair": { icon: Bike, color: "#457085", background: "#e4eff2" },
  "Appliance repair": { icon: Wrench, color: "#64776b", background: "#e8eee8" },
  Clinics: { icon: Cross, color: "#418379", background: "#e0efea" },
  "Other Services": { icon: Wrench, color: "#64776b", background: "#e8eee8" },
  Restaurants: { icon: Utensils, color: "#a15b36", background: "#fae7d6" },
};
export function CategoryIcon({ category }: { category: Category }) {
  const { icon: Icon, color, background } = categoryStyles[category];
  return (
    <span className="category-icon" style={{ color, background }}>
      <Icon size={20} strokeWidth={1.7} />
    </span>
  );
}
