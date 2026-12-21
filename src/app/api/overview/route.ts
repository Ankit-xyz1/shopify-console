import { overview } from "@/lib/cases";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  return handle(() => overview());
}
