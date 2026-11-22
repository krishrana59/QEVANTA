import { businesses } from "@/lib/catalog";
import type { Shop } from "@/lib/queue/model";
import type { Business } from "@/lib/types";
export function listing(b: Shop): Business {
  return {
    id: b.id,
    name: b.name,
    category: b.category,
    area: b.area,
    source: "live",
    queueState: b.state,
    image: businesses.find((example) => example.category === b.category)!.image,
    description: "",
    modules: ["queue"],
    services: b.services,
    wait: 0,
    rating: "",
    hours: "",
  };
}
