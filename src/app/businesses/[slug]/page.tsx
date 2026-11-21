import { notFound } from "next/navigation";
import { catalog } from "@/lib/catalog";
import { BusinessDetail } from "@/components/business-detail";
export const dynamicParams = false;
export const generateStaticParams = () =>
  catalog.list().map((b) => ({ slug: b.id }));
type Props = { params: Promise<{ slug: string }> };
export async function generateMetadata({ params }: Props) {
  return { title: catalog.find((await params).slug)?.name ?? "Business" };
}
export default async function Page({ params }: Props) {
  const business = catalog.find((await params).slug);
  if (!business) notFound();
  return <BusinessDetail business={business} />;
}
