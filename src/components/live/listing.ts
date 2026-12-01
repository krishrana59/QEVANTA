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
    queueState: b.state ?? undefined,
    image: businesses.find((example) => example.category === b.category)?.image ?? businesses[0].image,
    description: "",
    modules: [b.queue_primary ?? !!b.state ? "queue" : "orders"],
    services: b.services,
    wait: 0,
    rating: "",
    hours: "",
  };
}
