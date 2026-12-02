import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import YwDApp from "../page";

export default async function MarketplacePage() {
  const session = await auth();

  if (!session?.user) {
    redirect("/login");
  }

  return <YwDApp />;
}
