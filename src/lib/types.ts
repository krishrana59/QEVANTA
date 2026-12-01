export type Module = "queue" | "orders";
export const categories = [
  "Barbershops",
  "Salons",
  "Boutique & Tailoring",
  "Bike repair",
  "Appliance repair",
  "Clinics",
  "Restaurants",
  "Other Services",
] as const;
export type Category = (typeof categories)[number];
export interface Service {
  id: string;
  name: string;
  price: number;
  minutes: number;
}
export interface Business {
  source?: "live";
  queueState?: "open" | "paused" | "closed";
  id: string;
  name: string;
  category: Category;
  area: string;
  image: string;
  description: string;
  modules: Module[];
  services: Service[];
  wait: number;
  rating: string;
  hours: string;
}
export type EntryStatus =
  | "Waiting"
  | "Serving"
  | "Completed"
  | "Cancelled"
  | "Received"
  | "In progress"
  | "Ready";
export interface Activity {
  id: string;
  businessId: string;
  customerId: string;
  customer: string;
  service: string;
  module: Module;
  status: EntryStatus;
  token: string;
  created: number;
}
export interface DemoState {
  version: 1;
  saved: string[];
  businesses: Business[];
  activities: Activity[];
}
export interface BusinessRepository {
  list(): readonly Business[];
  find(id: string): Business | undefined;
}
