import type {
  Activity,
  Business,
  BusinessRepository,
  Category,
  DemoState,
  Module,
} from "./types";

type Listing = [
  id: string,
  name: string,
  category: Category,
  neighborhood: string,
  photo: string,
  description: string,
  modules: Module[],
  sampleWait: number,
  rating: string,
  services: [name: string, rupees: number, minutes: number][],
];
const listings: Listing[] = [
  [
    "the-gentlemans-cut",
    "The Gentleman’s Cut",
    "Barbershops",
    "Indiranagar",
    "barber",
    "A neighborhood barbershop for classic cuts, clean fades, and unhurried hot-towel shaves.",
    ["queue"],
    15,
    "4.9",
    [
      ["Signature haircut", 450, 30],
      ["Beard trim", 250, 20],
      ["Cut & shave", 650, 50],
    ],
  ],
  [
    "common-ground",
    "Common Ground Café",
    "Restaurants",
    "Koramangala",
    "cafe",
    "Specialty coffee, seasonal brunch plates, and a sunny corner table in Koramangala.",
    ["queue", "orders"],
    10,
    "4.8",
    [
      ["Table for two", 0, 45],
      ["Coffee takeaway", 180, 10],
    ],
  ],
  [
    "thread-and-form",
    "Thread & Form",
    "Boutique & Tailoring",
    "Jayanagar",
    "boutique",
    "Thoughtfully made everyday clothing and personal fittings in a small independent studio.",
    ["orders"],
    0,
    "4.9",
    [
      ["Personal fitting", 350, 45],
      ["Garment alteration", 250, 60],
    ],
  ],
  [
    "moss-studio",
    "Moss Hair Studio",
    "Salons",
    "Indiranagar",
    "salon",
    "Personalized styling, wash rituals, and fresh cuts in a relaxed neighborhood salon.",
    ["queue"],
    20,
    "4.7",
    [
      ["Wash & style", 600, 40],
      ["Haircut", 700, 45],
    ],
  ],
  [
    "hem-house",
    "Hem House",
    "Boutique & Tailoring",
    "Jayanagar",
    "tailor",
    "A family tailoring studio for made-to-measure essentials and precise alterations.",
    ["orders"],
    0,
    "4.8",
    [
      ["Trouser hemming", 180, 30],
      ["Shirt fitting", 400, 45],
    ],
  ],
  [
    "pitstop-moto",
    "Pitstop Moto Works",
    "Bike repair",
    "HSR Layout",
    "motorcycle",
    "Routine maintenance and careful inspections for everyday motorcycles.",
    ["queue", "orders"],
    25,
    "4.7",
    [
      ["Bike inspection", 350, 30],
      ["Oil change", 650, 40],
    ],
  ],
  [
    "fixwell",
    "Fixwell Appliances",
    "Appliance repair",
    "HSR Layout",
    "appliance",
    "Local technicians for small appliance inspections and repair estimates.",
    ["orders"],
    0,
    "4.6",
    [
      ["Appliance diagnosis", 300, 45],
      ["Repair assessment", 250, 30],
    ],
  ],
  [
    "park-clinic",
    "Parkside Clinic",
    "Clinics",
    "Koramangala",
    "clinic",
    "A neighborhood clinic with scheduled consultation and follow-up queues.",
    ["queue"],
    15,
    "4.8",
    [
      ["General consultation", 500, 20],
      ["Follow-up visit", 250, 15],
    ],
  ],
];
export const businesses: Business[] = listings.map(
  ([
    id,
    name,
    category,
    area,
    image,
    description,
    modules,
    wait,
    rating,
    services,
  ]) => ({
    id,
    name,
    category,
    area,
    image: "/images/" + image + ".jpg",
    description,
    modules,
    wait,
    rating,
    hours:
      category === "Restaurants" ? "8:00 AM – 9:00 PM" : "10:00 AM – 7:00 PM",
    services: services.map(([serviceName, price, minutes], i) => ({
      id: id + "-" + i,
      name: serviceName,
      price,
      minutes,
    })),
  }),
);
export const catalog: BusinessRepository = {
  list: () => businesses,
  find: (id) => businesses.find((b) => b.id === id),
};
export const customerId = "demo-customer";
const queueSeed: Activity[] = ["Arjun R.", "Meera S.", "Dev K."].map(
  (customer, i) => ({
    id: "sample-" + i,
    businessId: businesses[0].id,
    customerId: "guest-" + i,
    customer,
    service: "Signature haircut",
    module: "queue",
    status: "Waiting",
    token: "A00" + (i + 1),
    created: i,
  }),
);
export const initialState: DemoState = {
  version: 1,
  saved: [],
  businesses: [],
  activities: [
    ...queueSeed,
    {
      id: "order-104",
      businessId: "thread-and-form",
      customerId,
      customer: "You",
      service: "Garment alteration",
      module: "orders",
      status: "In progress",
      token: "S104",
      created: 4,
    },
  ],
};
export function businessHref(b: Business) {
  if (b.source === "live") return (b.modules.includes("queue") ? "/queue/?shop=" : "/shop/?business=") + encodeURIComponent(b.id);
  return catalog.find(b.id)
    ? "/businesses/" + b.id + "/"
    : "/businesses/local/?id=" + encodeURIComponent(b.id);
}
export function money(price: number) {
  return price
    ? new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        maximumFractionDigits: 0,
      }).format(price)
    : "No fee";
}
